"""Catalog of the model providers the platform can register (spec 049).

D-049-01: the catalog IS Hermes Agent's provider registry — every provider a
Hermes Agent user can pick — exported from a Hermes checkout by
``platform/scripts/export_hermes_providers.py`` into ``hermes_providers.json``
(public metadata only: names, URLs, protocol, auth kind, env var NAMES). The
platform adds Huawei Cloud MaaS, its own provider (Hermes reaches it as a custom
OpenAI-compatible endpoint). Legacy preset ids stay: ``openai`` (= Hermes
``openai-api``), ``openai-compatible`` (= Hermes ``custom``).

D-049-02: the platform gateway calls a provider with a SERVER-SIDE API key over
OpenAI Chat Completions or Anthropic Messages. Cloud-credential providers (AWS
Bedrock, Google Vertex AI) and personal sign-in subscriptions are listed with
the reason they cannot be registered (yet).

D-049-03: where each preset's prices come from — Huawei's billing page for
MaaS; models.dev (the catalog Hermes Agent prices with, via Hermes' own
models.dev id map) and then LiteLLM's catalog (that vendor's entries only) for
every other vendor.
"""
from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

_HERMES_FILE = Path(__file__).parent / "hermes_providers.json"

# Hermes id -> preset id kept from spec 048 (stored in ops.model_providers.preset).
LEGACY_IDS = {"openai-api": "openai", "custom": "openai-compatible"}

GROUPS = ("platform", "openai", "anthropic", "self_hosted", "cloud", "sign_in")

MAAS_PRESET: dict[str, Any] = {
    "id": "huawei-maas",
    "label": "Huawei Cloud MaaS",
    "description": (
        "Huawei Cloud ModelArts Studio (MaaS) model inference, OpenAI-compatible "
        "API. Prices from Huawei's official billing page, including its "
        "time-of-day periods (Beijing Time)."
    ),
    "group": "platform",
    "protocol": "openai",
    "base_url": "https://api-ap-southeast-1.modelarts-maas.com/openai/v1",
    "base_url_editable": True,
    "models_url": "",
    "docs_url": "https://support.huaweicloud.com/intl/en-us/price-maas/price-maas-0002.html",
    "suggested_name": "huawei-cloud-maas",
    "available": True,
    "unavailable_reason": None,
    "hermes": False,
    "hermes_id": None,
    "price_sources": ["huawei"],
    "time_of_day_pricing": True,
    "models_dev_id": None,
    "litellm_vendors": [],
}

# models.dev ids of vendors Hermes Agent does not map itself (same vendor, same
# id family on models.dev).
_MODELS_DEV_EXTRA = {
    "alibaba-cn": "alibaba-cn",
    "alibaba-coding-plan": "alibaba-coding-plan",
    "alibaba-coding-plan-cn": "alibaba-coding-plan-cn",
    "alibaba-token-plan": "alibaba-token-plan",
    "alibaba-token-plan-cn": "alibaba-token-plan-cn",
    "arcee": "arcee",
    "azure-foundry": "azure",
    "bedrock": "amazon-bedrock",
    "deepinfra": "deepinfra",
    "gmi": "gmicloud",
    "lmstudio": "lmstudio",
    "nebius-token-factory": "nebius",
    "tencent-tokenhub": "tencent-tokenhub",
    "upstage": "upstage",
    "vertex": "google-vertex",
}

# LiteLLM price-catalog vendors per preset (fallback, that vendor's entries only).
_LITELLM_VENDORS = {
    "ai-gateway": ("vercel_ai_gateway",),
    "alibaba": ("dashscope",),
    "anthropic": ("anthropic",),
    "azure-foundry": ("azure_ai",),
    "deepinfra": ("deepinfra",),
    "deepseek": ("deepseek",),
    "fireworks": ("fireworks_ai",),
    "gemini": ("gemini",),
    "gmi": ("gmi",),
    "huggingface": ("huggingface",),
    "kimi-coding": ("moonshot",),
    "kimi-coding-cn": ("moonshot",),
    "meta-ai": ("meta",),
    "minimax": ("minimax",),
    "nebius-token-factory": ("nebius",),
    "novita": ("novita",),
    "nvidia": ("nvidia_nim",),
    "ollama-cloud": ("ollama",),
    "openai": ("openai",),
    # An OpenAI-compatible endpoint serving OpenAI models (a proxy/gateway).
    "openai-compatible": ("openai",),
    "opencode-go": ("opencode_go",),
    "openrouter": ("openrouter",),
    "tencent-tokenhub": ("tencent",),
    "xai": ("xai",),
    "zai": ("zai",),
}

