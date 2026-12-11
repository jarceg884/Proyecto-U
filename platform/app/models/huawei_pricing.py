"""Published model prices of the platform catalog (spec 005 REQ-MDL-004 →
spec 048 D-048-03/11 → spec 049 D-049-03/04/05).

Sources (``price_catalog`` fetches them on its own, every
``price_refresh_hours`` and on "Refresh prices" in the Provider Console):

- Huawei Cloud MaaS: the official billing page (Huawei exposes no pricing
  API) — https://support.huaweicloud.com/intl/en-us/price-maas/price-maas-0002.html
  The page prices by time of day (Period 1 08:00–20:59 / Period 2 21:00–07:59,
  Beijing Time) and, for some models, by context tier: each model keeps that
  ``schedule`` and the gateway bills the rate in force (LiteLLM
  ``off_peak_pricing`` / ``tiered_pricing``, spec 049 D-049-05).
- Every other vendor of the provider catalog (Hermes Agent's registry):
  models.dev — the catalog Hermes Agent prices with — and LiteLLM's price
  catalog as the fallback, always that vendor's own entries.

Cache prices (D-049-04): cache read (cache hit) and cache write (cache
creation) travel with every price, to the catalog and to the gateway route.

The table ``_USD_PER_MILLION`` below and ``litellm_base_cost_map.json`` are
the BUNDLED floor: what the platform knew when it was built. The last good
copy fetched from each source wins over them; a failed fetch keeps the last
good copy. A price nobody publishes is never invented (constitution I).

Everything is also served to LiteLLM as its model cost map
(``GET /api/models/cost-map`` == ``LITELLM_MODEL_COST_MAP_URL``, reloaded with
``POST /reload/model_cost_map`` — arquitectura.md §Pricing).
"""
from __future__ import annotations

import json
from functools import lru_cache
from typing import Any

import httpx

from ..config import get_settings
from ..errors import service_unavailable

# Bundled floor — model_name (as GET /models returns it, lowercase) -> USD per
# million tokens, Period 1. cache_read = input price on a cache hit; None = no
# cache-hit pricing (no discount). The live billing page wins (with its
# periods and tiers).
_USD_PER_MILLION = {
    "glm-5.3":                   {"input": 1.40,  "output": 4.40,  "cache_read": 0.26},
    "glm-5.2":                   {"input": 1.40,  "output": 4.40,  "cache_read": 0.26},
    # GLM-5.1: pricing by context length — worst case = the >=32K tier.
    "glm-5.1":                   {"input": 1.078, "output": 3.774, "cache_read": 0.27},
    "deepseek-v4.1-flash":       {"input": 0.30,  "output": 1.20,  "cache_read": 0.03},
    "deepseek-v4.1-flash-1017":  {"input": 0.30,  "output": 1.20,  "cache_read": 0.03},
    "deepseek-v4-flash":         {"input": 0.135, "output": 0.27,  "cache_read": None},
}

# Documented context (Model List intl) — LiteLLM enforces the window with it
# when the deployment does not carry its own.
_MAX_TOKENS = {
    "glm-5.3": 1_000_000,
    "glm-5.2": 1_000_000,
    "glm-5.1": 198_000,
    "deepseek-v4.1-flash": 1_000_000,
    "deepseek-v4.1-flash-1017": 1_000_000,
    "deepseek-v4-flash": 1_000_000,
}

_CHAT_MODES = (None, "chat", "completion", "responses")
_NO_LIMIT = 1_000_000_000  # last context tier: LiteLLM falls back to it anyway


def normalize_model_name(raw: str) -> str:
    """Upstream ids already come lowercase with dashes (verified on a live
    GET /models); normalized anyway so a match never fails on case."""
    return (raw or "").strip().lower()


# --------------------------------------------------------------- conversions


def _cents(usd_per_m: Any) -> float | None:
    """USD per million → USD cents per million (the catalog's unit)."""
    if usd_per_m is None or isinstance(usd_per_m, bool):
        return None
    return round(float(usd_per_m) * 100, 3)


def _per_token(usd_per_m: Any) -> float | None:
    """USD per million → USD per token (LiteLLM's unit)."""
    if usd_per_m is None or isinstance(usd_per_m, bool):
        return None
    return float(usd_per_m) / 1_000_000.0


def _cents_per_m(usd_per_token: Any) -> float | None:
    if isinstance(usd_per_token, bool) or not isinstance(usd_per_token, (int, float)):
        return None
    return round(float(usd_per_token) * 100_000_000.0, 3)


