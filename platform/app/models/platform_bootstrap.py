"""One-time bootstrap: the MaaS of an existing install becomes a Model Provider.

Spec 048 (D-048-06). Before spec 048 the platform's Huawei Cloud MaaS lived in
the server's ``.env`` (``TRUST_MAAS_ENDPOINT`` / ``TRUST_MAAS_API_KEY``) and
in fixed routes of ``litellm-real/config.yaml``. This command registers it as
the provider ``huawei-cloud-maas`` (key envelope-encrypted in
``ops.model_providers``), links the central catalog rows it already served
(so every approval, policy, key and desktop keeps working under the same model
names) and creates their routes in LiteLLM's database. From then on the key
and the models are managed in the Provider Console.

Idempotent: a second run finds the provider and only re-syncs it. The key is
never printed.

    python -m app.models.platform_bootstrap
"""
from __future__ import annotations

import json
import sys

from sqlalchemy import text
from sqlalchemy.engine import Engine

from ..config import get_settings
from ..db import get_engine
from . import providers

PROVIDER_NAME = "huawei-cloud-maas"
DISPLAY_NAME = "Huawei Cloud MaaS"
# Value of catalog.model_catalog.provider on the central MaaS rows written
# before spec 048 (migration 0009 and the old central refresh).
LEGACY_LABEL = "huawei_maas"


def bootstrap(engine: Engine, *, endpoint: str, api_key: str,
              litellm=None) -> dict:
    with engine.begin() as conn:
        existing = conn.execute(
            text("SELECT id FROM ops.model_providers WHERE name = :n"),
            {"n": PROVIDER_NAME},
        ).scalar()
    if existing is None:
        if not endpoint or not api_key:
            return {
                "status": "skipped",
                "reason": "TRUST_MAAS_ENDPOINT / TRUST_MAAS_API_KEY are not set; "
                          "register the provider in the Provider Console.",
            }
        created = providers.create_provider(
            engine,
            name=PROVIDER_NAME,
            display_name=DISPLAY_NAME,
            preset="huawei-maas",
            base_url=endpoint,
            api_key=api_key,
            operator={"username": "platform-bootstrap"},
            litellm=litellm,
            sync=False,
        )
        provider_id = created["id"]
        status = "created"
    else:
        provider_id = str(existing)
        status = "exists"

    with engine.begin() as conn:
        linked = conn.execute(
            text(
                "UPDATE catalog.model_catalog SET provider_id = CAST(:pid AS uuid), "
                "upstream_model_id = COALESCE(upstream_model_id, model_name), "
                "provider = :label, updated_at = now() "
                "WHERE source = 'central' AND provider_id IS NULL "
                "AND provider = :legacy"
            ),
            {"pid": provider_id, "label": DISPLAY_NAME, "legacy": LEGACY_LABEL},
        ).rowcount
    with engine.begin() as conn:
        active = conn.execute(
            text("SELECT status FROM ops.model_providers WHERE id = CAST(:pid AS uuid)"),
            {"pid": provider_id},
        ).scalar()
    sync = (
        providers.sync_provider(
            engine, provider_id, litellm=litellm, trigger="bootstrap",
            operator={"username": "platform-bootstrap"},
        )
        if active == "active" else {"ok": False, "error": "provider suspended"}
    )
    return {
        "status": status,
        "provider_id": provider_id,
        "name": PROVIDER_NAME,
        "linked_rows": linked,
        "sync": {k: v for k, v in sync.items() if k != "trigger"},
    }


def main() -> int:
    settings = get_settings()
    result = bootstrap(
        get_engine(),
        endpoint=settings.maas_endpoint,
        api_key=settings.maas_api_key,
    )
    print(json.dumps(result, indent=2, default=str))
    sync = result.get("sync") or {}
    return 0 if result["status"] == "skipped" or sync.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