# The gateway speaks OpenAI Chat Completions to Gemini through Google's
# official OpenAI-compatible endpoint (Hermes uses the native v1beta API).
_BASE_URL_OVERRIDES = {
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
}

_SIGN_IN_REASON = (
    "Personal subscription sign-in (OAuth) that Hermes Agent uses for one "
    "person; the platform gateway needs a server-side API key."
)
_CLOUD_REASON = (
    "Needs cloud credentials (AWS access keys or a Google service account) "
    "instead of an API key; not available as a platform provider yet."
)

_VERSION_SEGMENT = re.compile(r"/v\d+[a-z0-9]*(/|$)", re.I)


def _versioned(url: str) -> bool:
    return bool(_VERSION_SEGMENT.search(urlparse(url).path or ""))


def _protocol(row: dict) -> str:
    path = urlparse(row.get("base_url") or "").path.rstrip("/").lower()
    if row.get("api_mode") == "anthropic_messages" or path.endswith("/anthropic"):
        return "anthropic"
    return "openai"


def _classify(row: dict, protocol: str) -> tuple[str, bool, str | None]:
    pid, auth = row["id"], (row.get("auth_type") or "api_key")
    if pid in ("bedrock", "vertex") or auth in ("aws_sdk", "vertex"):
        return "cloud", False, _CLOUD_REASON
    if auth.startswith("oauth") and pid != "nous":
        return "sign_in", False, _SIGN_IN_REASON
    if pid in ("custom", "lmstudio"):
        return "self_hosted", True, None
    return ("anthropic" if protocol == "anthropic" else "openai"), True, None


def _description(row: dict, group: str, protocol: str) -> str:
    text = (row.get("description") or "").strip()
    if text:
        return text
    if row["id"] == "custom":
        return "Any endpoint that speaks the OpenAI API (vLLM, gateways, proxies)."
    if row["id"] == "nous":
        return "Nous Portal inference API (API key)."
    if group == "self_hosted":
        return "Self-hosted OpenAI-compatible server reachable from the platform."
    if group == "cloud":
        return "Cloud model service that authenticates with cloud credentials."
    if group == "sign_in":
        return "Subscription sign-in used by a person in Hermes Agent."
    api = "Anthropic Messages" if protocol == "anthropic" else "OpenAI-compatible"
    return f"{api} API with an API key."


def _slug(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (value or "").lower()).strip("-")
    return slug[:64].strip("-") or "provider"


@lru_cache(maxsize=1)
def _hermes() -> dict:
    try:
        return json.loads(_HERMES_FILE.read_text())
    except (OSError, ValueError):
        return {"providers": []}


def hermes_meta() -> dict:
    data = _hermes()
    visible = [p for p in data.get("providers", []) if not p.get("hidden")]
    return {
        "hermes_commit": data.get("hermes_commit") or "",
        "generated_at": data.get("generated_at") or "",
        "providers": len(visible),
    }


