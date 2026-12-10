"""Provider admin routes: tenant provisioning (spec 004, REQ-ONB-030…032)."""
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from ..auth.service import Principal, get_provider_principal
from ..config import get_settings
from ..db import get_engine, get_migrator_engine
from ..errors import not_found, permission_denied
from .deprovision import deprovision
from .healthcheck import healthcheck
from .keycloak_admin import KeycloakAdminClient
from .provider_service import (
    activate_tenant,
    list_tenants,
    set_tenant_status,
)
from .provision import (
    ProvisionRequest,
    find_tenant_by_slug,
    provision,
    tenant_state,
)

router = APIRouter(prefix="/api/admin/tenants")


class ProvisionBody(BaseModel):
    organization_name: str
    admin_email: str
    initial_budget_usd: float
    model_plan: str | list[str] = "standard"
    branding: dict | None = None
    # Spec 038 (D-38-05): template keys (strings, backward compatible) or
    # custom objects {name, profile_template?}. Omitted/[] -> born empty.
    departments: list[str | dict] | None = None
    slug: str | None = None
    admin_display_name: str | None = None


class DeleteBody(BaseModel):
    """Fail-closed (t_4f4b0eb1): el caller debe repetir el slug EXACTO."""
    confirm: str


def _require_provision_permission(principal: Principal) -> None:
    """Data-driven check against catalog.role_permissions (D-ONB-02):
    removing the platform_admin -> tenants.provision row must deny here."""
    if "tenants.provision" not in principal.permissions:
        raise permission_denied("Missing permission: tenants.provision")


def _require_delete_permission(principal: Principal) -> None:
    """Deprovisioning (t_4f4b0eb1): permiso MÁS restrictivo que provision —
    borrar es irreversible. Mismo check data-driven (D-ONB-02): quitar la
    fila platform_admin -> tenants.delete de catalog.role_permissions debe
    negar el endpoint."""
    if "tenants.delete" not in principal.permissions:
        raise permission_denied("Missing permission: tenants.delete")


def _kc() -> KeycloakAdminClient:
    return KeycloakAdminClient(get_settings())


@router.post("")
def provision_tenant(
    body: ProvisionBody,
    principal: Principal = Depends(get_provider_principal),
):
    """Provision a complete tenant (REQ-ONB-001).

    201 on creation; 200 when the slug already exists (idempotent re-run,
    no credentials re-delivered). Provider token + tenants.provision.
    """
    _require_provision_permission(principal)
    result = provision(
        get_engine(),
        get_migrator_engine(),
        _kc(),
        ProvisionRequest(
            organization_name=body.organization_name,
            admin_email=body.admin_email,
            initial_budget_usd=body.initial_budget_usd,
            model_plan=body.model_plan,
            branding=body.branding,
            departments=body.departments,
            slug=body.slug,
            admin_display_name=body.admin_display_name,
        ),
    )
    return JSONResponse(
        status_code=201 if result["created"] else 200, content=result
    )


@router.get("")
def list_all_tenants(
    status: str | None = None,
    principal: Principal = Depends(get_provider_principal),
):
    """Lista de tenants con stats (spec 014 REQ-PC-001, D-PC-04).

    Filas vía migrator (cross-tenant, solo el proveedor); stats por tenant
    leídos como trust_app dentro del scope de cada uno. ``status`` filtra
    (spec 026: cola de pending_activation del Provider Console).
    """
    _require_provision_permission(principal)
    return list_tenants(get_engine(), get_migrator_engine(), status=status)


class ActivateBody(BaseModel):
    initial_budget_usd: float


@router.post("/{slug}/activate")
def activate_pending_tenant(
    slug: str,
    body: ActivateBody,
    principal: Principal = Depends(get_provider_principal),
):
    """Activa un tenant pending_activation + budget inicial (spec 026,
    REQ-SS-003).

    UNA transacción: status -> active, budget org asignado, audit
    `tenant.activated` + `budget.assigned` y notificación a los org_admin.
    409 si ya está active o suspended (suspended usa /reactivate).
    """
    _require_provision_permission(principal)
    return activate_tenant(
        get_engine(), get_migrator_engine(), slug,
        body.initial_budget_usd,
    )


@router.post("/{slug}/suspend")
def suspend_tenant(
    slug: str, principal: Principal = Depends(get_provider_principal)
):
    """Suspende un tenant (spec 014 REQ-PC-002, D-PC-05).

    Transaccional + auditado (tenant.suspended, actor provider); idempotente.
    El core niega cada request del tenant con 403 tenant_suspended.
    """
    _require_provision_permission(principal)
    return set_tenant_status(
        get_engine(), get_migrator_engine(), slug, "suspended"
    )


@router.post("/{slug}/reactivate")
def reactivate_tenant(
    slug: str, principal: Principal = Depends(get_provider_principal)
):
    """Reactiva un tenant suspendido (spec 014 REQ-PC-003, D-PC-05)."""
    _require_provision_permission(principal)
    return set_tenant_status(
        get_engine(), get_migrator_engine(), slug, "active"
    )


@router.delete("/{slug}")
def delete_tenant(
    slug: str,
    body: DeleteBody,
    request: Request,
    principal: Principal = Depends(get_provider_principal),
):
    """Deprovisioning real (t_4f4b0eb1, repro Miller): borra el realm de
    Keycloak, TODAS las filas del tenant (una transacción migrator) y
    deja registro durable ``tenant.deleted`` en ops.provider_audit.

    Solo el provider (super-user) con el permiso ``tenants.delete``
    (data-driven, D-ONB-02). Fail-closed: ``confirm`` debe ser el slug
    EXACTO — cualquier otra cosa es 422 sin tocar nada.
    """
    _require_delete_permission(principal)
    return deprovision(
        get_migrator_engine(),
        _kc(),
        slug,
        body.confirm,
        operator=getattr(request.state, "provider_operator", None),
    )


@router.get("/{slug}")
def get_tenant(slug: str, principal: Principal = Depends(get_provider_principal)):
    """Tenant state (cross-tenant slug lookup via the migrator connection,
    state read as trust_app inside the tenant scope — D-ONB-10)."""
    _require_provision_permission(principal)
    existing = find_tenant_by_slug(get_migrator_engine(), slug)
    if existing is None:
        raise not_found("Tenant not found.")
    return {"tenant": tenant_state(get_engine(), str(existing["id"]))}


@router.get("/{slug}/healthcheck")
def tenant_healthcheck(
    slug: str, principal: Principal = Depends(get_provider_principal)
):
    """Automated post-provisioning verification (REQ-ONB-032)."""
    _require_provision_permission(principal)
    return healthcheck(get_engine(), get_migrator_engine(), _kc(), slug)


@router.get("/{slug}/usage")
def tenant_usage(
    slug: str,
    period: str = "month",
    principal: Principal = Depends(get_provider_principal),
):
    """Spec 048 (D-048-08): the provider's view of a client's consumption —
    per model, requests, tokens in/out, base cost and billed amount (USD
    cents + AI Credits). Slug resolved cross-tenant (migrator); the ledger is
    read as trust_app inside the tenant scope (D-ONB-10)."""
    from ..db import tenant_tx
    from ..governance import usage

    _require_provision_permission(principal)
    existing = find_tenant_by_slug(get_migrator_engine(), slug)
    if existing is None:
        raise not_found("Tenant not found.")
    window = usage.resolve_window(period, None, None)
    with tenant_tx(get_engine(), str(existing["id"])) as conn:
        result = usage.provider_model_usage(conn, window=window)
    return {"slug": slug, **result}
