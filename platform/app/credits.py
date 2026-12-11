"""AI Credits (spec 047) — the only money unit organizations see.

USD cents stay the accounting and enforcement unit everywhere (spend ledger,
budgets, counters, LiteLLM key limits). Credits are a deterministic view of
the BILLED amount (after the tenant margin; BYOK has none):

    credits = billed USD × TRUST_AI_CREDITS_PER_USD      (default 50:
                                                          1,000 = $20.00)

The boundary is the server (D-047-03): every JSON response to a TENANT
principal goes through :func:`tenant_view` (middleware in ``main.py``) —
``*_cents`` keys become ``*_credits``, ``*_usd`` keys become ``*_credits`` (or
disappear when the cents twin exists), and the provider's base cost, margin
and token consumption counters (spec 048, D-048-08) are removed. Provider
routes are never converted: the provider sees USD, tokens and the
equivalences.
"""
from __future__ import annotations

import json
import re
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from starlette.requests import Request
from starlette.responses import Response

from .config import get_settings

UNIT = "AI Credits"

# Credit amounts keep 4 decimals in the API (a single request can cost a
# fraction of a credit); the consoles display 2 (D-047-11).
_CREDIT_QUANTUM = Decimal("0.0001")
# Keys that only the provider may see: its base cost and its margin.
_PROVIDER_ONLY = re.compile(r"^cost_base(_|$)|(^|_)margin(_bps)?$")
# Spec 048 (D-048-08): token consumption counters are provider-only too — an
# organization reads requests and AI Credits. A model's CAPACITY
# (context_tokens, max_output_tokens, max_tokens) is not consumption and stays.
_CONSUMPTION_TOKENS = frozenset({
    "tokens_in", "tokens_out", "total_tokens", "prompt_tokens",
    "completion_tokens", "input_tokens", "output_tokens", "cached_tokens",
    "reasoning_tokens",
})
_CENTS = "_cents"


def rate() -> Decimal:
    """Credits per USD of billed spend (> 0). Spec 050 (D-050-02): the
    equivalence the provider set for the period in course
    (``ops.credit_rates``); without one, ``TRUST_AI_CREDITS_PER_USD``."""
    from . import economy

    in_force = economy.rate_in_force()
    return in_force if in_force is not None else Decimal(str(get_settings().ai_credits_per_usd))


def _as_decimal(value: Any) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None


def _credits(amount: Decimal) -> float:
    quantized = amount.quantize(_CREDIT_QUANTUM, rounding=ROUND_HALF_UP)
    # JSON number; 25000.0 compares equal to 25000 for every client.
    return float(quantized)


def credits_from_cents(cents: Any) -> float | None:
    """USD cents (int/Decimal/float) → credits, or None for None."""
    value = _as_decimal(cents)
    if value is None:
        return None
    return _credits(value * rate() / Decimal(100))


def credits_from_usd(usd: Any) -> float | None:
    value = _as_decimal(usd)
    if value is None:
        return None
    return _credits(value * rate())


def cents_from_credits(credits: Any) -> int:
    """Credits → integer USD cents (ROUND_HALF_UP), for tenant inputs."""
    value = _as_decimal(credits)
    if value is None:
        raise ValueError("credits must be a number")
    cents = (value * Decimal(100) / rate()).quantize(Decimal(1), rounding=ROUND_HALF_UP)
    return int(cents)


def price_cents_from_credits(credits_per_m: Any) -> float:
    """Credits per million tokens → USD cents per million, keeping fractions
    (catalog prices are milli-cent precise: 6.75 credits/M = 13.5 ¢/M at 50)."""
    value = _as_decimal(credits_per_m)
    if value is None:
        raise ValueError("credits must be a number")
    return float((value * Decimal(100) / rate()).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP))


def equivalences() -> dict[str, Any]:
    """The rate as the provider reads it (provider routes only)."""
    per_usd = rate()
    return {
        "unit": UNIT,
        "credits_per_usd": float(per_usd),
        "usd_per_credit": float((Decimal(1) / per_usd).quantize(Decimal("0.000001"))),
        "usd_per_1000_credits": float((Decimal(1000) / per_usd).quantize(Decimal("0.01"))),
    }


def _convert_amount(value: Any, convert) -> Any:
    if isinstance(value, dict):
        return {k: _convert_amount(v, convert) for k, v in value.items()}
    if isinstance(value, list):
        return [_convert_amount(v, convert) for v in value]
    converted = convert(value)
    return converted if converted is not None or value is None else value


def tenant_view(value: Any) -> Any:
    """Recursively re-express money for a tenant principal (D-047-03)."""
    if isinstance(value, list):
        return [tenant_view(item) for item in value]
    if not isinstance(value, dict):
        return value
    out: dict[str, Any] = {}
    for key, item in value.items():
        if not isinstance(key, str):
            out[key] = tenant_view(item)
            continue
        if _PROVIDER_ONLY.search(key) or key in _CONSUMPTION_TOKENS:
            continue
        if _CENTS in key:
            out[key.replace(_CENTS, "_credits")] = _convert_amount(item, credits_from_cents)
            continue
        if key.endswith("_usd"):
            stem = key[: -len("_usd")]
            if f"{stem}_cents" in value:
                continue  # the cents twin already carries the amount
            out[f"{stem}_credits"] = _convert_amount(item, credits_from_usd)
            continue
        out[key] = tenant_view(item)
    return out


def is_tenant_request(request: Request) -> bool:
    """True when the request was authenticated as an organization principal
    (admin session, user token or device token) — never for the provider."""
    if getattr(request.state, "provider_operator", None) is not None:
        return False
    principal = getattr(request.state, "principal", None)
    return bool(principal is not None and getattr(principal, "tenant_id", None))


async def apply_tenant_view(request: Request, response: Response) -> Response:
    """Middleware step: convert a tenant's JSON response to credits."""
    if not is_tenant_request(request):
        return response
    content_type = response.headers.get("content-type", "")
    if not content_type.startswith("application/json"):
        return response
    body = b"".join([chunk async for chunk in response.body_iterator])  # type: ignore[attr-defined]
    try:
        data = json.loads(body) if body else None
    except ValueError:
        converted_body = body
    else:
        converted_body = json.dumps(
            tenant_view(data), ensure_ascii=False, separators=(",", ":")
        ).encode("utf-8")
    new = Response(content=converted_body, status_code=response.status_code)
    new.raw_headers = [
        (name, val) for name, val in response.raw_headers
        if name.lower() != b"content-length"
    ] + [(b"content-length", str(len(converted_body)).encode("latin-1"))]
    if response.background is not None:
        new.background = response.background
    return new
