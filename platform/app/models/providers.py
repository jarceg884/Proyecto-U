"""Model providers of the platform (spec 036 → spec 048).

The PLATFORM PROVIDER registers its model sources in the Provider Console:
any OpenAI-compatible endpoint (Huawei Cloud MaaS, OpenAI, DeepSeek, …) and
its API key, stored ONLY as an envelope ciphertext in ``ops.model_providers``
(vault crypto; decrypted in memory, per use — never in a response, log or
audit payload).

Spec 048 (D-048-01): every registered provider feeds the CENTRAL catalog.
Its models are ``catalog.model_catalog`` rows with ``source='central'``,
``tenant_id`` NULL and ``provider_id`` = the provider: every organization
sees them and each org admin approves the ones it wants (mode ``central``,
with the organization's margin). The per-organization enablement of spec 036
is gone.

The models stay in sync on their own (D-048-05): a REAL ``GET
{base_url}/models`` once per ``TRUST_CATALOG_REFRESH_HOURS`` (jobs worker),
on create, edit and reactivation, and on "Sync now". A model the upstream
lists becomes (or stays) ``available`` with a route in LiteLLM's database
(``POST /model/new`` with the provider key, D-048-04); one that disappears
goes ``stale`` and loses its route; one that comes back is restored. An
unreachable upstream records the error and changes nothing — the catalog
never invents nor retires on a failed fetch.
"""
from __future__ import annotations

import json
import re
import time
from datetime import datetime
from decimal import Decimal
from typing import Any

import httpx
from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine

from .. import credits
from ..errors import (
    conflict,
    gone,
    not_found,
    require_uuid,
    service_unavailable,
    validation_failed,
)
from ..provider import audit as provider_audit
from . import huawei_pricing, price_catalog, provider_catalog
from .litellm import LiteLLMClient, get_litellm

# The name prefixes a model when two providers publish the same id (D-048-02),
# so it is a slug: lowercase letters, digits and dashes.
NAME_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$")
# Spec 049 (D-049-01/02): every registrable preset of the provider catalog
# (Hermes Agent's registry + Huawei Cloud MaaS).
PRESETS = tuple(provider_catalog.available_ids())

LEGACY_ENABLEMENT_GONE = (
    "Per-organization enablement was replaced by spec 048: a provider's "
    "models are available to every organization and each organization "
    "approves them in Model Access."
)

_PUBLIC_COLUMNS = (
    "id, name, display_name, preset, base_url, status, "
    "input_price_cents_per_m, output_price_cents_per_m, last_synced_at, "
    "last_sync_status, last_sync_error, upstream_models, created_at, "
    "updated_at"
)
_KEY_COLUMNS = "ciphertext_secret, ciphertext_dek, nonce"


# ------------------------------------------------------------------ helpers


def _num(value: Any) -> float | None:
    if value is None:
        return None
    return float(value)


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


def _operator_ids(operator: dict | None) -> dict:
    return {
        "operator_id": (operator or {}).get("operator_id"),
        "username": (operator or {}).get("username"),
    }


def _provider_row(conn: Connection, provider_id: str, *,
                  with_key: bool = False) -> dict:
    columns = _PUBLIC_COLUMNS + (f", {_KEY_COLUMNS}" if with_key else "")
    row = conn.execute(
        text(
            f"SELECT {columns} FROM ops.model_providers "
            "WHERE id = CAST(:pid AS uuid)"
        ),
        {"pid": provider_id},
    ).mappings().first()
    if row is None:
        raise not_found("Model provider not found.")
    return dict(row)


def _public(row: dict) -> dict:
    """A provider as the Provider Console reads it — never key material."""
    return {
        "id": str(row["id"]),
        "name": row["name"],
        "display_name": row["display_name"],
        "label": row["display_name"] or row["name"],
        "preset": row["preset"],
        "base_url": row["base_url"],
        "status": row["status"],
        "input_price_cents_per_m": _num(row["input_price_cents_per_m"]),
        "output_price_cents_per_m": _num(row["output_price_cents_per_m"]),
        "last_synced_at": _iso(row["last_synced_at"]),
        "last_sync_status": row["last_sync_status"],
        "last_sync_error": row["last_sync_error"],
        "upstream_models": row["upstream_models"],
        "created_at": _iso(row["created_at"]),
    }


def _decrypt_key(row: dict) -> str:
    """Envelope decrypt IN MEMORY, per use (same contract as BYOK,
    REQ-024-007/D-24-05): the key never reaches responses, logs nor audit."""
    from ..config import get_settings
    from ..vault import crypto

    kek = crypto.load_kek(get_settings().vault_kek_b64)
    return crypto.decrypt_secret(
        row["ciphertext_secret"], row["ciphertext_dek"], row["nonce"], kek
    ).decode("utf-8")


def _encrypt_key(api_key: str) -> tuple:
    from ..config import get_settings
    from ..vault import crypto

    settings = get_settings()
    kek = crypto.load_kek(settings.vault_kek_b64)
    return crypto.encrypt_secret(
        api_key.strip().encode(), kek, settings.vault_key_id
    )


def _scrub(message: str, api_key: str | None) -> str:
    """Upstream error bodies may echo the key: never store or return it."""
    if api_key and api_key in message:
        message = message.replace(api_key, "[redacted]")
    return message


def _error_text(exc: Exception) -> str:
    return getattr(exc, "message", None) or f"{type(exc).__name__}: {exc}"


def _validate_name(name: str | None) -> str:
    value = (name or "").strip().lower()
    if not NAME_RE.match(value):
        raise validation_failed(
            "Provider name must be 1-64 lowercase letters, digits or dashes "
            "(it prefixes model names when two providers publish the same "
            "model)."
        )
    return value


def _validate_base_url(base_url: str | None) -> str:
    url = (base_url or "").strip().rstrip("/")
    if not url.startswith(("http://", "https://")) or len(url) < 10:
        raise validation_failed(
            "Base URL must be an http(s) endpoint of the provider's API."
        )
    return url


