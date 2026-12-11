"""Trust Agent control plane — FastAPI application factory (arq. §3.1)."""
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import DataError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.status import HTTP_503_SERVICE_UNAVAILABLE

from . import credits, errors
from .audit.router import admin_router as audit_admin_router
from .audit.router import router as audit_router
from .auth.panel import router as auth_panel_router
from .auth.router import me_router, router as auth_router
from .config import get_settings, validate_device_token_secret, validate_policy_jws_key
from .connectors.router import router as connectors_router
from .db import get_engine
from .devices.attestation import router as device_attestation_router  # spec 019 Inc. 3
from .devices.heartbeat import router as device_heartbeat_router
from .devices.router import router as devices_router
from .download.router import admin_router as download_admin_router  # spec 023
from .download.router import public_router as download_public_router  # spec 023
from .economy_router import device_router as economy_device_router  # spec 050
from .economy_router import org_router as economy_org_router  # spec 050
from .economy_router import provider_router as economy_provider_router  # spec 050
from .errors import ApiError, new_request_id, request_id_var
from .governance.bundle import bundle_router, public_router as governance_public_router
from .governance.router import router as governance_router
from .policy_bundles.router import router as policy_bundles_router
from .profile_marketplace.router import router as profile_marketplace_router  # spec 045
from .jobs.router import router as jobs_router
from .models.provider_router import router as model_providers_router  # spec 036
from .models.router import router as models_router
from .models.router import public_router as models_public_router  # spec 005 cost map
from .org.router import router as org_router
from .provider.operator import bootstrap_provider_operator
from .provider.router import router as provider_router
from .tenants.router import router as tenants_router
from .vault.connections import router as vault_connections_router
from .vault.router import folders_router as vault_folders_router
from .vault.router import router as vault_router


async def http_exception_handler(_: Request, exc: StarletteHTTPException) -> JSONResponse:
    """Wrap framework HTTP errors in the standard envelope (arq. §5.2)."""
    reason = {
        401: "invalid_token", 403: "permission_denied", 404: "not_found",
        405: "method_not_allowed", 422: "validation_failed",
        429: "rate_limited",
    }.get(exc.status_code, "error")
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": {"code": "error", "reason": reason,
                           "message": str(exc.detail),
                           "request_id": request_id_var.get()}},
    )


def create_app() -> FastAPI:
    # Fail-closed boot (constitution IV): get_settings() refuses to start
    # without TRUST_DATABASE_URL (REQ-CP-002) and the device-token signing
    # key must be a real secret — never empty or a "change-me" placeholder
    # (QA t_993c71d5). Same for the governance bundle signing key (spec 019,
    # D-GOH-02): a bundle signed with a missing/default key would be
    # forgeable and the plugin's L2 enforcement with it.
    settings = get_settings()
    validate_device_token_secret(settings)
    validate_policy_jws_key(settings)

    app = FastAPI(
        title="Trust Agent Control Plane",
        version="0.1.0",
        docs_url="/docs",
        openapi_url="/openapi.json",
    )

    @app.middleware("http")
    async def request_id_middleware(request: Request, call_next):
        request_id = new_request_id()
        request_id_var.set(request_id)
        response = await call_next(request)
        response.headers["X-Request-Id"] = request_id
        return response

    # Spec 047 (D-047-03): money leaves the API toward an organization ONLY as
    # AI Credits. Runs on every response; converts only tenant JSON.
    @app.middleware("http")
    async def ai_credits_middleware(request: Request, call_next):
        response = await call_next(request)
        return await credits.apply_tenant_view(request, response)

    app.add_exception_handler(ApiError, errors.api_error_handler)
    app.add_exception_handler(
        RequestValidationError, errors.validation_error_handler
    )
    app.add_exception_handler(
        StarletteHTTPException, http_exception_handler
    )
    # Safety net (t_378503a1): PostgreSQL 22P02 invalid-uuid DataError that
    # escapes route-level require_uuid validation -> 422, never 500.
    app.add_exception_handler(DataError, errors.data_error_handler)
    app.add_exception_handler(Exception, errors.unhandled_error_handler)

    @app.get("/healthz")
    def healthz():
        """Liveness + database check as trust_app (REQ-SEC-009)."""
        try:
            with get_engine().connect() as conn:
                conn.execute(text("SELECT 1"))
        except Exception:
            raise errors.service_unavailable("Database is not reachable.")
        return {"status": "ok", "database": "up"}

    app.include_router(auth_router)
    app.include_router(auth_panel_router)  # spec 015 v1.3.0 (ADR-019 panel)
    app.include_router(me_router)
    app.include_router(jobs_router)
    app.include_router(audit_router)
    app.include_router(audit_admin_router)
    app.include_router(models_router)
    app.include_router(models_public_router)
    app.include_router(model_providers_router)
    app.include_router(connectors_router)
    app.include_router(devices_router)
    app.include_router(device_heartbeat_router)  # spec 027 (heartbeat/presencia)
    app.include_router(device_attestation_router)  # spec 019 Inc. 3 (attestation)
    app.include_router(vault_router)
    app.include_router(vault_folders_router)  # carpetas del vault (Infisical-style)
    app.include_router(vault_connections_router)  # spec 024 (custom connections)
    app.include_router(tenants_router)
    app.include_router(provider_router)  # spec 025 (super-user del proveedor)
    app.include_router(governance_router)
    app.include_router(policy_bundles_router)
    app.include_router(profile_marketplace_router)  # spec 045: Agentes = marketplace de perfiles
    app.include_router(bundle_router)
    app.include_router(governance_public_router)
    app.include_router(org_router)
    app.include_router(download_public_router)  # spec 023: /download/{slug}
    app.include_router(download_admin_router)  # spec 023: /api/download-link
    # Spec 050: AI Credits economy — plans, subscriptions, billing, usage %.
    app.include_router(economy_provider_router)
    app.include_router(economy_org_router)
    app.include_router(economy_device_router)

    # Spec 025 (mandato Miller): seed idempotente del super-user del
    # proveedor al arranque. Fail-soft si la tabla aún no existe (imagen sin
    # migrar): se registra el error y el login provider fail-closea (503).
    bootstrap_provider_operator()
    return app


app = create_app()