def _usd_per_m(usd_per_token: Any) -> float | None:
    if isinstance(usd_per_token, bool) or not isinstance(usd_per_token, (int, float)):
        return None
    return float(usd_per_token) * 1_000_000.0


def schedule_cents(schedule: dict | None) -> dict | None:
    """A schedule in USD per million → the catalog's ``price_schedule``
    (USD cents per million, the contract of spec 049)."""
    if not schedule or not schedule.get("rates"):
        return None
    return {
        "source": schedule.get("source"),
        "timezone": schedule.get("timezone") or "UTC",
        "timezone_label": schedule.get("timezone_label") or "",
        "utc_offset_minutes": int(schedule.get("utc_offset_minutes") or 0),
        "periods": [
            {k: p.get(k) for k in ("key", "label", "start", "end", "off_peak")}
            for p in schedule.get("periods") or []
        ],
        "rates": [
            {
                "period": r.get("period"),
                "min_tokens": r.get("min_tokens"),
                "max_tokens": r.get("max_tokens"),
                "input_cents_per_m": _cents(r.get("input")),
                "output_cents_per_m": _cents(r.get("output")),
                "cache_read_cents_per_m": _cents(r.get("cache_read")),
                "cache_write_cents_per_m": _cents(r.get("cache_write")),
            }
            for r in schedule["rates"]
        ],
    }


def _standard_rates(schedule: dict) -> list[dict]:
    standard = {p["key"] for p in schedule.get("periods") or [] if not p.get("off_peak")}
    return [r for r in schedule["rates"] if r.get("period") is None or r["period"] in standard]


def _flat_from_schedule(schedule: dict | None, fallback: dict) -> dict:
    """The flat (headline) price: the standard period's first context tier."""
    if not schedule or not schedule.get("rates"):
        return fallback
    rows = _standard_rates(schedule) or schedule["rates"]
    first = min(rows, key=lambda r: (r.get("min_tokens") or 0))
    return {k: first.get(k) for k in ("input", "output", "cache_read", "cache_write")}


def _utc_window(period: dict, offset_minutes: int) -> str:
    def shift(hhmm: str) -> str:
        hours, minutes = (int(x) for x in hhmm.split(":"))
        total = (hours * 60 + minutes - offset_minutes) % 1440
        return f"{total // 60:02d}:{total % 60:02d}"

    return f"{shift(period['start'])}-{shift(period['end'])}"


def _litellm_rates(row: dict) -> dict[str, float]:
    out: dict[str, float] = {}
    for key, field in (("input", "input_cost_per_token"),
                       ("output", "output_cost_per_token"),
                       ("cache_read", "cache_read_input_token_cost"),
                       ("cache_write", "cache_creation_input_token_cost")):
        value = _per_token(row.get(key))
        if value is not None:
            out[field] = value
    return out


def gateway_pricing(flat: dict, schedule: dict | None, context: int | None = None
                    ) -> dict[str, Any]:
    """What a gateway route carries (USD per token, LiteLLM's fields):
    flat rates + cache rates, ``tiered_pricing`` for context tiers of the
    standard period and ``off_peak_pricing`` (hours in UTC) for the cheaper
    period(s) — D-049-04/05. An off-peak period with several tiers bills its
    highest tier (LiteLLM applies one flat off-peak rate: never under-bills)."""
    out: dict[str, Any] = {"rates": _litellm_rates(flat), "tiered_pricing": None,
                           "off_peak_pricing": None}
    if not schedule or not schedule.get("rates"):
        return out
    tiers = sorted(
        (r for r in _standard_rates(schedule) if r.get("min_tokens") is not None),
        key=lambda r: r["min_tokens"],
    )
    if tiers:
        out["tiered_pricing"] = [
            {"range": [int(r["min_tokens"]),
                       int(r["max_tokens"]) if r.get("max_tokens") else _NO_LIMIT],
             **_litellm_rates(r)}
            for r in tiers
        ]
    off = [p for p in schedule.get("periods") or [] if p.get("off_peak")]
    off_rates = [r for r in schedule["rates"] if r.get("period") in {p["key"] for p in off}]
    if off and off_rates:
        worst = max(off_rates, key=lambda r: (r["input"], r["output"]))
        offset = int(schedule.get("utc_offset_minutes") or 0)
        out["off_peak_pricing"] = {
            "hours_utc": [_utc_window(p, offset) for p in off],
            **_litellm_rates(worst),
        }
    return out