def _validate_preset(preset: str | None) -> str | None:
    value = (preset or "").strip() or None
    if value is None:
        return None
    entry = provider_catalog.preset(value)
    if entry is None:
        raise validation_failed(f"Unknown provider preset: {value!r}.")
    if not entry["available"]:
        raise validation_failed(
            f"{entry['label']} cannot be registered as a platform provider: "
            f"{entry['unavailable_reason']}"
        )
    return value


def _base_url_for(base_url: str | None, preset: str | None) -> str:
    """The URL typed by the operator, else the preset's published one."""
    if (base_url or "").strip():
        return _validate_base_url(base_url)
    entry = provider_catalog.preset(preset)
    if entry and entry["base_url"]:
        return _validate_base_url(entry["base_url"])
    raise validation_failed("Base URL is required for this provider.")


def _validate_prices(input_cents, output_cents) -> tuple:
    try:
        cin = float(input_cents) if input_cents is not None else None
        cout = float(output_cents) if output_cents is not None else None
    except (TypeError, ValueError) as exc:
        raise validation_failed(
            "Default prices must be numbers (USD cents per million tokens)."
        ) from exc
    if (cin is None) != (cout is None):
        raise validation_failed(
            "Set both default prices (input and output) or neither."
        )
    if (cin is not None and cin < 0) or (cout is not None and cout < 0):
        raise validation_failed("Default prices must be >= 0.")
    return cin, cout


def route_base(base_url: str, preset: str | None = None) -> str:
    """The ``api_base`` of a gateway route (spec 049): the preset's protocol
    decides — OpenAI-compatible bases keep their version path (a bare host
    gets ``/v1``), Anthropic-compatible ones end in ``/v1/messages``."""
    return provider_catalog.route_api_base(base_url, preset)


def _parse_model_ids(payload: Any) -> list[str]:
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, list):
        raise ValueError("no data list")
    return sorted({str(m["id"]) for m in data if isinstance(m, dict) and m.get("id")})


def fetch_provider_models(base_url: str, api_key: str,
                          preset: str | None = None) -> list[str]:
    """REAL model list of a provider in its own protocol (spec 049): OpenAI
    ``GET {base}/models`` with a bearer, Anthropic ``GET /v1/models`` with
    ``x-api-key``. Any failure is a 503: the catalog never invents models."""
    url = provider_catalog.models_list_url(base_url, preset)
    try:
        resp = httpx.get(url, headers=provider_catalog.auth_headers(api_key, preset),
                         timeout=20.0)
    except httpx.HTTPError as exc:
        raise service_unavailable(
            _scrub(f"Upstream {url} unreachable: {exc}", api_key)
        ) from exc
    if resp.status_code in (401, 403):
        raise service_unavailable(
            f"Upstream rejected the API key ({resp.status_code}) — rotate the "
            "provider's key."
        )
    if resp.status_code != 200:
        raise service_unavailable(
            _scrub(f"Upstream {url} error {resp.status_code}: {resp.text[:200]}",
                   api_key)
        )
    try:
        return _parse_model_ids(resp.json())
    except ValueError as exc:
        raise service_unavailable(
            f"Upstream {url} did not return a model list."
        ) from exc


# ----------------------------------------------------------- upstream probe


def probe_upstream(base_url: str, api_key: str, preset: str | None = None) -> dict:
    """REAL model list request with a timer, in the preset's protocol (spec
    049). Never raises on upstream errors: returns ``{ok: false, error}`` so
    the console shows the reason. The key never appears in the result."""
    url = provider_catalog.models_list_url(base_url, preset)
    started = time.monotonic()
    try:
        resp = httpx.get(
            url, headers=provider_catalog.auth_headers(api_key, preset), timeout=20.0
        )
    except httpx.HTTPError as exc:
        return {
            "ok": False,
            "error": _scrub(f"Connection failed: {exc}", api_key)[:300],
            "latency_ms": int((time.monotonic() - started) * 1000),
        }
    latency = int((time.monotonic() - started) * 1000)
    if resp.status_code in (401, 403):
        return {
            "ok": False,
            "error": f"The provider rejected the API key (HTTP {resp.status_code}).",
            "latency_ms": latency,
        }
    if resp.status_code != 200:
        return {
            "ok": False,
            "error": _scrub(
                f"HTTP {resp.status_code}: {resp.text[:300]}", api_key
            ),
            "latency_ms": latency,
        }
    try:
        ids = _parse_model_ids(resp.json())
    except (ValueError, KeyError, TypeError, AttributeError):
        return {
            "ok": False,
            "error": "The endpoint did not return a model list.",
            "latency_ms": latency,
        }
    return {"ok": True, "models": ids, "count": len(ids), "latency_ms": latency}


def test_new_connection(base_url: str | None, api_key: str,
                        preset: str | None = None) -> dict:
    """Probe an UNSAVED endpoint + key (the console tests before saving)."""
    if not api_key or not api_key.strip():
        raise validation_failed("API key is required.")
    preset = _validate_preset(preset)
    return probe_upstream(_base_url_for(base_url, preset), api_key.strip(), preset)


def test_provider_connection(engine: Engine, provider_id: str) -> dict:
    """Probe a saved provider with its stored key (decrypted per use)."""
    with engine.begin() as conn:
        row = _provider_row(conn, provider_id, with_key=True)
    return probe_upstream(row["base_url"], _decrypt_key(row), row["preset"])


# ------------------------------------------------------------------ pricing


def _flat_gateway(cin: float | None, cout: float | None,
                  cache_read: float | None = None,
                  cache_write: float | None = None) -> dict:
    rates = {}
    for field, cents in (("input_cost_per_token", cin),
                         ("output_cost_per_token", cout),
                         ("cache_read_input_token_cost", cache_read),
                         ("cache_creation_input_token_cost", cache_write)):
        value = _usd_per_token(cents)
        if value is not None:
            rates[field] = value
    return {"rates": rates, "tiered_pricing": None, "off_peak_pricing": None}


