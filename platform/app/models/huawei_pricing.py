"""Published model prices of the platform catalog (spec 005 REQ-MDL-004 →
spec 048 D-048-03/11).

Sources (``price_catalog`` fetches them on its own, every
``price_refresh_hours`` and on "Refresh prices" in the Provider Console):

- Huawei Cloud MaaS: the official billing page (Huawei exposes no pricing
  API) — https://support.huaweicloud.com/intl/en-us/price-maas/price-maas-0002.html
  WORST-CASE convention (same as ``litellm-real/config.yaml``): Period 1
  (08:00-20:59 GMT+8, the most expensive one) when there is peak/off-peak
  pricing; the >=32K tier when pricing depends on the context length.
- OpenAI, DeepSeek and the other vendors: LiteLLM's maintained price catalog
  (``model_prices_and_context_window.json``) — the same map the gateway
  bills with.

The table ``_USD_PER_MILLION`` below and ``litellm_base_cost_map.json`` are
the BUNDLED floor: what the platform knew when it was built ("Updated on
2026-10-27" for Huawei). The last good copy fetched from each source wins
over them; a failed fetch keeps the last good copy. A price nobody publishes
is never invented (constitution I): the provider's default prices apply, or
"No price".

Everything is served to LiteLLM as its model cost map
(``GET /api/models/cost-map`` == ``LITELLM_MODEL_COST_MAP_URL``, reloaded with
``POST /reload/model_cost_map`` — arquitectura.md §Pricing): "all pricing
lives in LiteLLM" (Miller), never in a parallel table maintained by hand.
"""
from __future__ import annotations

from functools import lru_cache
from typing import Any

import httpx

from ..config import get_settings
from ..errors import service_unavailable

# Bundled floor — model_name (as GET /models returns it, lowercase) -> USD per
# million tokens, Period 1 (worst case). cache_read = input price on a cache
# hit; None = no cache-hit pricing (no discount). The live billing page wins.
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

# Which LiteLLM price entries a provider preset may use (D-048-11): a vendor's
# price only for that vendor's API. MaaS ids are priced by Huawei only.
_LITELLM_PROVIDERS: dict[str, tuple[str, ...]] = {
    "openai": ("openai",),
    "deepseek": ("deepseek",),
    # An OpenAI-compatible endpoint serving OpenAI models (a proxy/gateway).
    "openai-compatible": ("openai",),
}

_CHAT_MODES = (None, "chat", "completion", "responses")


def normalize_model_name(raw: str) -> str:
    """Upstream ids already come lowercase with dashes (verified on a live
    GET /models); normalized anyway so a match never fails on case."""
    return (raw or "").strip().lower()


def _huawei_rows() -> dict[str, dict[str, Any]]:
    """Huawei MaaS prices (USD per million): the bundled floor with the last
    good copy of the official billing page on top (the page wins)."""
    from . import price_catalog

    rows = {name: dict(row) for name, row in _USD_PER_MILLION.items()}
    live, _updated_on = price_catalog.live_huawei()
    for name, row in live.items():
        try:
            cache = row.get("cache_read")
            rows[normalize_model_name(name)] = {
                "input": float(row["input"]),
                "output": float(row["output"]),
                "cache_read": float(cache) if cache is not None else None,
            }
        except (AttributeError, KeyError, TypeError, ValueError):
            continue
    return rows


@lru_cache(maxsize=1)
def _bundled_cost_map() -> dict[str, dict[str, Any]]:
    """LiteLLM's cost map as bundled with the platform, read once."""
    import json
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
    out: dict[str, Any] = {
        "input_cost_per_token": row["input"] / 1_000_000.0,
        "output_cost_per_token": row["output"] / 1_000_000.0,
    }
    if row["cache_read"] is not None:
        out["cache_read_input_token_cost"] = row["cache_read"] / 1_000_000.0
    return out


def is_non_chat(upstream_id: str) -> bool:
    """True when LiteLLM's price catalog knows this id as a non-chat model
    (embedding, image, audio, moderation…). Unknown ids are not filtered."""
    entry = _base_cost_map().get((upstream_id or "").strip())
    return isinstance(entry, dict) and entry.get("mode") not in _CHAT_MODES


def _cents_per_m(usd_per_token: Any) -> float | None:
    if isinstance(usd_per_token, bool) or not isinstance(usd_per_token, (int, float)):
        return None
    return round(float(usd_per_token) * 100_000_000.0, 3)