@lru_cache(maxsize=1)
def _presets() -> tuple[dict, ...]:
    out: list[dict] = [dict(MAAS_PRESET)]
    for row in _hermes().get("providers", []):
        if row.get("hidden"):
            continue  # Hermes hides it from its own users too
        hermes_id: str = str(row["id"])
        preset_id: str = LEGACY_IDS.get(hermes_id) or hermes_id
        protocol = _protocol(row)
        group, available, reason = _classify(row, protocol)
        base_url = _BASE_URL_OVERRIDES.get(hermes_id, (row.get("base_url") or "").rstrip("/"))
        editable = group == "self_hosted" or not base_url
        models_dev_id = row.get("models_dev_id") or _MODELS_DEV_EXTRA.get(hermes_id)
        vendors = list(_LITELLM_VENDORS.get(preset_id, ()))
        sources = (["models_dev"] if models_dev_id else []) + (["litellm"] if vendors else [])
        out.append({
            "id": preset_id,
            "label": (row.get("label") or hermes_id).strip() if hermes_id != "custom"
            else "Custom OpenAI-compatible endpoint",
            "description": _description(row, group, protocol),
            "group": group,
            "protocol": protocol if available else None,
            "base_url": base_url,
            "base_url_editable": editable,
            "models_url": (row.get("models_url") or "") if base_url else "",
            "docs_url": row.get("signup_url") or "",
            "suggested_name": _slug(preset_id),
            "available": available,
            "unavailable_reason": reason,
            "hermes": True,
            "hermes_id": hermes_id,
            "price_sources": sources,
            "time_of_day_pricing": False,
            "models_dev_id": models_dev_id,
            "litellm_vendors": vendors,
        })
    order = {g: i for i, g in enumerate(GROUPS)}
    out.sort(key=lambda p: (order[p["group"]], p["label"].lower()))
    return tuple(out)


_PUBLIC_FIELDS = (
    "id", "label", "description", "group", "protocol", "base_url",
    "base_url_editable", "models_url", "docs_url", "suggested_name",
    "available", "unavailable_reason", "hermes", "hermes_id", "price_sources",
    "time_of_day_pricing",
)


def presets() -> list[dict]:
    """The Provider Console's catalog (the contract of spec 049)."""
    return [{k: p[k] for k in _PUBLIC_FIELDS} for p in _presets()]


def preset(preset_id: str | None) -> dict | None:
    if not preset_id:
        return None
    for p in _presets():
        if p["id"] == preset_id:
            return p
    return None


def available_ids() -> list[str]:
    return [p["id"] for p in _presets() if p["available"]]


def models_dev_ids() -> set[str]:
    """models.dev providers the platform keeps a copy of (every preset's)."""
    return {p["models_dev_id"] for p in _presets() if p.get("models_dev_id")}


def protocol(preset_id: str | None) -> str:
    p = preset(preset_id)
    return (p or {}).get("protocol") or "openai"


def _fixed_base(p: dict | None, base_url: str) -> bool:
    return bool(p and p["base_url"] and base_url.rstrip("/") == p["base_url"].rstrip("/"))


def anthropic_root(base_url: str) -> str:
    base = (base_url or "").rstrip("/")
    for suffix in ("/v1/messages", "/v1"):
        if base.endswith(suffix):
            return base[: -len(suffix)]
    return base


def models_list_url(base_url: str, preset_id: str | None) -> str:
    """Where the provider lists its models (Test connection + sync)."""
    p = preset(preset_id)
    base = (base_url or "").rstrip("/")
    if p and p["models_url"] and _fixed_base(p, base):
        return p["models_url"]
    if protocol(preset_id) == "anthropic":
        return f"{anthropic_root(base)}/v1/models?limit=1000"
    if _fixed_base(p, base) or _versioned(base):
        return f"{base}/models"
    return f"{base}/v1/models"


def route_api_base(base_url: str, preset_id: str | None) -> str:
    """``api_base`` of a gateway route for this provider."""
    p = preset(preset_id)
    base = (base_url or "").rstrip("/")
    if protocol(preset_id) == "anthropic":
        return f"{anthropic_root(base)}/v1/messages"
    if _fixed_base(p, base) or _versioned(base):
        return base
    return f"{base}/v1"


def route_model(upstream_id: str, preset_id: str | None) -> str:
    prefix = "anthropic" if protocol(preset_id) == "anthropic" else "openai"
    return f"{prefix}/{upstream_id}"


def auth_headers(api_key: str, preset_id: str | None) -> dict[str, str]:
    if protocol(preset_id) == "anthropic":
        return {"x-api-key": api_key, "anthropic-version": "2023-06-01"}
    return {"Authorization": f"Bearer {api_key}"}