def _resolve_price(upstream_id: str, model_name: str, provider: dict,
                   current: dict | None) -> dict:
    """D-048-03/11 + D-049-03 — the price the provider's vendor PUBLISHES
    (Huawei MaaS billing page; models.dev then LiteLLM's catalog for every
    other vendor; fetched automatically) → the provider's default prices →
    the price the row already had → unknown. Cache read/write, context tiers
    and time-of-day periods travel along (D-049-04/05). ``route_pricing`` =
    the gateway route carries the price itself (it cannot rely on the served
    cost map)."""
    published = huawei_pricing.published_price(upstream_id, provider.get("preset"))
    if published is not None:
        return {
            "input": published["input"],
            "output": published["output"],
            "cache_read": published["cache_read"],
            "cache_write": published["cache_write"],
            "context": published["context"],
            "source": published["source"],
            "schedule": published["schedule"],
            "gateway": published["gateway"],
            "route_pricing": not (
                published["cost_map_openai"] and model_name == upstream_id
            ),
        }
    cin = _num(provider.get("input_price_cents_per_m"))
    cout = _num(provider.get("output_price_cents_per_m"))
    if cin is not None and cout is not None:
        return {"input": cin, "output": cout, "cache_read": None,
                "cache_write": None, "context": None, "source": "default",
                "schedule": None, "gateway": _flat_gateway(cin, cout),
                "route_pricing": True}
    if current is not None and current.get("input_price_cents_per_m") is not None:
        values = {
            key: _num(current.get(f"{key}_price_cents_per_m"))
            for key in ("input", "output", "cache_read", "cache_write")
        }
        return {
            **values,
            "context": None,
            "source": "catalog",
            "schedule": current.get("price_schedule"),
            "gateway": _flat_gateway(values["input"], values["output"],
                                     values["cache_read"], values["cache_write"]),
            "route_pricing": True,
        }
    return {"input": None, "output": None, "cache_read": None,
            "cache_write": None, "context": None, "source": None,
            "schedule": None, "gateway": _flat_gateway(None, None),
            "route_pricing": False}


def _usd_per_token(cents_per_m: float | None) -> float | None:
    if cents_per_m is None:
        return None
    return float(Decimal(str(cents_per_m)) / Decimal(100_000_000))


# ------------------------------------------------------- catalog reconcile


def _provider_models(conn: Connection, provider_id: str) -> list[dict]:
    return [
        dict(r) for r in conn.execute(
            text(
                "SELECT id, model_name, upstream_model_id, status, "
                "gateway_model_id, input_price_cents_per_m, "
                "output_price_cents_per_m, cache_read_price_cents_per_m, "
                "cache_write_price_cents_per_m, price_schedule, "
                "context_tokens FROM catalog.model_catalog "
                "WHERE source = 'central' AND provider_id = CAST(:pid AS uuid) "
                "ORDER BY model_name"
            ),
            {"pid": provider_id},
        ).mappings()
    ]


def _claim_name(conn: Connection, provider: dict, upstream_id: str) -> tuple:
    """D-048-02 → (catalog name, row to adopt or None). The upstream id
    itself unless another provider already holds that central name; then
    ``<provider-name>/<id>``. A central row without provider (legacy or left
    by a deleted provider) is adopted, so its approvals keep working."""
    for candidate in (upstream_id, f"{provider['name']}/{upstream_id}"):
        row = conn.execute(
            text(
                "SELECT id, model_name, provider_id, status, gateway_model_id, "
                "input_price_cents_per_m, output_price_cents_per_m, "
                "cache_read_price_cents_per_m, cache_write_price_cents_per_m, "
                "price_schedule, context_tokens "
                "FROM catalog.model_catalog "
                "WHERE source = 'central' AND model_name = :name"
            ),
            {"name": candidate},
        ).mappings().first()
        if row is None:
            return candidate, None
        if row["provider_id"] is None or str(row["provider_id"]) == str(provider["id"]):
            return candidate, dict(row)
    raise conflict(
        f"Model '{upstream_id}' is already published under both "
        f"'{upstream_id}' and '{provider['name']}/{upstream_id}'."
    )


def _write_model(conn: Connection, provider: dict, *, row_id: str | None,
                 model_name: str, upstream_id: str, price: dict) -> str:
    """Insert or update one central row of the provider → its id."""
    params = {
        "name": model_name,
        "upstream": upstream_id,
        "pid": str(provider["id"]),
        "label": provider["display_name"] or provider["name"],
        "cin": price["input"],
        "cout": price["output"],
        "cache": price["cache_read"],
        "cache_w": price.get("cache_write"),
        "sched": json.dumps(price["schedule"]) if price.get("schedule") else None,
        "ctx": price["context"],
        "psrc": price["source"],
    }
    if row_id is None:
        return str(conn.execute(
            text(
                "INSERT INTO catalog.model_catalog "
                "  (model_name, display_name, provider, input_price_cents_per_m, "
                "   output_price_cents_per_m, cache_read_price_cents_per_m, "
                "   cache_write_price_cents_per_m, price_schedule, "
                "   context_tokens, status, source, provider_id, "
                "   upstream_model_id, last_seen_at, price_source) "
                "VALUES (:name, :upstream, :label, :cin, :cout, :cache, :cache_w, "
                "        CAST(:sched AS jsonb), :ctx, "
                "        'available', 'central', CAST(:pid AS uuid), :upstream, "
                "        now(), :psrc) RETURNING id"
            ),
            params,
        ).scalar_one())
    conn.execute(
        text(
            "UPDATE catalog.model_catalog SET status = 'available', "
            "  provider_id = CAST(:pid AS uuid), upstream_model_id = :upstream, "
            "  provider = :label, input_price_cents_per_m = :cin, "
            "  output_price_cents_per_m = :cout, "
            "  cache_read_price_cents_per_m = :cache, "
            "  cache_write_price_cents_per_m = :cache_w, "
            "  price_schedule = CAST(:sched AS jsonb), "
            "  context_tokens = COALESCE(context_tokens, :ctx), "
            "  price_source = :psrc, "
            "  last_seen_at = now(), updated_at = now() "
            "WHERE id = CAST(:id AS uuid)"
        ),
        {**params, "id": row_id},
    )
    return row_id


