"""Provider model-provider routes (spec 036 + 043 + 048).

``/api/admin/model-providers`` — the platform provider registers its model
sources (OpenAI-compatible endpoint + key in a vault envelope). Spec 048:
every registered provider feeds the CENTRAL catalog (every organization sees
its models and approves the ones it wants); the models sync automatically
and on demand ("Sync now"). Operator auth (spec 025) + data-driven
permission ``providers.manage`` (D-ONB-02). The API key NEVER appears in any
response, log or audit payload.

Spec 043: BYOK gating per tenant (switch on/off; when off, the option is
HIDDEN from the client's Admin Console — total hiding, not grayed).
"""
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy.engine import Engine

from ..auth.service import Principal, get_provider_principal
from ..db import get_engine, get_migrator_engine
from ..errors import permission_denied, require_uuid
from . import providers

router = APIRouter(prefix="/api/admin/model-providers")


def _require_manage(principal: Principal) -> None:
    if "providers.manage" not in principal.permissions:
        raise permission_denied("Missing permission: providers.manage")


def _operator(request: Request) -> dict:
    """Operator identity for ops.provider_audit (spec 025 D-PS-07, patrón
    t_4f4b0eb1): get_provider_principal lo deja en request.state — nada de
    parsear display_name; el break-glass token no carga identidad."""
    op = getattr(request.state, "provider_operator", None) or {}
    return {
        "operator_id": op.get("id"),
        "username": op.get("username"),
    }


class CreateBody(BaseModel):
    name: str
    base_url: str | None = None  # spec 049: the preset's URL when omitted
    api_key: str
    display_name: str | None = None
    preset: str | None = None
    input_price_cents_per_m: float | None = None
    output_price_cents_per_m: float | None = None


class UpdateBody(BaseModel):
    display_name: str | None = None
    base_url: str | None = None
    api_key: str | None = None
    input_price_cents_per_m: float | None = None
    output_price_cents_per_m: float | None = None


class TestBody(BaseModel):
    base_url: str | None = None
    api_key: str
    preset: str | None = None  # spec 049: the probe speaks its protocol


class StatusBody(BaseModel):
    status: str  # active | disabled


class ByokPolicyBody(BaseModel):
    byok_allowed: bool


# --- Static routes (MUST come before /{provider_id} to avoid capture) -------

@router.get("")
def list_model_providers(
    principal: Principal = Depends(get_provider_principal),
    engine: Engine = Depends(get_engine),
    migrator_engine: Engine = Depends(get_migrator_engine),
):
    _require_manage(principal)
    # Cross-tenant read (BYPASSRLS migrator): how many organizations approved
    # each provider's models lives in model_access under per-tenant RLS.
    return providers.list_providers(engine, migrator_engine)


@router.post("", status_code=201)
def create_model_provider(
    body: CreateBody,
    request: Request,
    principal: Principal = Depends(get_provider_principal),
    engine: Engine = Depends(get_engine),
):
    """Register + immediate sync: its models reach every organization."""
    _require_manage(principal)
    return providers.create_provider(
        engine,
        name=body.name,
        base_url=body.base_url,
        api_key=body.api_key,
        display_name=body.display_name,
        preset=body.preset,
        input_price_cents_per_m=body.input_price_cents_per_m,
        output_price_cents_per_m=body.output_price_cents_per_m,
        operator=_operator(request),
    )


@router.post("/test")
def test_unsaved_connection(
    body: TestBody,
    principal: Principal = Depends(get_provider_principal),
):
    """REAL model list request for an endpoint + key that are NOT saved
    yet (the console tests before saving), in the preset's protocol (spec
    049: OpenAI bearer or Anthropic x-api-key). Never echoes the key."""
    _require_manage(principal)
    return providers.test_new_connection(body.base_url, body.api_key, body.preset)


@router.post("/prices/refresh")
def refresh_published_prices(
    request: Request,
    principal: Principal = Depends(get_provider_principal),
    engine: Engine = Depends(get_engine),
):
    """D-048-11 "Refresh prices": fetch now the prices the vendors publish
    (Huawei MaaS billing page, models.dev, LiteLLM price catalog). A change re-prices
    the catalog and the gateway. Declared before /{provider_id}/refresh."""
    _require_manage(principal)
    return providers.refresh_prices(
        engine, force=True, trigger="operator", operator=_operator(request),
    )


# --- BYOK gating per tenant (spec 043, D-043-02) ---------------------------
# MUST be declared before /{provider_id} routes or FastAPI captures them.

