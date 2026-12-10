"""Migración 0051: los Model Providers alimentan el catálogo central (spec 048).

- D-048-01: los modelos de un proveedor registrado en la Provider Console son
  filas CENTRALES (``tenant_id`` NULL) con ``provider_id`` = el proveedor: las
  ve toda organización y cada admin aprueba las que quiere. El CHECK de alcance
  deja de exigir ``provider_id IS NULL`` en las filas centrales.
- D-048-04: ``upstream_model_id`` guarda el id que la ruta del gateway pide al
  proveedor (el nombre del catálogo puede llevar el prefijo del proveedor si
  dos proveedores publican el mismo id, D-048-02).
- D-048-05: estado de la última sincronización automática por proveedor.
- D-048-07: preset del alta y acciones de auditoría para editar y borrar.
- D-048-11: precios nativos — la última copia buena de los precios que cada
  fabricante PUBLICA (página de facturación de Huawei MaaS, catálogo de precios
  de LiteLLM para OpenAI/DeepSeek/…) vive en ``catalog.price_sources``; cada
  fila del catálogo guarda de dónde salió su precio (``price_source``).
- Spec 048 cambia qué significa un proveedor (global en vez de por cliente):
  todo proveedor registrado ANTES de esta migración queda suspendido hasta que
  un operador lo revise y lo reactive — nada se expone a todas las
  organizaciones sin una decisión explícita.

Revision ID: 0051_platform_model_providers
Revises: 0050_budget_forced_below_alloc
Create Date: 20261210

Creada vía db/scripts/migration_guard.py (lock de serialización — ADR 0001);
renombrada a 0051 para seguir la secuencia real (el guardián tomó el 1900 de
20261110_1900_policy_revision.py).
"""
from alembic import op

revision = "0051_platform_model_providers"
down_revision = "0050_budget_forced_below_alloc"
branch_labels = None
depends_on = None

_SCOPE_048 = (
    "(source = 'central' AND tenant_id IS NULL AND connection_id IS NULL) OR "
    "(source = 'byok' AND tenant_id IS NOT NULL AND connection_id IS NOT NULL) OR "
    "(source = 'provider' AND tenant_id IS NOT NULL AND provider_id IS NOT NULL "
    " AND connection_id IS NULL)"
)
_SCOPE_036 = (
    "(source = 'central' AND tenant_id IS NULL AND connection_id IS NULL "
    " AND provider_id IS NULL) OR "
    "(source = 'byok' AND tenant_id IS NOT NULL AND connection_id IS NOT NULL) OR "
    "(source = 'provider' AND tenant_id IS NOT NULL AND provider_id IS NOT NULL "
    " AND connection_id IS NULL)"
)


def upgrade() -> None:
    op.execute(
        "ALTER TABLE catalog.model_catalog "
        "DROP CONSTRAINT IF EXISTS model_catalog_source_scope_check"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog ADD CONSTRAINT "
        f"model_catalog_source_scope_check CHECK ({_SCOPE_048})"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog "
        "ADD COLUMN IF NOT EXISTS upstream_model_id text"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS model_catalog_provider_id_idx "
        "ON catalog.model_catalog (provider_id) WHERE provider_id IS NOT NULL"
    )
    op.execute(
        "ALTER TABLE ops.model_providers "
        "ADD COLUMN IF NOT EXISTS preset text, "
        "ADD COLUMN IF NOT EXISTS last_synced_at timestamptz, "
        "ADD COLUMN IF NOT EXISTS last_sync_status text, "
        "ADD COLUMN IF NOT EXISTS last_sync_error text, "
        "ADD COLUMN IF NOT EXISTS upstream_models integer"
    )
    op.execute(
        "ALTER TABLE ops.model_providers ADD CONSTRAINT "
        "model_providers_last_sync_status_check "
        "CHECK (last_sync_status IN ('ok', 'error'))"
    )
    # D-048-07: the Provider Console deletes providers (the app role runs the
    # provider plane; their catalog rows survive via ON DELETE SET NULL).
    op.execute("GRANT DELETE ON TABLE ops.model_providers TO trust_app")
    op.execute(
        "INSERT INTO catalog.audit_actions (action, description) VALUES "
        "  ('provider.updated', "
        "   'Model provider edited by a provider operator (display name, URL, "
        "default prices or key rotation; never the key).'), "
        "  ('provider.deleted', "
        "   'Model provider deleted by a provider operator (its models retired "
        "and their gateway routes removed).'), "
        "  ('prices.refreshed', "
        "   'Published model prices fetched from the vendors (Huawei MaaS billing "
        "page, LiteLLM price catalog); a change re-prices the catalog.') "
        "ON CONFLICT (action) DO NOTHING"
    )
    # D-048-11: native price sources (last good copy per source) + where each
    # catalog price came from.
    op.execute(
        "CREATE TABLE IF NOT EXISTS catalog.price_sources ("
        "  source text PRIMARY KEY CHECK (source IN ('huawei', 'litellm')), "
        "  url text NOT NULL, "
        "  payload jsonb, "
        "  sha256 text, "
        "  entries integer, "
        "  source_updated_on text, "
        "  fetched_at timestamptz, "
        "  changed_at timestamptz, "
        "  checked_at timestamptz, "
        "  last_error text)"
    )
    op.execute(
        "GRANT SELECT, INSERT, UPDATE ON TABLE catalog.price_sources TO trust_app"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog "
        "ADD COLUMN IF NOT EXISTS price_source text"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog ADD CONSTRAINT "
        "model_catalog_price_source_check "
        "CHECK (price_source IN ('huawei', 'litellm', 'default', 'catalog'))"
    )
    # Pre-048 providers were per-organization: suspend them until an operator
    # reviews them, so nothing reaches every organization implicitly.
    op.execute(
        "UPDATE ops.model_providers SET status = 'disabled', updated_at = now() "
        "WHERE status = 'active'"
    )


def downgrade() -> None:
    op.execute(
        "ALTER TABLE catalog.model_catalog "
        "DROP CONSTRAINT IF EXISTS model_catalog_price_source_check"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog DROP COLUMN IF EXISTS price_source"
    )
    op.execute("DROP TABLE IF EXISTS catalog.price_sources")
    op.execute(
        "DELETE FROM catalog.audit_actions WHERE action IN "
        "('provider.updated', 'provider.deleted', 'prices.refreshed')"
    )
    op.execute("REVOKE DELETE ON TABLE ops.model_providers FROM trust_app")
    op.execute(
        "ALTER TABLE ops.model_providers "
        "DROP CONSTRAINT IF EXISTS model_providers_last_sync_status_check"
    )
    op.execute(
        "ALTER TABLE ops.model_providers "
        "DROP COLUMN IF EXISTS upstream_models, "
        "DROP COLUMN IF EXISTS last_sync_error, "
        "DROP COLUMN IF EXISTS last_sync_status, "
        "DROP COLUMN IF EXISTS last_synced_at, "
        "DROP COLUMN IF EXISTS preset"
    )
    op.execute("DROP INDEX IF EXISTS catalog.model_catalog_provider_id_idx")
    # Central rows linked to a provider cannot satisfy the 036 CHECK: unlink
    # them first (the rows and their approvals are kept).
    op.execute(
        "UPDATE catalog.model_catalog SET provider_id = NULL "
        "WHERE source = 'central' AND provider_id IS NOT NULL"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog "
        "DROP COLUMN IF EXISTS upstream_model_id"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog "
        "DROP CONSTRAINT IF EXISTS model_catalog_source_scope_check"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog ADD CONSTRAINT "
        f"model_catalog_source_scope_check CHECK ({_SCOPE_036})"
    )