def _canonical(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return value
    return json.dumps(value, sort_keys=True)


def _reconcile_catalog(conn: Connection, provider: dict,
                       upstream_ids: list[str]) -> dict:
    """Bring the provider's central rows in line with the live upstream
    list (one transaction): add the new, restore the returning, retire the
    vanished. → rows to route + names per change."""
    existing = _provider_models(conn, str(provider["id"]))
    by_upstream = {
        (r["upstream_model_id"] or r["model_name"]): r for r in existing
    }
    added: list[str] = []
    restored: list[str] = []
    adopted: list[str] = []
    repriced_names: list[str] = []
    live: list[dict] = []
    for upstream_id in upstream_ids:
        current = by_upstream.get(upstream_id)
        if current is not None:
            name = current["model_name"]
        else:
            name, current = _claim_name(conn, provider, upstream_id)
        price = _resolve_price(upstream_id, name, provider, current)
        # D-048-11: the vendor changed its price → the row is re-priced and a
        # route that carries its own price is rebuilt with it (_sync_routes).
        repriced = (
            current is not None and current["status"] == "available" and (
                _num(current.get("input_price_cents_per_m")) != price["input"]
                or _num(current.get("output_price_cents_per_m")) != price["output"]
                or _num(current.get("cache_read_price_cents_per_m"))
                != price["cache_read"]
                or _num(current.get("cache_write_price_cents_per_m"))
                != price.get("cache_write")
                or _canonical(current.get("price_schedule"))
                != _canonical(price.get("schedule"))
            )
        )
        if repriced:
            repriced_names.append(name)
        row_id = _write_model(
            conn, provider,
            row_id=str(current["id"]) if current is not None else None,
            model_name=name, upstream_id=upstream_id, price=price,
        )
        if current is None:
            added.append(name)
        elif current["status"] != "available":
            restored.append(name)
        elif upstream_id not in by_upstream:
            adopted.append(name)  # an unowned central row, now this provider's
        live.append({
            "id": row_id,
            "model_name": name,
            "upstream_model_id": upstream_id,
            "gateway_model_id": current["gateway_model_id"] if current else None,
            "price": price,
            "repriced": repriced,
        })
    seen = set(upstream_ids)
    retired: list[dict] = []
    for row in existing:
        if (row["upstream_model_id"] or row["model_name"]) in seen:
            continue
        if row["status"] == "available":
            conn.execute(
                text(
                    "UPDATE catalog.model_catalog SET status = 'stale', "
                    "updated_at = now() WHERE id = CAST(:id AS uuid)"
                ),
                {"id": str(row["id"])},
            )
        if row["status"] == "available" or row["gateway_model_id"]:
            retired.append(row)
    return {"live": live, "added": added, "restored": restored,
            "adopted": adopted, "retired": retired, "repriced": repriced_names}


def _set_route(engine: Engine, row_id: str, gateway_model_id: str | None) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "UPDATE catalog.model_catalog SET gateway_model_id = :gmid, "
                "updated_at = now() WHERE id = CAST(:id AS uuid)"
            ),
            {"gmid": gateway_model_id, "id": row_id},
        )


def _sync_routes(engine: Engine, litellm: LiteLLMClient, provider: dict,
                 api_key: str, result: dict, gateway_ids: set[str],
                 rebuild: bool) -> dict:
    """D-048-04 — one LiteLLM DB route per available model of the provider.
    A rebuild (new key/URL/prices) creates the new route BEFORE removing the
    old one, so chats never lose their route."""
    created = removed = 0
    for model in result["live"]:
        old = model["gateway_model_id"]
        if (not rebuild and old and old in gateway_ids
                and not (model.get("repriced") and model["price"]["route_pricing"])):
            continue
        price = model["price"]
        # D-049-04/05: a route that carries its price carries all of it —
        # cache read/write, context tiers and the time-of-day block.
        gateway = price.get("gateway") or {}
        rates = (gateway.get("rates") or {}) if price["route_pricing"] else {}
        new = litellm.add_model(
            model_name=model["model_name"],
            upstream_model=provider_catalog.route_model(
                model["upstream_model_id"], provider.get("preset")),
            api_base=route_base(provider["base_url"], provider.get("preset")),
            api_key=api_key,
            input_cost_per_token=rates.get("input_cost_per_token"),
            output_cost_per_token=rates.get("output_cost_per_token"),
            cache_read_input_token_cost=rates.get("cache_read_input_token_cost"),
            cache_creation_input_token_cost=rates.get(
                "cache_creation_input_token_cost"),
            tiered_pricing=(gateway.get("tiered_pricing")
                            if price["route_pricing"] else None),
            off_peak_pricing=(gateway.get("off_peak_pricing")
                              if price["route_pricing"] else None),
        )
        new_id = str(new.get("model_id") or "")
        if not new_id:
            raise service_unavailable(
                f"LiteLLM /model/new returned no model_id for {model['model_name']}."
            )
        _set_route(engine, model["id"], new_id)
        created += 1
        if old and old != new_id and old in gateway_ids:
            litellm.delete_model(old)
            removed += 1
    for row in result["retired"]:
        if row["gateway_model_id"]:
            litellm.delete_model(row["gateway_model_id"])
            _set_route(engine, str(row["id"]), None)
            removed += 1
    return {"routes_created": created, "routes_removed": removed}


def _record_sync(engine: Engine, provider_id: str, *, ok: bool,
                 error: str | None, upstream: int | None) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "UPDATE ops.model_providers SET last_synced_at = now(), "
                "last_sync_status = :status, last_sync_error = :error, "
                "upstream_models = COALESCE(:n, upstream_models) "
                "WHERE id = CAST(:pid AS uuid)"
            ),
            {"status": "ok" if ok else "error", "error": error, "n": upstream,
             "pid": provider_id},
        )


# --------------------------------------------------------------------- sync