# ------------------------------------------------------------------ sources


def _huawei_rows() -> dict[str, dict[str, Any]]:
    """Huawei MaaS prices (USD per million): the bundled floor with the last
    good copy of the official billing page on top (the page wins)."""
    from . import price_catalog

    rows: dict[str, dict[str, Any]] = {
        name: {**row, "cache_write": None} for name, row in _USD_PER_MILLION.items()
    }
    live, _updated_on = price_catalog.live_huawei()
    for name, row in live.items():
        try:
            cache = row.get("cache_read")
            parsed: dict[str, Any] = {
                "input": float(row["input"]),
                "output": float(row["output"]),
                "cache_read": float(cache) if cache is not None else None,
                "cache_write": None,
            }
        except (AttributeError, KeyError, TypeError, ValueError):
            continue
        schedule = row.get("schedule") if isinstance(row.get("schedule"), dict) else None
        if schedule:
            parsed.update(_flat_from_schedule(schedule, parsed))
            parsed["schedule"] = schedule
        rows[normalize_model_name(name)] = parsed
    return rows


@lru_cache(maxsize=1)
def _bundled_cost_map() -> dict[str, dict[str, Any]]:
    """LiteLLM's cost map as bundled with the platform, read once."""
    from pathlib import Path

    base_path = Path(__file__).parent / "litellm_base_cost_map.json"
    try:
        return json.loads(base_path.read_text())
    except (OSError, ValueError):
        return {}


def _base_cost_map() -> dict[str, dict[str, Any]]:
    """LiteLLM's price catalog as last fetched, else the bundled copy."""
    from . import price_catalog

    return price_catalog.live_litellm() or _bundled_cost_map()


def price_for(model_name: str) -> dict[str, Any] | None:
    """-> {input_cost_per_token, output_cost_per_token, cache_read_input_token_cost}
    in USD per token, ready for litellm_params/model_info. None when Huawei
    publishes no price for that model (unknown — honest, never invented)."""
    row = _huawei_rows().get(normalize_model_name(model_name))
    if row is None:
        return None
    return _litellm_rates(row)


def is_non_chat(upstream_id: str) -> bool:
    """True when LiteLLM's price catalog knows this id as a non-chat model
    (embedding, image, audio, moderation…). Unknown ids are not filtered."""
    entry = _base_cost_map().get((upstream_id or "").strip())
    return isinstance(entry, dict) and entry.get("mode") not in _CHAT_MODES


def _litellm_entry(upstream_id: str, preset: str | None
                   ) -> tuple[str, dict[str, Any]] | None:
    """(key, entry) of LiteLLM's price catalog for this id. Without a preset
    (pre-048 callers): the exact id, any vendor. With one: only entries of
    that preset's vendor, plain or ``<vendor>/<id>``."""
    from . import provider_catalog

    cost_map = _base_cost_map()
    raw = (upstream_id or "").strip()
    if preset is None:
        entry = cost_map.get(raw)
        if isinstance(entry, dict) and entry.get("mode") in _CHAT_MODES:
            return raw, entry
        return None
    plan = provider_catalog.preset(preset)
    vendors = tuple((plan or {}).get("litellm_vendors") or ())
    if not vendors:
        return None
    bare = raw.split("/", 1)[1] if raw.startswith("models/") else raw
    for key in dict.fromkeys((raw, bare, *(f"{v}/{bare}" for v in vendors))):
        entry = cost_map.get(key)
        if (isinstance(entry, dict) and entry.get("mode") in _CHAT_MODES
                and entry.get("litellm_provider") in vendors):
            return key, entry
    return None


def _models_dev_entry(models_dev_id: str, upstream_id: str) -> dict | None:
    """models.dev entry of THAT vendor for an upstream id (exact, lowercase,
    without Google's ``models/`` prefix, without a ``vendor/`` prefix)."""
    from . import price_catalog

    provider = price_catalog.live_models_dev().get(models_dev_id) or {}
    models = provider.get("models") or {}
    raw = (upstream_id or "").strip()
    candidates = [raw, raw.lower()]
    if raw.startswith("models/"):
        candidates.append(raw[len("models/"):])
    if "/" in raw:
        candidates.append(raw.split("/", 1)[1])
    for key in candidates:
        entry = models.get(key)
        if isinstance(entry, dict):
            return entry
    return None


