"""Migración 0053: economía de AI Credits, planes y suscripciones (spec 050).

- D-050-01: BYOK apagado para toda organización (fila explícita ``false``); una
  organización sin fila también queda sin BYOK (el default pasa a ``false`` en el
  código). Solo el proveedor puede reactivarlo por cliente.
- D-050-02: ``ops.credit_rates`` — la equivalencia USD ↔ AI Credits la define el
  proveedor; cada valor rige desde ``effective_from`` (primer día de un mes, UTC).
  Sin filas rige ``TRUST_AI_CREDITS_PER_USD`` (50 = 1,000 créditos por $20).
- D-050-03: ``ops.plans`` — planes del proveedor, en dos modalidades: ``seats``
  (precio por asiento con créditos incluidos por usuario y mes) y ``platform``
  (cuota mensual + precio por cada 1,000 créditos consumidos; el cliente asigna
  los créditos que quiera).
- D-050-04: ``ops.tenant_subscriptions`` — la suscripción vigente de cada cliente.
"""
from alembic import op

revision = "0053_plans_and_credit_economy"
down_revision = "0052_cache_write_time_of_day"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "CREATE TABLE IF NOT EXISTS ops.credit_rates ("
        "  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "
        "  credits_per_usd numeric(12,4) NOT NULL CHECK (credits_per_usd > 0), "
        "  effective_from date NOT NULL UNIQUE, "
        "  created_at timestamptz NOT NULL DEFAULT now(), "
        "  created_by text)"
    )
    op.execute(
        "CREATE TABLE IF NOT EXISTS ops.plans ("
        "  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "
        "  name text NOT NULL UNIQUE CHECK (length(btrim(name)) BETWEEN 1 AND 80), "
        "  description text NOT NULL DEFAULT '', "
        "  modality text NOT NULL CHECK (modality IN ('seats', 'platform')), "
        "  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')), "
        "  seat_price_cents bigint CHECK (seat_price_cents >= 0), "
        "  credits_per_seat bigint CHECK (credits_per_seat > 0), "
        "  min_seats integer NOT NULL DEFAULT 1 CHECK (min_seats >= 0), "
        "  max_seats integer CHECK (max_seats IS NULL OR max_seats >= min_seats), "
        "  platform_fee_cents bigint CHECK (platform_fee_cents >= 0), "
        "  credit_price_cents_per_1000 bigint CHECK (credit_price_cents_per_1000 >= 0), "
        "  created_at timestamptz NOT NULL DEFAULT now(), "
        "  updated_at timestamptz NOT NULL DEFAULT now(), "
        "  CONSTRAINT plans_modality_fields_check CHECK ("
        "    (modality = 'seats' AND seat_price_cents IS NOT NULL "
        "     AND credits_per_seat IS NOT NULL) OR "
        "    (modality = 'platform' AND platform_fee_cents IS NOT NULL "
        "     AND credit_price_cents_per_1000 IS NOT NULL)))"
    )
    op.execute(
        "CREATE TABLE IF NOT EXISTS ops.tenant_subscriptions ("
        "  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE, "
        "  plan_id uuid NOT NULL REFERENCES ops.plans(id), "
        "  seats integer CHECK (seats IS NULL OR seats >= 0), "
        "  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'canceled')), "
        "  started_at timestamptz NOT NULL DEFAULT now(), "
        "  updated_at timestamptz NOT NULL DEFAULT now(), "
        "  updated_by text)"
    )
    for table in ("credit_rates", "plans", "tenant_subscriptions"):
        op.execute(
            f"GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ops.{table} TO trust_app"
        )
        op.execute(f"GRANT ALL ON TABLE ops.{table} TO trust_migrator")
    # Provider audit actions (ops.provider_audit has FK → catalog.audit_actions).
    op.execute(
        "INSERT INTO catalog.audit_actions (action, description) VALUES "
        "  ('economy.rate_scheduled', 'AI Credits equivalence set or scheduled by a provider operator.'), "
        "  ('economy.rate_canceled', 'A scheduled AI Credits equivalence was canceled.'), "
        "  ('plan.created', 'Subscription plan created by a provider operator.'), "
        "  ('plan.updated', 'Subscription plan changed by a provider operator.'), "
        "  ('plan.archived', 'Subscription plan archived by a provider operator.'), "
        "  ('plan.deleted', 'Subscription plan without clients deleted by a provider operator.'), "
        "  ('subscription.set', 'Client subscription set or changed by a provider operator.'), "
        "  ('subscription.canceled', 'Client subscription canceled by a provider operator.') "
        "ON CONFLICT (action) DO NOTHING"
    )
    # D-050-01: no organization brings its own models any more.
    op.execute(
        "INSERT INTO ops.tenant_byok_policy (tenant_id, byok_allowed) "
        "SELECT id, false FROM tenants "
        "ON CONFLICT (tenant_id) DO UPDATE SET byok_allowed = false"
    )


def downgrade() -> None:
    # The BYOK switch-off is data: it stays (each client can be re-enabled
    # from the Provider Console).
    op.execute("DROP TABLE IF EXISTS ops.tenant_subscriptions")
    op.execute("DROP TABLE IF EXISTS ops.plans")
    op.execute("DROP TABLE IF EXISTS ops.credit_rates")
    op.execute(
        "DELETE FROM catalog.audit_actions WHERE action IN ("
        "'economy.rate_scheduled', 'economy.rate_canceled', 'plan.created', "
        "'plan.updated', 'plan.archived', 'plan.deleted', 'subscription.set', "
        "'subscription.canceled')"
    )