def sync_provider(
    engine: Engine,
    provider_id: str,
    *,
    litellm: LiteLLMClient | None = None,
    trigger: str = "operator",
    operator: dict | None = None,
    rebuild_routes: bool = False,
) -> dict:
    """Sync one ACTIVE provider (D-048-05): REAL fetch of its model list,
    catalog reconcile, gateway routes, sync status. Upstream or gateway
    failures are recorded on the provider and returned (``ok: false``) —
    never raised, never half-applied to the catalog."""
    litellm = litellm or get_litellm()
    with engine.begin() as conn:
        provider = _provider_row(conn, provider_id, with_key=True)
    if provider["status"] != "active":
        raise validation_failed(
            f"Model provider '{provider['name']}' is suspended — reactivate "
            "it to sync its models."
        )
    previous = provider["last_sync_status"]
    api_key = _decrypt_key(provider)
    summary: dict[str, Any] = {
        "provider_id": provider_id, "name": provider["name"],
        "trigger": trigger,
    }
    try:
        listed = fetch_provider_models(provider["base_url"], api_key,
                                       provider.get("preset"))
        gateway_ids = {route["model_id"] for route in litellm.db_models()}
    except Exception as exc:  # noqa: BLE001 - recorded, nothing changes
        error = _scrub(_error_text(exc), api_key)[:500]
        _record_sync(engine, provider_id, ok=False, error=error, upstream=None)
        summary.update({"ok": False, "error": error})
        if trigger != "schedule" or previous != "error":
            _audit_sync(engine, summary, operator)
        return summary
    # The gateway serves chat: ids LiteLLM's cost map knows as embeddings,
    # images, audio… are not published as models.
    upstream_ids = [u for u in listed if not huawei_pricing.is_non_chat(u)]

    with engine.begin() as conn:
        result = _reconcile_catalog(conn, provider, upstream_ids)
    summary.update({
        "upstream_models": len(upstream_ids),
        "skipped_non_chat": len(listed) - len(upstream_ids),
        "models": sorted(m["model_name"] for m in result["live"]),
        "added": result["added"],
        "restored": result["restored"],
        "adopted": result["adopted"],
        "retired": sorted(r["model_name"] for r in result["retired"]),
        "repriced": result["repriced"],
    })
    try:
        summary.update(_sync_routes(
            engine, litellm, provider, api_key, result, gateway_ids,
            rebuild_routes,
        ))
    except Exception as exc:  # noqa: BLE001 - the next sync retries routes
        error = "Gateway: " + _scrub(_error_text(exc), api_key)[:480]
        _record_sync(engine, provider_id, ok=False, error=error,
                     upstream=len(upstream_ids))
        summary.update({"ok": False, "error": error})
        _audit_sync(engine, summary, operator)
        return summary

    _record_sync(engine, provider_id, ok=True, error=None,
                 upstream=len(upstream_ids))
    summary["ok"] = True
    changed = bool(
        summary["added"] or summary["restored"] or summary["adopted"]
        or summary["retired"] or summary["repriced"]
        or summary.get("routes_created") or summary.get("routes_removed")
    )
    if trigger != "schedule" or changed or previous != "ok":
        _audit_sync(engine, summary, operator)
    if any(huawei_pricing.published_price(m) for m in summary["added"]):
        # New MaaS model with a published price: refresh LiteLLM's cost map
        # now instead of waiting for its own reload. Best effort.
        try:
            huawei_pricing.sync_now()
        except Exception:  # noqa: BLE001
            pass
    return summary


def _audit_sync(engine: Engine, summary: dict, operator: dict | None) -> None:
    with engine.begin() as conn:
        provider_audit.emit(
            conn,
            action="provider.refreshed",
            **_operator_ids(operator),
            payload={k: v for k, v in summary.items() if k != "models"},
        )


def sync_due_providers(engine: Engine, *, hours: float,
                       litellm: LiteLLMClient | None = None) -> list[dict]:
    """The automatic leg (jobs worker): sync every ACTIVE provider whose last
    sync is older than ``hours`` (restart-safe — the due time lives in the
    row, not in the process). One provider's failure never blocks the rest."""
    with engine.begin() as conn:
        due = [
            str(r["id"]) for r in conn.execute(
                text(
                    "SELECT id FROM ops.model_providers WHERE status = 'active' "
                    "AND (last_synced_at IS NULL OR last_synced_at < "
                    "     now() - make_interval(secs => :secs)) "
                    "ORDER BY created_at"
                ),
                {"secs": max(float(hours), 0.05) * 3600.0},
            ).mappings()
        ]
    results = []
    for provider_id in due:
        try:
            results.append(sync_provider(
                engine, provider_id, litellm=litellm, trigger="schedule",
            ))
        except Exception as exc:  # noqa: BLE001 - containment per provider
            results.append({"provider_id": provider_id, "ok": False,
                            "error": _error_text(exc)})
    return results


def _refresh_prices_if_due(engine: Engine) -> None:
    """D-048-11, best effort: fetch the vendors' published prices when they
    were never fetched or are older than ``price_refresh_hours``, so a new
    provider's first sync already prices its models. Never blocks the sync."""
    from ..config import get_settings

    try:
        report = price_catalog.refresh(
            engine, max_age_hours=get_settings().price_refresh_hours,
        )
        if report.get("changed"):
            huawei_pricing.sync_now()  # LiteLLM reloads the served cost map
    except Exception:  # noqa: BLE001 - prices refresh on their own schedule
        pass


def refresh_prices(
    engine: Engine,
    *,
    force: bool = False,
    trigger: str = "operator",
    operator: dict | None = None,
    litellm: LiteLLMClient | None = None,
    max_age_hours: float | None = None,
) -> dict:
    """D-048-11 — fetch the prices the vendors PUBLISH (Huawei MaaS billing
    page, LiteLLM's price catalog for OpenAI / DeepSeek / …) when due or
    forced. When a source now publishes different prices, LiteLLM reloads the
    served cost map and every active provider re-syncs, so the catalog and the
    gateway routes carry the new prices. A failed source is recorded and its
    last good copy stays (the bundled prices are the floor): never raises
    for an upstream failure, never invents a price."""
    from ..config import get_settings

    hours = (max_age_hours if max_age_hours is not None
             else get_settings().price_refresh_hours)
    report = price_catalog.refresh(engine, max_age_hours=hours, force=force)
    out: dict[str, Any] = {"trigger": trigger, **report, "providers": []}
    if report["changed"]:
        try:
            huawei_pricing.sync_now()
            out["cost_map_reloaded"] = True
        except Exception as exc:  # noqa: BLE001 - LiteLLM reloads on its own
            out["cost_map_reloaded"] = False
            out["cost_map_error"] = _error_text(exc)[:300]
        with engine.begin() as conn:
            active = [
                str(r[0]) for r in conn.execute(text(
                    "SELECT id FROM ops.model_providers WHERE status = 'active' "
                    "ORDER BY created_at"
                ))
            ]
        for provider_id in active:
            try:
                result = sync_provider(engine, provider_id, litellm=litellm,
                                       trigger="prices", operator=operator)
            except Exception as exc:  # noqa: BLE001 - containment per provider
                result = {"provider_id": provider_id, "ok": False,
                          "error": _error_text(exc)}
            out["providers"].append({
                key: result.get(key)
                for key in ("provider_id", "name", "ok", "error", "repriced")
            })
    if report["changed"] or trigger != "schedule":
        with engine.begin() as conn:
            provider_audit.emit(
                conn,
                action="prices.refreshed",
                **_operator_ids(operator),
                payload={
                    "trigger": trigger,
                    "changed": report["changed"],
                    "sources": report["sources"],
                    "providers": out["providers"],
                },
            )
    out["price_sources"] = price_catalog.status(engine)
    return out