@router.get("/byok-policy")
def get_byok_policy(
    principal: Principal = Depends(get_provider_principal),
    migrator_engine: Engine = Depends(get_migrator_engine),
):
    """List all tenants with their BYOK allowed flag (cross-tenant)."""
    _require_manage(principal)
    return {"tenants": providers.list_byok_policy(migrator_engine)}


@router.put("/byok-policy/{tenant_id}")
def put_byok_policy(
    tenant_id: str,
    body: ByokPolicyBody,
    request: Request,
    principal: Principal = Depends(get_provider_principal),
    engine: Engine = Depends(get_engine),
    migrator_engine: Engine = Depends(get_migrator_engine),
):
    """Set BYOK allowed/disallowed for a tenant + audit."""
    _require_manage(principal)
    return providers.set_byok_policy(
        engine, migrator_engine, tenant_id, body.byok_allowed,
        operator=_operator(request),
    )


# --- Parameterized routes (/{provider_id}) ----------------------------------

@router.get("/{provider_id}")
def get_model_provider(
    provider_id: str,
    principal: Principal = Depends(get_provider_principal),
    engine: Engine = Depends(get_engine),
    migrator_engine: Engine = Depends(get_migrator_engine),
):
    _require_manage(principal)
    provider_id = require_uuid(provider_id, "provider_id")
    return providers.get_provider(engine, migrator_engine, provider_id)


@router.patch("/{provider_id}")
def update_model_provider(
    provider_id: str,
    body: UpdateBody,
    request: Request,
    principal: Principal = Depends(get_provider_principal),
    engine: Engine = Depends(get_engine),
):
    """Edit display name, URL, key (rotation) or default prices. Only the
    fields present in the body change; a price set to null clears it."""
    _require_manage(principal)
    provider_id = require_uuid(provider_id, "provider_id")
    changes = {
        field: getattr(body, field) for field in body.model_fields_set
    }
    return providers.update_provider(
        engine, provider_id, changes, operator=_operator(request),
    )


@router.delete("/{provider_id}")
def delete_model_provider(
    provider_id: str,
    request: Request,
    confirm: str | None = None,
    principal: Principal = Depends(get_provider_principal),
    engine: Engine = Depends(get_engine),
    migrator_engine: Engine = Depends(get_migrator_engine),
):
    """Delete (``?confirm=<provider name>``): routes removed, models retired
    for every organization, catalog rows and approvals kept."""
    _require_manage(principal)
    provider_id = require_uuid(provider_id, "provider_id")
    return providers.delete_provider(
        engine, migrator_engine, provider_id, confirm=confirm,
        operator=_operator(request),
    )


@router.post("/{provider_id}/sync")
def sync_model_provider(
    provider_id: str,
    request: Request,
    principal: Principal = Depends(get_provider_principal),
    engine: Engine = Depends(get_engine),
):
    """"Sync now": real fetch of the provider's model list + routes. The
    result says what changed, or why it failed (never a 5xx for upstream
    errors)."""
    _require_manage(principal)
    provider_id = require_uuid(provider_id, "provider_id")
    return providers.sync_provider(
        engine, provider_id, trigger="operator", operator=_operator(request),
    )


# Spec 036 name of "Sync now", kept for existing scripts.
router.add_api_route(
    "/{provider_id}/refresh", sync_model_provider, methods=["POST"],
)


@router.post("/{provider_id}/status")
def set_status(
    provider_id: str,
    body: StatusBody,
    request: Request,
    principal: Principal = Depends(get_provider_principal),
    engine: Engine = Depends(get_engine),
):
    _require_manage(principal)
    provider_id = require_uuid(provider_id, "provider_id")
    return providers.set_provider_status(
        engine, provider_id, body.status, operator=_operator(request),
    )


@router.post("/{provider_id}/test-connection")
def test_connection(
    provider_id: str,
    principal: Principal = Depends(get_provider_principal),
    engine: Engine = Depends(get_engine),
):
    """REAL GET {base_url}/models with the stored key and a timer — models,
    latency or a clear error (never 5xx for upstream failures)."""
    _require_manage(principal)
    provider_id = require_uuid(provider_id, "provider_id")
    return providers.test_provider_connection(engine, provider_id)


# --- Spec 036 per-organization enablement: replaced by spec 048 -------------

@router.post("/{provider_id}/tenants")
def enable_for_tenant_gone(
    provider_id: str,
    principal: Principal = Depends(get_provider_principal),
):
    _require_manage(principal)
    providers.legacy_enablement_gone()


@router.delete("/{provider_id}/tenants/{tenant_id}")
def disable_for_tenant_gone(
    provider_id: str,
    tenant_id: str,
    principal: Principal = Depends(get_provider_principal),
):
    _require_manage(principal)
    providers.legacy_enablement_gone()
