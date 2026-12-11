"""Migración 0052: proveedores de Hermes Agent, precios de caché y horarios (spec 049).

- D-049-03: nueva fuente de precios publicados ``models_dev`` (el catálogo con el que
  Hermes Agent tarifica) junto a ``huawei`` y ``litellm``.
- D-049-04: precio de escritura de caché (``cache_write_price_cents_per_m``) junto
  al de lectura que ya existía.
- D-049-05: ``price_schedule`` (jsonb) guarda el horario publicado por el fabricante
  (zona horaria, periodos y tarifas por periodo y tramo de contexto, en centavos de
  USD por millón). Las columnas planas siguen con la tarifa estándar (la del pico).
"""
from alembic import op

revision = "0052_cache_write_time_of_day"
down_revision = "0051_platform_model_providers"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE catalog.model_catalog "
        "ADD COLUMN IF NOT EXISTS cache_write_price_cents_per_m numeric(12,3) "
        "CHECK (cache_write_price_cents_per_m >= 0)"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog "
        "ADD COLUMN IF NOT EXISTS price_schedule jsonb"
    )
    op.execute(
        "ALTER TABLE catalog.price_sources "
        "DROP CONSTRAINT IF EXISTS price_sources_source_check"
    )
    op.execute(
        "ALTER TABLE catalog.price_sources ADD CONSTRAINT price_sources_source_check "
        "CHECK (source IN ('huawei', 'models_dev', 'litellm'))"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog "
        "DROP CONSTRAINT IF EXISTS model_catalog_price_source_check"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog ADD CONSTRAINT "
        "model_catalog_price_source_check CHECK (price_source IN "
        "('huawei', 'models_dev', 'litellm', 'default', 'catalog'))"
    )


def downgrade() -> None:
    op.execute(
        "UPDATE catalog.model_catalog SET price_source = 'catalog' "
        "WHERE price_source = 'models_dev'"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog "
        "DROP CONSTRAINT IF EXISTS model_catalog_price_source_check"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog ADD CONSTRAINT "
        "model_catalog_price_source_check "
        "CHECK (price_source IN ('huawei', 'litellm', 'default', 'catalog'))"
    )
    op.execute("DELETE FROM catalog.price_sources WHERE source = 'models_dev'")
    op.execute(
        "ALTER TABLE catalog.price_sources "
        "DROP CONSTRAINT IF EXISTS price_sources_source_check"
    )
    op.execute(
        "ALTER TABLE catalog.price_sources ADD CONSTRAINT price_sources_source_check "
        "CHECK (source IN ('huawei', 'litellm'))"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog DROP COLUMN IF EXISTS price_schedule"
    )
    op.execute(
        "ALTER TABLE catalog.model_catalog "
        "DROP COLUMN IF EXISTS cache_write_price_cents_per_m"
    )