def _retire_all(engine: Engine, litellm: LiteLLMClient,
                provider_id: str) -> dict:
    """Suspend/delete: remove every route of the provider FIRST (fail-closed:
    an unreachable gateway aborts with nothing changed), then retire its
    available models."""
    with engine.begin() as conn:
        rows = _provider_models(conn, provider_id)
    removed = 0
    for row in rows:
        if row["gateway_model_id"]:
            litellm.delete_model(row["gateway_model_id"])
            _set_route(engine, str(row["id"]), None)
            removed += 1
    retired = []
    with engine.begin() as conn:
        for row in rows:
            if row["status"] == "available":
                conn.execute(
                    text(
                        "UPDATE catalog.model_catalog SET status = 'stale', "
                        "updated_at = now() WHERE id = CAST(:id AS uuid)"
                    ),
                    {"id": str(row["id"])},
                )
                retired.append(row["model_name"])
    return {"retired": retired, "routes_removed": removed}


# ------------------------------------------------------------ provider CRUD


def create_provider(
    engine: Engine,
    *,
    name: str,
    base_url: str,
    api_key: str,
    display_name: str | None = None,
    preset: str | None = None,
    input_price_cents_per_m=None,
    output_price_cents_per_m=None,
    operator: dict | None = None,
    litellm: LiteLLMClient | None = None,
    sync: bool = True,
) -> dict:
    """Register a provider (key as envelope ciphertext only) and sync it at
    once: its models reach every organization's Model Access."""
    name = _validate_name(name)
    if not api_key or not api_key.strip():
        raise validation_failed("API key is required.")
    preset = _validate_preset(preset)
    base_url = _base_url_for(base_url, preset)
    cin, cout = _validate_prices(input_price_cents_per_m, output_price_cents_per_m)
    secret, dek, nonce, key_id = _encrypt_key(api_key)
    display = (display_name or "").strip() or None

    with engine.begin() as conn:
        if conn.execute(
            text("SELECT 1 FROM ops.model_providers WHERE name = :n"),
            {"n": name},
        ).first() is not None:
            raise conflict(f"A model provider named '{name}' already exists.")
        provider_id = str(conn.execute(
            text(
                "INSERT INTO ops.model_providers "
                "  (name, display_name, preset, base_url, ciphertext_secret, "
                "   ciphertext_dek, nonce, key_id, input_price_cents_per_m, "
                "   output_price_cents_per_m) "
                "VALUES (:name, :display, :preset, :url, :sec, :dek, :nonce, "
                "        :key_id, :cin, :cout) RETURNING id"
            ),
            {"name": name, "display": display, "preset": preset,
             "url": base_url, "sec": secret, "dek": dek, "nonce": nonce,
             "key_id": key_id, "cin": cin, "cout": cout},
        ).scalar_one())
        provider_audit.emit(
            conn,
            action="provider.created",
            **_operator_ids(operator),
            payload={"provider_id": provider_id, "name": name,
                     "base_url": base_url, "preset": preset},  # never the key
        )
    result: dict[str, Any] = {}
    if sync:
        # D-048-11: published prices first (only when never fetched or stale).
        _refresh_prices_if_due(engine)
        result["sync"] = sync_provider(
            engine, provider_id, litellm=litellm, trigger="create",
            operator=operator,
        )
    with engine.begin() as conn:
        result.update(_public(_provider_row(conn, provider_id)))
    return result


def update_provider(
    engine: Engine,
    provider_id: str,
    changes: dict,
    *,
    operator: dict | None = None,
    litellm: LiteLLMClient | None = None,
) -> dict:
    """Edit display name, URL, key or default prices (D-048-07). A new key or
    URL is probed FIRST: a connection that does not work is never saved. Then
    the provider re-syncs and its routes are rebuilt (new before old)."""
    with engine.begin() as conn:
        current = _provider_row(conn, provider_id, with_key=True)
    updates: dict[str, Any] = {}
    fields: list[str] = []
    if "display_name" in changes:
        updates["display_name"] = (changes["display_name"] or "").strip() or None
        fields.append("display_name")
    base_url = current["base_url"]
    if changes.get("base_url") is not None:
        base_url = _validate_base_url(changes["base_url"])
        if base_url != current["base_url"]:
            updates["base_url"] = base_url
            fields.append("base_url")
    new_key = (changes.get("api_key") or "").strip() or None
    if new_key is not None:
        fields.append("api_key")
    if "input_price_cents_per_m" in changes or "output_price_cents_per_m" in changes:
        cin, cout = _validate_prices(
            changes.get("input_price_cents_per_m"),
            changes.get("output_price_cents_per_m"),
        )
        updates["input_price_cents_per_m"] = cin
        updates["output_price_cents_per_m"] = cout
        fields.append("default_prices")
    if not fields:
        raise validation_failed("Nothing to update.")

    connection_changed = "base_url" in updates or new_key is not None
    if connection_changed:
        probe = probe_upstream(base_url, new_key or _decrypt_key(current),
                               current["preset"])
        if not probe["ok"]:
            raise validation_failed(
                f"The new connection does not work, nothing was saved: "
                f"{probe['error']}"
            )
    if new_key is not None:
        secret, dek, nonce, key_id = _encrypt_key(new_key)
        updates.update({"ciphertext_secret": secret, "ciphertext_dek": dek,
                        "nonce": nonce, "key_id": key_id})

    assignments = ", ".join(f"{column} = :{column}" for column in updates)
    with engine.begin() as conn:
        conn.execute(
            text(
                f"UPDATE ops.model_providers SET {assignments}, "
                "updated_at = now() WHERE id = CAST(:pid AS uuid)"
            ),
            {**updates, "pid": provider_id},
        )
        provider_audit.emit(
            conn,
            action="provider.updated",
            **_operator_ids(operator),
            payload={"provider_id": provider_id, "name": current["name"],
                     "fields": fields},  # names of the fields, never values
        )
    result: dict[str, Any] = {}
    if current["status"] == "active":
        result["sync"] = sync_provider(
            engine, provider_id, litellm=litellm, trigger="update",
            operator=operator,
            rebuild_routes=connection_changed or "default_prices" in fields,
        )
    with engine.begin() as conn:
        result.update(_public(_provider_row(conn, provider_id)))
    return result