def _litellm_entry(upstream_id: str, preset: str | None
                   ) -> tuple[str, dict[str, Any]] | None:
    """(key, entry) of LiteLLM's price catalog for this id. Without a preset
    (BYOK discovery, pre-048 callers): the exact id, any vendor. With one:
    only entries of that preset's vendor, plain or ``<vendor>/<id>``."""
    cost_map = _base_cost_map()
    raw = (upstream_id or "").strip()
    if preset is None:
        entry = cost_map.get(raw)
        if isinstance(entry, dict) and entry.get("mode") in _CHAT_MODES:
            return raw, entry
        return None
    vendors = _LITELLM_PROVIDERS.get(preset)
    if not vendors:
        return None
    for key in (raw, *(f"{vendor}/{raw}" for vendor in vendors)):
        entry = cost_map.get(key)
        if (isinstance(entry, dict) and entry.get("mode") in _CHAT_MODES
                and entry.get("litellm_provider") in vendors):
            return key, entry
    return None


def published_price(upstream_id: str, preset: str | None = None
                    ) -> dict[str, Any] | None:
    """Price the vendor PUBLISHES for an upstream model id (spec 048,
    D-048-03/11), in USD cents per million tokens — the catalog's unit.

    -> ``{input, output, cache_read, context, source, cost_map_openai}`` or
    None when nobody publishes a price for that id. ``preset`` is the
    provider's preset: ``huawei-maas`` → the Huawei billing page only;
    ``openai`` / ``deepseek`` / ``openai-compatible`` → LiteLLM's price
    catalog, entries of that vendor only; None → Huawei, then any exact
    LiteLLM entry (pre-048 behaviour). ``cost_map_openai`` says the served
    cost map prices that exact id for an ``openai/`` route, so a route named
    like the id can rely on it (cache-hit pricing included).
    """
    name = normalize_model_name(upstream_id)
    if preset in (None, "huawei-maas"):
        row = _huawei_rows().get(name)
        if row is not None:
            return {
                "input": round(row["input"] * 100, 3),
                "output": round(row["output"] * 100, 3),
                "cache_read": (
                    round(row["cache_read"] * 100, 3)
                    if row["cache_read"] is not None else None
                ),
                "context": _MAX_TOKENS.get(name),
                "source": "huawei",
                "cost_map_openai": True,
            }
        if preset == "huawei-maas":
            return None
    found = _litellm_entry(upstream_id, preset)
    if found is None:
        return None
    key, entry = found
    cin = _cents_per_m(entry.get("input_cost_per_token"))
    cout = _cents_per_m(entry.get("output_cost_per_token"))
    if cin is None or cout is None:
        return None
    context = entry.get("max_input_tokens") or entry.get("max_tokens")
    return {
        "input": cin,
        "output": cout,
        "cache_read": _cents_per_m(entry.get("cache_read_input_token_cost")),
        "context": context if isinstance(context, int) else None,
        "source": "litellm",
        "cost_map_openai": (
            entry.get("litellm_provider") == "openai"
            and key == (upstream_id or "").strip()
        ),
    }


def build_cost_map() -> dict[str, dict[str, Any]]:
    """Full cost map in the format LiteLLM expects for
    ``LITELLM_MODEL_COST_MAP_URL``.

    LiteLLM requires >= 50 entries (its own integrity guard, v1.106.3: "Fetched
    model cost map has only N models (minimum=50) ... Falling back to local
    backup"), so the base is LiteLLM's own price catalog (as last fetched, else
    the bundled ``litellm_base_cost_map.json``) and on top the Huawei MaaS
    models with the billing page's prices — the source of truth for those
    (LiteLLM's catalog does not know GLM/DeepSeek-on-MaaS). Read fresh: LiteLLM
    asks for it right after a price change."""
    from . import price_catalog

    price_catalog.invalidate()
    out: dict[str, dict[str, Any]] = dict(_base_cost_map())
    for name, row in _huawei_rows().items():
        entry: dict[str, Any] = {
            "input_cost_per_token": row["input"] / 1_000_000.0,
            "output_cost_per_token": row["output"] / 1_000_000.0,
            "litellm_provider": "openai",
            "mode": "chat",
        }
        if name in _MAX_TOKENS:
            entry["max_tokens"] = _MAX_TOKENS[name]
            entry["max_input_tokens"] = _MAX_TOKENS[name]
        if row["cache_read"] is not None:
            entry["cache_read_input_token_cost"] = row["cache_read"] / 1_000_000.0
        out[name] = entry
    return out


def sync_catalog_prices() -> dict:
    """Bring the MaaS rows of ``catalog.model_catalog`` to the published
    Huawei prices (USD cents per million = USD per million × 100).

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
                result = conn.execute(
                    text(
                        "UPDATE catalog.model_catalog mc SET "
                        "input_price_cents_per_m = :inp, "
                        "output_price_cents_per_m = :outp, "
                        "cache_read_price_cents_per_m = :cache, "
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
                        "inp": round(row["input"] * 100, 3),
                        "outp": round(row["output"] * 100, 3),
                        "cache": (
                            round(row["cache_read"] * 100, 3)
                            if row["cache_read"] is not None else None
                        ),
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
