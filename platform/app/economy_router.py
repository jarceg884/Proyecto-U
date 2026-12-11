"""HTTP surface of the AI Credits economy (spec 050).

Provider plane (Provider Console, USD cents; ``tenants.provision``):
  GET/PUT/DELETE /api/admin/economy/rate      equivalence USD ↔ AI Credits
  GET/POST       /api/admin/plans             subscription plans
  PATCH/DELETE   /api/admin/plans/{id}        edit / archive / delete (no clients)
  POST           /api/admin/plans/preview     economics of an unsaved plan
  GET/PUT/DELETE /api/admin/tenants/{slug}/subscription
  GET            /api/admin/billing?month=    revenue, cost and margin per client

Organization plane (AI Credits only; the credits middleware converts):
  GET /api/me/usage            the signed-in user's windows, as percentages
  GET /api/me/device-usage     the same for the desktop (bundle auth)
  GET /api/usage/overview      admins: organization + every user, percentages
  GET /api/subscription        the organization's plan (no prices)
"""
from __future__ import annotations

from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy.engine import Connection

from . import economy
from .auth.service import (
    Principal,
    get_principal,
    get_provider_principal,
    get_tx,
    require_mfa,
)
from .db import get_engine, get_migrator_engine, tenant_tx
from .errors import not_found, permission_denied

provider_router = APIRouter(prefix="/api/admin")
org_router = APIRouter(prefix="/api", dependencies=[Depends(require_mfa)])
device_router = APIRouter(prefix="/api/me")


def _require_economy(principal: Principal) -> None:
    if "tenants.provision" not in principal.permissions:
        raise permission_denied("Missing permission: tenants.provision")


def _operator(request: Request) -> dict:
    op = getattr(request.state, "provider_operator", None) or {}
    return {"operator_id": op.get("id"), "username": op.get("username")}


def _tenant(slug: str) -> dict:
    from .tenants.provision import find_tenant_by_slug

    tenant = find_tenant_by_slug(get_migrator_engine(), slug)
    if tenant is None:
        raise not_found("Tenant not found.")
    return tenant


# ------------------------------------------------------------------ provider


class RateBody(BaseModel):
    credits_per_usd: float | None = None
    usd: float | None = None
    credits: float | None = None
    effective: str = "next_period"


@provider_router.get("/economy/rate")
def get_rate(principal: Principal = Depends(get_provider_principal)):
    _require_economy(principal)
    return economy.rates_status(get_engine())


@provider_router.put("/economy/rate")
def put_rate(body: RateBody, request: Request,
             principal: Principal = Depends(get_provider_principal)):
    _require_economy(principal)
    return economy.set_rate(
        get_engine(), credits_per_usd=body.credits_per_usd, usd=body.usd,
        credits=body.credits, effective=body.effective, operator=_operator(request))


@provider_router.delete("/economy/rate/scheduled")
def delete_scheduled_rate(request: Request,
                          principal: Principal = Depends(get_provider_principal)):
    _require_economy(principal)
    return economy.cancel_scheduled_rate(get_engine(), operator=_operator(request))


class PlanBody(BaseModel):
    name: str | None = None
    description: str | None = None
    modality: str | None = None
    status: str | None = None
    seat_price_cents: int | None = None
    credits_per_seat: int | None = None
    min_seats: int | None = None
    max_seats: int | None = None
    platform_fee_cents: int | None = None
    credit_price_cents_per_1000: int | None = None


@provider_router.get("/plans")
def get_plans(principal: Principal = Depends(get_provider_principal)):
    _require_economy(principal)
    return economy.list_plans(get_engine())


@provider_router.post("/plans", status_code=201)
def post_plan(body: PlanBody, request: Request,
              principal: Principal = Depends(get_provider_principal)):
    _require_economy(principal)
    return economy.create_plan(get_engine(), body.model_dump(),
                               operator=_operator(request))


class PreviewBody(PlanBody):
    seats: int | None = None
    expected_credits: int | None = None


@provider_router.post("/plans/preview")
def preview_plan(body: PreviewBody,
                 principal: Principal = Depends(get_provider_principal)):
    """Economics of a plan being edited (same formula as saved plans)."""
    _require_economy(principal)
    data = body.model_dump()
    fields = economy._plan_fields({**data, "name": data.get("name") or "preview"})
    return economy.economics(fields, economy.rate_for(), seats=body.seats,
                             expected_credits=body.expected_credits)