def set_provider_status(
    engine: Engine,
    provider_id: str,
    status: str,
    *,
    litellm: LiteLLMClient | None = None,
    operator: dict | None = None,
) -> dict:
    """Suspend (routes removed, models retired for every organization) or
    reactivate (immediate sync restores them)."""
    if status not in ("active", "disabled"):
        raise validation_failed("status must be 'active' or 'disabled'.")
    litellm = litellm or get_litellm()
    with engine.begin() as conn:
        row = _provider_row(conn, provider_id)
    if row["status"] == status:
        return {"id": provider_id, "status": status, "changed": False}
    retired: dict = {}
    if status == "disabled":
        retired = _retire_all(engine, litellm, provider_id)
    with engine.begin() as conn:
        conn.execute(
            text(
                "UPDATE ops.model_providers SET status = :s, "
                "updated_at = now() WHERE id = CAST(:pid AS uuid)"
            ),
            {"s": status, "pid": provider_id},
        )
        provider_audit.emit(
            conn,
            action=(
                "provider.suspended" if status == "disabled"
                else "provider.reactivated"
            ),
            **_operator_ids(operator),
            payload={"provider_id": provider_id, "name": row["name"],
                     **retired},
        )
    result: dict[str, Any] = {"id": provider_id, "status": status,
                              "changed": True, **retired}
    if status == "active":
        result["sync"] = sync_provider(
            engine, provider_id, litellm=litellm, trigger="reactivate",
            operator=operator,
        )
    return result


def delete_provider(
    engine: Engine,
    migrator_engine: Engine,
    provider_id: str,
    *,
    confirm: str | None,
    litellm: LiteLLMClient | None = None,
    operator: dict | None = None,
) -> dict:
    """Delete a provider (typed confirmation). Its routes go first, its
    models are retired for every organization and their rows are KEPT
    (``provider_id`` → NULL): approvals and usage history survive, and a
    provider registered again later adopts them."""
    litellm = litellm or get_litellm()
    with engine.begin() as conn:
        row = _provider_row(conn, provider_id)
    if (confirm or "").strip() != row["name"]:
        raise validation_failed(
            f"Type the provider name ('{row['name']}') to confirm the deletion."
        )
    with migrator_engine.connect() as conn:
        legacy = conn.execute(
            text(
                "SELECT count(*) FROM catalog.model_catalog "
                "WHERE source = 'provider' AND provider_id = CAST(:pid AS uuid)"
            ),
            {"pid": provider_id},
        ).scalar_one()
    if legacy:
        raise conflict(
            "This provider still has per-organization models from before "
            "spec 048; suspend it instead of deleting it."
        )
    retired = _retire_all(engine, litellm, provider_id)
    with engine.begin() as conn:
        conn.execute(
            text("DELETE FROM ops.model_providers WHERE id = CAST(:pid AS uuid)"),
            {"pid": provider_id},
        )
        provider_audit.emit(
            conn,
            action="provider.deleted",
            **_operator_ids(operator),
            payload={"provider_id": provider_id, "name": row["name"],
                     **retired},
        )
    return {"id": provider_id, "name": row["name"], "deleted": True, **retired}


# ------------------------------------------------------------------- reads


def list_providers(engine: Engine, migrator_engine: Engine) -> dict:
    """Every provider with its model counts and how many organizations
    approved its models (a cross-tenant read: ``model_access`` lives under
    RLS, so it runs on the migrator connection, D-CP-10). No key material."""
    with migrator_engine.connect() as conn:
        rows = conn.execute(
            text(
                f"SELECT {', '.join('mp.' + c.strip() for c in _PUBLIC_COLUMNS.split(','))}, "
                "(SELECT count(*) FROM catalog.model_catalog mc "
                "  WHERE mc.provider_id = mp.id AND mc.source = 'central' "
                "  AND mc.status = 'available') AS available_models, "
                "(SELECT count(*) FROM catalog.model_catalog mc "
                "  WHERE mc.provider_id = mp.id AND mc.source = 'central' "
                "  AND mc.status <> 'available') AS retired_models, "
                "(SELECT count(DISTINCT ma.tenant_id) FROM model_access ma "
                "  JOIN catalog.model_catalog mc ON mc.id = ma.model_id "
                "  WHERE mc.provider_id = mp.id AND ma.level = 'org' "
                "  AND ma.status = 'approved') AS organizations "
                "FROM ops.model_providers mp ORDER BY mp.created_at"
            )
        ).mappings().all()
    return {
        "providers": [
            {
                **_public(dict(r)),
                "available_models": int(r["available_models"]),
                "retired_models": int(r["retired_models"]),
                "organizations": int(r["organizations"]),
            }
            for r in rows
        ],
        "ai_credits": credits.equivalences(),
        "price_sources": price_catalog.status(engine),
        # Spec 049 (D-049-01/02): the catalog the console adds providers from.
        "presets": provider_catalog.presets(),
        "hermes_catalog": provider_catalog.hermes_meta(),
    }