def _models_dev_schedule(entry: dict) -> dict | None:
    """models.dev context tiers → a tier-only schedule (no periods)."""
    tiers: list[dict] = list(entry.get("tiers") or [])
    if not tiers:
        return None
    rates = [{"period": None, "min_tokens": 0, "max_tokens": tiers[0]["above"],
              **{k: entry.get(k) for k in ("input", "output", "cache_read", "cache_write")}}]
    for i, tier in enumerate(tiers):
        upper = tiers[i + 1]["above"] if i + 1 < len(tiers) else None
        rates.append({"period": None, "min_tokens": tier["above"], "max_tokens": upper,
                      **{k: tier.get(k) for k in ("input", "output", "cache_read",
                                                  "cache_write")}})
    return {"source": "models_dev", "timezone": "UTC", "timezone_label": "",
            "utc_offset_minutes": 0, "periods": [], "rates": rates}


def _priced(flat: dict, schedule: dict | None, context: int | None, source: str,
            cost_map_openai: bool) -> dict[str, Any]:
    gateway = gateway_pricing(flat, schedule, context)
    return {
        "input": _cents(flat.get("input")),
        "output": _cents(flat.get("output")),
        "cache_read": _cents(flat.get("cache_read")),
        "cache_write": _cents(flat.get("cache_write")),
        "context": context,
        "source": source,
        "cost_map_openai": cost_map_openai,
        "schedule": schedule_cents(schedule),
        "gateway": gateway,
    }


def published_price(upstream_id: str, preset: str | None = None
                    ) -> dict[str, Any] | None:
    """Price the vendor PUBLISHES for an upstream model id (spec 048
    D-048-03/11, spec 049 D-049-03/04/05), USD cents per million tokens.

    -> ``{input, output, cache_read, cache_write, context, source,
    cost_map_openai, schedule, gateway}`` or None when nobody publishes a price
    for that id. ``preset`` = the provider's preset: ``huawei-maas`` → the
    Huawei billing page only; any other → models.dev (that vendor's entry),
    then LiteLLM's catalog (that vendor's entries); None → Huawei, then any
    exact LiteLLM entry (pre-048 behaviour). ``gateway`` = what a route
    carries (LiteLLM fields: rates, ``tiered_pricing``, ``off_peak_pricing``).
    ``cost_map_openai`` says the served cost map prices that exact id for an
    ``openai/`` route, so a route named like the id can rely on it.
    """
    from . import provider_catalog

    name = normalize_model_name(upstream_id)
    if preset in (None, "huawei-maas"):
        row = _huawei_rows().get(name)
        if row is not None:
            return _priced(row, row.get("schedule"), _MAX_TOKENS.get(name),
                           "huawei", False)
        if preset == "huawei-maas":
            return None
    plan = provider_catalog.preset(preset) if preset else None
    if plan and plan.get("models_dev_id"):
        entry = _models_dev_entry(plan["models_dev_id"], upstream_id)
        if entry is not None:
            return _priced(entry, _models_dev_schedule(entry), entry.get("context"),
                           "models_dev", False)
    found = _litellm_entry(upstream_id, preset)
    if found is None:
        return None
    key, entry = found
    flat = {
        "input": _usd_per_m(entry.get("input_cost_per_token")),
        "output": _usd_per_m(entry.get("output_cost_per_token")),
        "cache_read": _usd_per_m(entry.get("cache_read_input_token_cost")),
        "cache_write": _usd_per_m(entry.get("cache_creation_input_token_cost")),
    }
    if flat["input"] is None or flat["output"] is None:
        return None
    context = entry.get("max_input_tokens") or entry.get("max_tokens")
    return _priced(
        flat, None, context if isinstance(context, int) else None, "litellm",
        entry.get("litellm_provider") == "openai" and key == (upstream_id or "").strip(),
    )