@provider_router.patch("/plans/{plan_id}")
def patch_plan(plan_id: str, body: PlanBody, request: Request,
               principal: Principal = Depends(get_provider_principal)):
    _require_economy(principal)
    return economy.update_plan(
        get_engine(), plan_id, body.model_dump(exclude_unset=True),
        operator=_operator(request))


@provider_router.delete("/plans/{plan_id}", status_code=204)
def delete_plan(plan_id: str, request: Request,
                principal: Principal = Depends(get_provider_principal)):
    _require_economy(principal)
    economy.delete_plan(get_engine(), plan_id, operator=_operator(request))


class SubscriptionBody(BaseModel):
    plan_id: str
    seats: int | None = None


@provider_router.get("/tenants/{slug}/subscription")
def get_subscription(slug: str, month: str | None = None,
                     principal: Principal = Depends(get_provider_principal)):
    _require_economy(principal)
    tenant = _tenant(slug)
    tid = str(tenant["id"])
    with get_migrator_engine().connect() as conn:
        return {
            "slug": slug,
            # Users that take a seat today (pending + active): the seats
            # proposal and the floor when choosing a seats plan.
            "users": economy.users_count(conn, tid),
            "subscription": economy.subscription_view(conn, tid, for_provider=True),
            "billing": economy.billing_preview(conn, tid, month),
        }


@provider_router.put("/tenants/{slug}/subscription")
def put_subscription(slug: str, body: SubscriptionBody, request: Request,
                     principal: Principal = Depends(get_provider_principal)):
    _require_economy(principal)
    tenant = _tenant(slug)
    subscription = economy.set_subscription(
        get_engine(), get_migrator_engine(), str(tenant["id"]),
        plan_id=body.plan_id, seats=body.seats, operator=_operator(request))
    with get_migrator_engine().connect() as conn:
        billing = economy.billing_preview(conn, str(tenant["id"]))
        users = economy.users_count(conn, str(tenant["id"]))
    return {"slug": slug, "users": users, "subscription": subscription, "billing": billing}


@provider_router.delete("/tenants/{slug}/subscription", status_code=204)
def delete_subscription(slug: str, request: Request,
                        principal: Principal = Depends(get_provider_principal)):
    _require_economy(principal)
    economy.cancel_subscription(get_engine(), str(_tenant(slug)["id"]),
                                operator=_operator(request))


@provider_router.get("/billing")
def get_billing(month: str | None = None,
                principal: Principal = Depends(get_provider_principal)):
    _require_economy(principal)
    return economy.billing_summary(get_migrator_engine(), month)


# ---------------------------------------------------------------- org plane


@org_router.get("/me/usage")
def my_usage(principal: Principal = Depends(get_principal),
             conn: Connection = Depends(get_tx)):
    return economy.usage_for_user(conn, principal.tenant_id, principal.user_id,
                                  principal.department_id)


@org_router.get("/usage/overview")
def usage_overview(principal: Principal = Depends(get_principal),
                   conn: Connection = Depends(get_tx)):
    from .auth.rbac import dept_scope

    if "org_admin" in principal.role_keys:
        scope = None
    elif "dept_admin" in principal.role_keys:
        scope = dept_scope(principal) or []
    else:
        raise permission_denied("Only admins view the organization's usage.")
    return economy.usage_overview(conn, principal.tenant_id, department_ids=scope)


@org_router.get("/subscription")
def my_subscription(principal: Principal = Depends(get_principal),
                    conn: Connection = Depends(get_tx)) -> dict[str, Any]:
    return {"subscription": economy.subscription_view(conn, principal.tenant_id,
                                                      for_provider=False)}


@device_router.get("/device-usage")
def device_usage(request: Request):
    """The desktop's ``/usage`` (spec 050): same windows, bundle auth
    (Bearer + X-Device-Token, device must be active)."""
    from .devices.gate import check_device_access
    from .governance.bundle import require_bundle_auth

    from .credits import tenant_view

    auth = require_bundle_auth(request)
    with tenant_tx(get_engine(), auth.principal.tenant_id) as conn:
        check_device_access(conn, auth.device_id, auth.principal)
        result = economy.usage_for_user(conn, auth.principal.tenant_id,
                                        auth.principal.user_id,
                                        auth.principal.department_id)
    # Bundle auth does not go through get_principal, so the credits
    # middleware does not see an organization principal here: convert
    # explicitly — an organization never receives USD (D-047).
    return tenant_view(result)


__all__ = ["provider_router", "org_router", "device_router", "Decimal"]