def get_provider(engine: Engine, migrator_engine: Engine,
                 provider_id: str) -> dict:
    """Detail: the provider (no key) + its models with status, price per
    million (USD cents; the console adds AI Credits) and approvals."""
    with engine.begin() as conn:
        row = _provider_row(conn, provider_id)
    with migrator_engine.connect() as conn:
        models = conn.execute(
            text(
                "SELECT mc.model_name, mc.upstream_model_id, mc.display_name, "
                "mc.status, mc.input_price_cents_per_m, "
                "mc.output_price_cents_per_m, mc.cache_read_price_cents_per_m, "
                "mc.cache_write_price_cents_per_m, mc.price_schedule, "
                "mc.context_tokens, mc.last_seen_at, mc.price_source, "
                "(mc.gateway_model_id IS NOT NULL) AS routed, "
                "(SELECT count(DISTINCT ma.tenant_id) FROM model_access ma "
                "  WHERE ma.model_id = mc.id AND ma.level = 'org' "
                "  AND ma.status = 'approved') AS organizations "
                "FROM catalog.model_catalog mc "
                "WHERE mc.source = 'central' AND mc.provider_id = CAST(:pid AS uuid) "
                "ORDER BY (mc.status = 'available') DESC, mc.model_name"
            ),
            {"pid": provider_id},
        ).mappings().all()
    return {
        **_public(row),
        "models": [
            {
                "model_name": m["model_name"],
                "upstream_model_id": m["upstream_model_id"] or m["model_name"],
                "display_name": m["display_name"],
                "status": m["status"],
                "input_price_cents_per_m": _num(m["input_price_cents_per_m"]),
                "output_price_cents_per_m": _num(m["output_price_cents_per_m"]),
                "cache_read_price_cents_per_m": _num(
                    m["cache_read_price_cents_per_m"]),
                "cache_write_price_cents_per_m": _num(
                    m["cache_write_price_cents_per_m"]),
                "price_schedule": m["price_schedule"],
                "context_tokens": m["context_tokens"],
                "last_seen_at": _iso(m["last_seen_at"]),
                "routed": bool(m["routed"]),
                "organizations": int(m["organizations"]),
                "price_source": m["price_source"],
            }
            for m in models
        ],
        "ai_credits": credits.equivalences(),
        "price_sources": price_catalog.status(engine),
    }


def platform_catalog_status(conn: Connection) -> dict:
    """What an organization learns about the platform catalog when it
    refreshes its own: how many platform models are available and when the
    platform last synced them (no provider details)."""
    available = conn.execute(
        text(
            "SELECT count(*) FROM catalog.model_catalog "
            "WHERE source = 'central' AND status = 'available'"
        )
    ).scalar_one()
    last = conn.execute(
        text(
            "SELECT max(last_synced_at) FROM ops.model_providers "
            "WHERE status = 'active'"
        )
    ).scalar()
    return {"scope": "platform", "available": int(available),
            "last_synced_at": _iso(last), "automatic": True}


def legacy_enablement_gone() -> None:
    raise gone(LEGACY_ENABLEMENT_GONE)


# ------------------------------------------------- BYOK gating per tenant (043)


def list_byok_policy(migrator_engine: Engine) -> list[dict]:
    """All tenants with their BYOK flag (cross-tenant migrator read).
    Spec 050 (D-050-01): tenants without a policy row have BYOK off."""
    with migrator_engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT t.id, t.slug, t.name, t.status, "
                "COALESCE(p.byok_allowed, false) AS byok_allowed, "
                "p.set_at, p.set_by "
                "FROM tenants t "
                "LEFT JOIN ops.tenant_byok_policy p ON p.tenant_id = t.id "
                "ORDER BY t.name"
            )
        ).mappings()
    return [
        {
            "tenant_id": str(r["id"]),
            "slug": r["slug"],
            "name": r["name"],
            "status": r["status"],
            "byok_allowed": bool(r["byok_allowed"]),
            "set_at": r["set_at"].isoformat() if r["set_at"] else None,
            "set_by": r["set_by"],
        }
        for r in rows
    ]


def set_byok_policy(
    engine: Engine,
    migrator_engine: Engine,
    tenant_id: str,
    byok_allowed: bool,
    *,
    operator: dict | None = None,
) -> dict:
    """Upsert the BYOK policy for a tenant + audit in ops.provider_audit."""
    tenant_id = require_uuid(tenant_id, "tenant_id")
    # Verify tenant exists (cross-tenant migrator read)
    with migrator_engine.connect() as conn:
        row = conn.execute(
            text("SELECT id, slug, name FROM tenants WHERE id = CAST(:tid AS uuid)"),
            {"tid": tenant_id},
        ).mappings().first()
    if row is None:
        raise not_found("Tenant not found.")
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO ops.tenant_byok_policy "
                "  (tenant_id, byok_allowed, set_at, set_by) "
                "VALUES (CAST(:tid AS uuid), :allowed, now(), :by) "
                "ON CONFLICT (tenant_id) DO UPDATE SET "
                "  byok_allowed = EXCLUDED.byok_allowed, "
                "  set_at = now(), set_by = EXCLUDED.set_by"
            ),
            {"tid": tenant_id, "allowed": byok_allowed,
             "by": (operator or {}).get("username")},
        )
        provider_audit.emit(
            conn,
            action="provider.byok_policy_set",
            **_operator_ids(operator),
            payload={
                "tenant_id": tenant_id,
                "slug": row["slug"],
                "byok_allowed": byok_allowed,
            },
        )
    return {
        "tenant_id": tenant_id,
        "slug": row["slug"],
        "byok_allowed": byok_allowed,
    }


def tenant_byok_allowed(conn: Connection, tenant_id: str) -> bool:
    """Read the BYOK policy for a tenant on a tenant-scoped connection.
    Spec 050 (D-050-01): organizations do not bring their own models — no
    row = false; only the provider re-enables it per client."""
    row = conn.execute(
        text(
            "SELECT COALESCE("
            "  (SELECT byok_allowed FROM ops.tenant_byok_policy "
            "   WHERE tenant_id = CAST(:tid AS uuid)), false)"
        ),
        {"tid": tenant_id},
    ).scalar()
    return bool(row)