def build_cost_map() -> dict[str, dict[str, Any]]:
    """Full cost map in the format LiteLLM expects for
    ``LITELLM_MODEL_COST_MAP_URL``.

    LiteLLM requires >= 50 entries (its own integrity guard, v1.106.3: "Fetched
    model cost map has only N models (minimum=50) ... Falling back to local
    backup"), so the base is LiteLLM's own price catalog (as last fetched, else
    the bundled ``litellm_base_cost_map.json``) and on top the Huawei MaaS
    models with the billing page's prices — cache, context tiers and
    time-of-day periods included (spec 049). Read fresh: LiteLLM asks for it
    right after a price change."""
    from . import price_catalog

    price_catalog.invalidate()
    out: dict[str, dict[str, Any]] = dict(_base_cost_map())
    for name, row in _huawei_rows().items():
        gateway = gateway_pricing(row, row.get("schedule"), _MAX_TOKENS.get(name))
        entry: dict[str, Any] = {
            **gateway["rates"],
            "litellm_provider": "openai",
            "mode": "chat",
        }
        if gateway["tiered_pricing"]:
            entry["tiered_pricing"] = gateway["tiered_pricing"]
        if gateway["off_peak_pricing"]:
            entry["off_peak_pricing"] = gateway["off_peak_pricing"]
        if name in _MAX_TOKENS:
            entry["max_tokens"] = _MAX_TOKENS[name]
            entry["max_input_tokens"] = _MAX_TOKENS[name]
        out[name] = entry
    return out


def sync_catalog_prices() -> dict:
    """Bring the MaaS rows of ``catalog.model_catalog`` to the published
    Huawei prices (USD cents per million = USD per million × 100), schedule
    included.

    The consoles (Models/Usage) and billing read prices from the catalog;
    this is the bridge after every cost-map reload, so both sides tell the
    same story (Miller: "prices must be dynamic"). Only central rows of a
    Huawei MaaS provider (or without provider, pre-048) — never a BYOK row
    nor another vendor's model. Best effort: a DB failure never breaks the
    proxy reload."""
    from sqlalchemy import text

    from ..db import get_engine

    updated = 0
    try:
        engine = get_engine()
        with engine.begin() as conn:
            for name, row in _huawei_rows().items():
                schedule = schedule_cents(row.get("schedule"))
                result = conn.execute(
                    text(
                        "UPDATE catalog.model_catalog mc SET "
                        "input_price_cents_per_m = :inp, "
                        "output_price_cents_per_m = :outp, "
                        "cache_read_price_cents_per_m = :cache, "
                        "cache_write_price_cents_per_m = :cache_w, "
                        "price_schedule = CAST(:sched AS jsonb), "
                        "price_source = 'huawei', "
                        "updated_at = now() "
                        "WHERE mc.source = 'central' "
                        "AND lower(mc.model_name) = :name "
                        "AND (mc.provider_id IS NULL OR EXISTS ("
                        "  SELECT 1 FROM ops.model_providers mp "
                        "  WHERE mp.id = mc.provider_id "
                        "  AND COALESCE(mp.preset, 'huawei-maas') = 'huawei-maas'))"
                    ),
                    {
                        "inp": _cents(row["input"]),
                        "outp": _cents(row["output"]),
                        "cache": _cents(row.get("cache_read")),
                        "cache_w": _cents(row.get("cache_write")),
                        "sched": json.dumps(schedule) if schedule else None,
                        "name": name,
                    },
                )
                updated += result.rowcount or 0
    except Exception:  # noqa: BLE001 - the proxy's pricing does not depend on the DB
        return {"updated": updated, "error": "catalog sync skipped"}
    return {"updated": updated}


def sync_now() -> dict:
    """Force an IMMEDIATE reload of the cost map in the real proxy (instead
    of waiting for its schedule) — ``POST /reload/model_cost_map``, contract
    verified against litellm v1.106.3 — and bring the catalog to the same
    prices so the consoles show what the gateway bills."""
    settings = get_settings()
    base = (settings.litellm_base_url or "").rstrip("/")
    key = settings.litellm_master_key or ""
    if not base or not key:
        raise service_unavailable(
            "LiteLLM proxy is not configured "
            "(TRUST_LITELLM_BASE_URL / TRUST_LITELLM_MASTER_KEY)."
        )
    try:
        resp = httpx.post(
            f"{base}/reload/model_cost_map",
            headers={"Authorization": f"Bearer {key}"},
            timeout=30.0,
        )
    except httpx.HTTPError as exc:
        raise service_unavailable(f"LiteLLM proxy unreachable: {exc}") from exc
    if resp.status_code >= 400:
        raise service_unavailable(
            f"LiteLLM /reload/model_cost_map failed: {resp.status_code} "
            f"{resp.text[:200]}"
        )
    catalog = sync_catalog_prices()
    return {
        "reloaded": True,
        "models": len(_huawei_rows()),
        "catalog": catalog,
    }
