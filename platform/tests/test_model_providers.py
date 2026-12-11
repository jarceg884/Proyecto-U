"""Spec 048 — Model Providers of the platform (Provider Console).

The provider registers its API (MaaS or any OpenAI-compatible endpoint) once;
its models feed the CENTRAL catalog for every organization, stay in sync on
their own and each organization approves the ones it wants.

Declared doubles (D-GOV-15, same pattern as spec 032/036):
  - ``FakeOpenAIUpstream`` (test_dynamic_discovery): a real HTTP server with
    the OpenAI-compatible ``GET /v1/models`` contract and bearer auth — every
    sync is a real HTTP fetch against it. Live evidence runs against MaaS.
  - ``litellm_fake`` (conftest): gateway with /model/new, /model/delete,
    /model/info.

Acceptance criteria (ephemeral canonical DB, seeds A/B of the conftest):
  - AC-048-01: create = immediate sync; the models are central rows of the
    provider, visible to EVERY organization, not approved until an admin
    approves them; one gateway route each with the provider key; the key is
    in no response nor audit payload.
  - AC-048-02: drift — a vanished model goes stale and loses its route, a
    returning one is restored, a new one is added; the scheduled sync only
    runs when due; a failed fetch is recorded and retires nothing.
  - AC-048-03: key rotation — a key that does not work is refused (nothing
    saved); a good one rebuilds every route with the new key.
  - D-048-02/03/07: name collisions, price resolution, suspend/reactivate,
    delete (typed confirmation, rows + approvals kept, re-registering adopts
    them), data-driven permission, per-organization endpoints gone (410).
  - D-048-06: a central row without provider (pre-048 MaaS) is adopted under
    its own name and keeps its published price (route priced by the cost map).
"""
import json
import uuid
from types import SimpleNamespace

import psycopg
import pytest

from conftest import (
    ADMIN_DSN,
    DEPT_A1,
    TENANT_A,
    TENANT_B,
    TEST_DB,
    USER_CAROL,
    bearer_headers,
    mint,
)
from test_dynamic_discovery import FakeOpenAIUpstream, UPSTREAM_SECRET

PROVIDER = {"Authorization": "Bearer test-provider-token"}
BAD = {"Authorization": "Bearer wrong-token"}
BASE = "/api/admin/model-providers"


def _admin():
    return psycopg.connect(ADMIN_DSN.format(db=TEST_DB))


@pytest.fixture()
def lab(litellm_fake):
    """Unique model ids per test + full cleanup of what the test created.

    Central rows are GLOBAL: a leftover provider model would change the exact
    catalog sets other suites assert (test_model_access & co.)."""
    tag = uuid.uuid4().hex[:8]
    servers: list[FakeOpenAIUpstream] = []

    def upstream(*names, secret=UPSTREAM_SECRET):
        server = FakeOpenAIUpstream([f"t{tag}-{n}" for n in names], secret=secret)
        servers.append(server)
        return server

    state = SimpleNamespace(
        tag=tag,
        upstream=upstream,
        model=lambda n: f"t{tag}-{n}",
        name=lambda n="acme": f"{n}-{tag}",
    )
    yield state
    for server in servers:
        server.shutdown()
    with _admin() as conn, conn.cursor() as cur:
        cur.execute(
            "SELECT id FROM catalog.model_catalog "
            "WHERE source = 'central' AND model_name LIKE %s",
            (f"%t{tag}-%",),
        )
        ids = [r[0] for r in cur.fetchall()]
        if ids:
            cur.execute("DELETE FROM model_access WHERE model_id = ANY(%s)", (ids,))
            cur.execute("DELETE FROM catalog.model_catalog WHERE id = ANY(%s)", (ids,))
        cur.execute("DELETE FROM ops.model_providers WHERE name LIKE %s",
                    (f"%{tag}%",))
        conn.commit()
    for name in [n for n in list(litellm_fake.models) if f"t{tag}-" in n]:
        litellm_fake.models.pop(name, None)


def _create(client, upstream, *, name, prices=None, preset=None,
            api_key=UPSTREAM_SECRET, base_url=None):
    body = {"name": name, "base_url": base_url or upstream.base_url,
            "api_key": api_key}
    if prices is not None:
        body["input_price_cents_per_m"] = prices[0]
        body["output_price_cents_per_m"] = prices[1]
    if preset is not None:
        body["preset"] = preset
    return client.post(BASE, json=body, headers=PROVIDER)


def _detail(client, pid):
    resp = client.get(f"{BASE}/{pid}", headers=PROVIDER)
    assert resp.status_code == 200, resp.text
    return resp.json()


def _sync(client, pid):
    return client.post(f"{BASE}/{pid}/sync", headers=PROVIDER)


def _models(client, tokens):
    resp = client.get("/api/models", headers=bearer_headers(tokens))
    assert resp.status_code == 200, resp.text
    return {m["model_name"]: m for m in resp.json()["models"]}


def _approve(client, tokens, model_name, level="org", department_id=None,
             user_id=None):
    return client.put(
        "/api/models/access",
        json={"model_name": model_name, "level": level, "mode": "central",
              "department_id": department_id, "user_id": user_id},
        headers=bearer_headers(tokens),
    )


def _verify(client, tokens, model_name):
    return client.post("/api/models/verify", json={"model_name": model_name},
                       headers=bearer_headers(tokens))


def _provider_audit(action):
    with _admin() as conn, conn.cursor() as cur:
        cur.execute(
            "SELECT payload FROM ops.provider_audit WHERE action = %s ORDER BY ts",
            (action,),
        )
        return [row[0] for row in cur.fetchall()]


def _row(model_name):
    with _admin() as conn, conn.cursor() as cur:
        cur.execute(
            "SELECT status, provider_id, upstream_model_id, gateway_model_id, "
            "input_price_cents_per_m, output_price_cents_per_m "
            "FROM catalog.model_catalog WHERE source = 'central' "
            "AND model_name = %s", (model_name,),
        )
        row = cur.fetchone()
    assert row is not None, f"no central row {model_name}"
    keys = ("status", "provider_id", "upstream_model_id", "gateway_model_id",
            "input", "output")
    return dict(zip(keys, row))


# ---------------------------------------------------------------------------
# AC-048-01 — create = sync; platform-wide; not approved; key hygiene
# ---------------------------------------------------------------------------

def test_ac048_01_create_syncs_for_every_organization(client, idp, lab,
                                                     litellm_fake):
    alice = mint(client, idp, "alice")          # org admin, tenant A
    carol = mint(client, idp, "carol")          # user, tenant A (dept A1)
    dave = mint(client, idp, "dave", tenant=TENANT_B)
    upstream = lab.upstream("chat", "reason")
    chat, reason = lab.model("chat"), lab.model("reason")

    resp = _create(client, upstream, name=lab.name(), prices=(100, 200),
                   preset="openai-compatible")
    assert resp.status_code == 201, resp.text
    body = resp.json()
    pid = body["id"]
    assert body["status"] == "active" and body["preset"] == "openai-compatible"
    assert body["sync"]["ok"] is True, body["sync"]
    assert sorted(body["sync"]["added"]) == [chat, reason]
    assert body["last_sync_status"] == "ok" and body["upstream_models"] == 2
    assert upstream.seen_auth and upstream.seen_auth[-1] == f"Bearer {UPSTREAM_SECRET}"
    dumped = json.dumps(body)
    assert UPSTREAM_SECRET not in dumped and "ciphertext" not in dumped

    # Central rows of the provider, visible to BOTH organizations.
    for tokens in (alice, dave):
        models = _models(client, tokens)
        assert models[chat]["source"] == "central"
        assert models[chat]["status"] == "available"
    row = _row(chat)
    assert str(row["provider_id"]) == pid and row["upstream_model_id"] == chat
    # D-048-03: no published price for these ids → the provider's defaults.
    assert float(row["input"]) == 100 and float(row["output"]) == 200

    # One gateway route per model, with the PROVIDER key; it carries its own
    # price (no cost-map entry for these ids).
    route = litellm_fake.models[chat]
    assert route["litellm_params"]["api_key"] == UPSTREAM_SECRET
    assert route["litellm_params"]["api_base"] == upstream.base_url
    assert route["litellm_params"]["model"] == f"openai/{chat}"
    assert route["litellm_params"]["input_cost_per_token"] == pytest.approx(1e-6)
    assert route["litellm_params"]["output_cost_per_token"] == pytest.approx(2e-6)
    assert row["gateway_model_id"] == route["model_id"]

    # Not approved anywhere until an admin decides (D-048-01).
    assert _verify(client, carol, chat).status_code == 403
    assert _verify(client, dave, chat).status_code == 403
    assert _approve(client, alice, chat).status_code == 201
    assert _approve(client, alice, chat, "dept",
                    department_id=DEPT_A1).status_code == 201
    assert _approve(client, alice, chat, "user", department_id=DEPT_A1,
                    user_id=USER_CAROL).status_code == 201
    assert _verify(client, carol, chat).status_code == 200
    assert _verify(client, dave, chat).status_code == 403  # tenant B did not

    # Provider console: listing + detail, counts, no key material.
    resp = client.get(BASE, headers=PROVIDER)
    assert resp.status_code == 200, resp.text
    listing = resp.json()
    assert listing["ai_credits"]["credits_per_usd"] == 100
    mine = next(p for p in listing["providers"] if p["id"] == pid)
    assert mine["available_models"] == 2 and mine["retired_models"] == 0
    assert mine["organizations"] == 1
    assert UPSTREAM_SECRET not in json.dumps(listing)
    detail = _detail(client, pid)
    by_name = {m["model_name"]: m for m in detail["models"]}
    assert by_name[chat]["organizations"] == 1 and by_name[chat]["routed"]
    assert by_name[reason]["organizations"] == 0
    assert by_name[chat]["input_price_cents_per_m"] == 100

    # The org never learns the provider's endpoint (access overview).
    resp = client.get("/api/models/access", headers=bearer_headers(alice))
    overview = {m["model_name"]: m for m in resp.json()["models"]}
    assert overview[chat]["provider_base_url"] is None
    assert overview[chat]["provider_id"] is None

    # Audit: created + refreshed (trigger=create), never the key.
    created = [p for p in _provider_audit("provider.created")
               if p.get("provider_id") == pid]
    refreshed = [p for p in _provider_audit("provider.refreshed")
                 if p.get("provider_id") == pid]
    assert created and refreshed and refreshed[0]["trigger"] == "create"
    assert UPSTREAM_SECRET not in json.dumps(created + refreshed)


def test_ac048_01_validation_and_unsaved_test(client, lab):
    upstream = lab.upstream("chat")
    # Auth: no token / bad token → 401
    for headers in (None, BAD):
        resp = client.post(BASE, json={"name": "x", "base_url": upstream.base_url,
                                       "api_key": "k"}, headers=headers)
        assert resp.status_code == 401, resp.text
    name = lab.name()
    assert _create(client, upstream, name=name).status_code == 201
    assert _create(client, upstream, name=name).status_code == 409
    assert _create(client, upstream, name="Not A Slug").status_code == 422
    assert _create(client, upstream, name=lab.name("u"),
                   base_url="ftp://nope").status_code == 422
    assert _create(client, upstream, name=lab.name("p"),
                   prices=(-1, 200)).status_code == 422
    resp = client.post(BASE, json={"name": lab.name("h"),
                                   "base_url": upstream.base_url,
                                   "input_price_cents_per_m": 10,
                                   "api_key": UPSTREAM_SECRET},
                       headers=PROVIDER)
    assert resp.status_code == 422, resp.text  # both prices or neither
    assert _create(client, upstream, name=lab.name("k"),
                   api_key="  ").status_code == 422
    assert _create(client, upstream, name=lab.name("x"),
                   preset="nope").status_code == 422

    # Test BEFORE saving: real fetch, never echoes the key.
    resp = client.post(f"{BASE}/test", json={"base_url": upstream.base_url,
                                             "api_key": UPSTREAM_SECRET},
                       headers=PROVIDER)
    assert resp.status_code == 200, resp.text
    probe = resp.json()
    assert probe["ok"] is True and probe["models"] == [lab.model("chat")]
    assert UPSTREAM_SECRET not in json.dumps(probe)
    resp = client.post(f"{BASE}/test", json={"base_url": upstream.base_url,
                                             "api_key": "sk-wrong-FAKE-TESTONLY"},
                       headers=PROVIDER)
    probe = resp.json()
    assert probe["ok"] is False and "rejected" in probe["error"]
    assert "sk-wrong-FAKE-TESTONLY" not in json.dumps(probe)


# ---------------------------------------------------------------------------
# AC-048-02 — drift, schedule, failed fetch
# ---------------------------------------------------------------------------

def test_ac048_02_drift_schedule_and_failures(client, lab, litellm_fake):
    from app.config import get_settings
    from app.db import build_engine
    from app.models import providers

    upstream = lab.upstream("a", "b")
    a, b, c = lab.model("a"), lab.model("b"), lab.model("c")
    pid = _create(client, upstream, name=lab.name()).json()["id"]
    route_b = litellm_fake.models[b]["model_id"]

    # Vanished → stale, route removed.
    upstream.models = [a]
    resp = _sync(client, pid)
    assert resp.status_code == 200, resp.text
    summary = resp.json()
    assert summary["ok"] is True and summary["retired"] == [b], summary
    assert _row(b)["status"] == "stale" and _row(b)["gateway_model_id"] is None
    assert b not in litellm_fake.models
    assert route_b in litellm_fake.model_delete_calls

    # Returning → restored with a new route; new id upstream → added.
    upstream.models = [a, b, c]
    summary = _sync(client, pid).json()
    assert summary["restored"] == [b] and summary["added"] == [c], summary
    assert _row(b)["status"] == "available" and b in litellm_fake.models
    assert _row(c)["status"] == "available" and c in litellm_fake.models

    # Failed fetch (the upstream stops accepting our key): recorded on the
    # provider, nothing retired, the key never in the error.
    upstream.secret = "rotated-upstream-side"
    summary = _sync(client, pid).json()
    assert summary["ok"] is False and summary["error"], summary
    assert UPSTREAM_SECRET not in json.dumps(summary)
    assert {_row(m)["status"] for m in (a, b, c)} == {"available"}
    detail = _detail(client, pid)
    assert detail["last_sync_status"] == "error" and detail["last_sync_error"]

    # Schedule: a provider synced now is not due; one synced 2 h ago is.
    upstream.secret = UPSTREAM_SECRET
    engine = build_engine(get_settings())
    try:
        assert pid not in {r["provider_id"] for r in
                           providers.sync_due_providers(engine, hours=1)}
        with _admin() as conn:
            conn.execute(
                "UPDATE ops.model_providers SET last_synced_at = now() - "
                "interval '2 hours' WHERE id = %s", (pid,))
            conn.commit()
        upstream.models = [a, c]
        results = {r["provider_id"]: r for r in
                   providers.sync_due_providers(engine, hours=1)}
    finally:
        engine.dispose()
    assert results[pid]["ok"] is True and results[pid]["trigger"] == "schedule"
    assert results[pid]["retired"] == [b]
    assert _detail(client, pid)["last_sync_status"] == "ok"


# ---------------------------------------------------------------------------
# AC-048-03 — key rotation
# ---------------------------------------------------------------------------

def test_ac048_03_key_rotation_rebuilds_routes(client, lab, litellm_fake):
    first = lab.upstream("chat")
    chat = lab.model("chat")
    pid = _create(client, first, name=lab.name()).json()["id"]
    old_route = litellm_fake.models[chat]["model_id"]

    # A key that does not work is refused and nothing is saved.
    resp = client.patch(f"{BASE}/{pid}", json={"api_key": "sk-bad-FAKE-TESTONLY"},
                        headers=PROVIDER)
    assert resp.status_code == 422, resp.text
    assert "sk-bad-FAKE-TESTONLY" not in resp.text
    probe = client.post(f"{BASE}/{pid}/test-connection", headers=PROVIDER).json()
    assert probe["ok"] is True  # the stored key is still the good one

    # New endpoint + new key (the provider moved): routes rebuilt.
    new_secret = "sk-rotated-FAKE-TESTONLY"
    second = lab.upstream("chat", secret=new_secret)
    resp = client.patch(f"{BASE}/{pid}", json={"base_url": second.base_url,
                                               "api_key": new_secret,
                                               "display_name": "Acme Cloud"},
                        headers=PROVIDER)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["sync"]["ok"] is True and body["sync"]["routes_created"] == 1
    assert body["label"] == "Acme Cloud" and body["base_url"] == second.base_url
    route = litellm_fake.models[chat]
    assert route["model_id"] != old_route
    assert route["litellm_params"]["api_key"] == new_secret
    assert route["litellm_params"]["api_base"] == second.base_url
    assert _row(chat)["gateway_model_id"] == route["model_id"]
    assert new_secret not in json.dumps(body)
    updated = [p for p in _provider_audit("provider.updated")
               if p.get("provider_id") == pid]
    assert updated and set(updated[-1]["fields"]) == {
        "display_name", "base_url", "api_key"}
    assert new_secret not in json.dumps(updated)

    # Default prices: set, then cleared (null) — routes follow.
    resp = client.patch(f"{BASE}/{pid}", json={"input_price_cents_per_m": 50,
                                               "output_price_cents_per_m": 70},
                        headers=PROVIDER)
    assert resp.status_code == 200, resp.text
    assert float(_row(chat)["input"]) == 50
    assert litellm_fake.models[chat]["litellm_params"]["input_cost_per_token"] \
        == pytest.approx(5e-7)
    assert client.patch(f"{BASE}/{pid}", json={}, headers=PROVIDER).status_code == 422


# ---------------------------------------------------------------------------
# D-048-02 — same id from two providers
# ---------------------------------------------------------------------------

def test_d048_02_name_collision_is_namespaced(client, lab, litellm_fake):
    one = lab.upstream("shared")
    two = lab.upstream("shared")
    shared = lab.model("shared")
    first = _create(client, one, name=lab.name("one")).json()
    second = _create(client, two, name=lab.name("two")).json()
    assert first["sync"]["added"] == [shared]
    namespaced = f"{lab.name('two')}/{shared}"
    assert second["sync"]["added"] == [namespaced]
    assert str(_row(shared)["provider_id"]) == first["id"]
    row = _row(namespaced)
    assert str(row["provider_id"]) == second["id"]
    assert row["upstream_model_id"] == shared
    route = litellm_fake.models[namespaced]
    assert route["litellm_params"]["model"] == f"openai/{shared}"
    assert route["litellm_params"]["api_base"] == two.base_url


# ---------------------------------------------------------------------------
# D-048-07 — suspend / reactivate / delete / legacy endpoints / permission
# ---------------------------------------------------------------------------

def test_d048_07_suspend_reactivate_delete_and_adopt(client, idp, lab,
                                                    litellm_fake):
    alice = mint(client, idp, "alice")
    upstream = lab.upstream("chat")
    chat = lab.model("chat")
    name = lab.name()
    pid = _create(client, upstream, name=name).json()["id"]
    # Alice sits in dept A1, which the seed narrows: approve org + dept.
    assert _approve(client, alice, chat).status_code == 201
    assert _approve(client, alice, chat, "dept",
                    department_id=DEPT_A1).status_code == 201

    resp = client.post(f"{BASE}/{pid}/status", json={"status": "disabled"},
                       headers=PROVIDER)
    assert resp.status_code == 200, resp.text
    assert resp.json()["retired"] == [chat]
    assert _row(chat)["status"] == "stale" and chat not in litellm_fake.models
    assert _verify(client, alice, chat).status_code == 403
    assert _sync(client, pid).status_code == 422  # suspended: nothing to sync

    resp = client.post(f"{BASE}/{pid}/status", json={"status": "active"},
                       headers=PROVIDER)
    assert resp.status_code == 200, resp.text
    assert resp.json()["sync"]["restored"] == [chat]
    assert _row(chat)["status"] == "available" and chat in litellm_fake.models
    assert _verify(client, alice, chat).status_code == 200

    # Delete: typed confirmation; rows and approvals kept, routes removed.
    assert client.delete(f"{BASE}/{pid}?confirm=nope",
                         headers=PROVIDER).status_code == 422
    resp = client.delete(f"{BASE}/{pid}?confirm={name}", headers=PROVIDER)
    assert resp.status_code == 200, resp.text
    assert resp.json()["deleted"] is True
    row = _row(chat)
    assert row["status"] == "stale" and row["provider_id"] is None
    assert chat not in litellm_fake.models
    assert client.get(f"{BASE}/{pid}", headers=PROVIDER).status_code == 404
    assert [p for p in _provider_audit("provider.deleted")
            if p.get("provider_id") == pid]

    # Registered again: the row (and its approval) is adopted under the same
    # name — the organization's decision survives.
    again = _create(client, upstream, name=name).json()
    assert again["sync"]["adopted"] == [chat] or again["sync"]["restored"] == [chat]
    assert str(_row(chat)["provider_id"]) == again["id"]
    assert _verify(client, alice, chat).status_code == 200


def test_d048_07_legacy_enablement_is_gone(client, lab):
    pid = _create(client, lab.upstream("chat"), name=lab.name()).json()["id"]
    resp = client.post(f"{BASE}/{pid}/tenants", json={"tenant": "tenant-a"},
                       headers=PROVIDER)
    assert resp.status_code == 410, resp.text
    resp = client.delete(f"{BASE}/{pid}/tenants/{TENANT_A}", headers=PROVIDER)
    assert resp.status_code == 410, resp.text
    # Spec 036 name of "Sync now" still answers.
    assert client.post(f"{BASE}/{pid}/refresh",
                       headers=PROVIDER).json()["ok"] is True


def test_d048_07_permission_is_data_driven(client, admin_conn):
    """Removing platform_admin→providers.manage denies EVERY route (D-ONB-02)."""
    pid = "00000000-0000-0000-0000-000000000001"
    routes = [
        ("GET", BASE, None),
        ("POST", BASE, {"name": "x", "base_url": "http://x/v1", "api_key": "k"}),
        ("POST", f"{BASE}/test", {"base_url": "http://x/v1", "api_key": "k"}),
        ("POST", f"{BASE}/prices/refresh", None),
        ("GET", f"{BASE}/{pid}", None),
        ("PATCH", f"{BASE}/{pid}", {"display_name": "x"}),
        ("DELETE", f"{BASE}/{pid}?confirm=x", None),
        ("POST", f"{BASE}/{pid}/sync", None),
        ("POST", f"{BASE}/{pid}/refresh", None),
        ("POST", f"{BASE}/{pid}/status", {"status": "disabled"}),
        ("POST", f"{BASE}/{pid}/test-connection", None),
        ("POST", f"{BASE}/{pid}/tenants", {"tenant": "t"}),
    ]
    with admin_conn.cursor() as cur:
        cur.execute(
            "DELETE FROM catalog.role_permissions "
            "WHERE role_key = 'platform_admin' "
            "AND permission_key = 'providers.manage'"
        )
    try:
        for method, path, payload in routes:
            resp = client.request(method, path, json=payload, headers=PROVIDER)
            assert resp.status_code == 403, (path, resp.text)
            assert resp.json()["error"]["reason"] == "permission_denied"
    finally:
        with admin_conn.cursor() as cur:
            cur.execute(
                "INSERT INTO catalog.role_permissions "
                "(role_key, permission_key) VALUES "
                "('platform_admin', 'providers.manage') ON CONFLICT DO NOTHING"
            )


# ---------------------------------------------------------------------------
# D-048-06 — a pre-048 central row (MaaS) is adopted under its own name
# ---------------------------------------------------------------------------

def test_d048_06_adopts_central_row_and_keeps_published_price(
    client, idp, lab, litellm_fake
):
    alice = mint(client, idp, "alice")
    legacy = "glm-5.1"  # seeded central row, no provider (migration 0009)
    with _admin() as conn, conn.cursor() as cur:
        cur.execute(
            "SELECT provider_id, upstream_model_id, provider, status, "
            "gateway_model_id, input_price_cents_per_m, output_price_cents_per_m, "
            "cache_read_price_cents_per_m, context_tokens, last_seen_at "
            "FROM catalog.model_catalog WHERE source = 'central' "
            "AND model_name = %s", (legacy,),
        )
        saved = cur.fetchone()
    assert saved is not None and saved[0] is None
    upstream = lab.upstream("new")
    upstream.models.append(legacy)
    try:
        body = _create(client, upstream, name=lab.name()).json()
        assert body["sync"]["ok"] is True, body["sync"]
        assert legacy in body["sync"]["adopted"]
        assert body["sync"]["added"] == [lab.model("new")]
        row = _row(legacy)
        assert str(row["provider_id"]) == body["id"]
        assert row["upstream_model_id"] == legacy
        # Published Huawei price ($1.078 / $3.774 per M). Spec 049 (D-049-04/05):
        # the route carries the published price itself, cache read included
        # (and the time-of-day block when the model has periods).
        assert float(row["input"]) == pytest.approx(107.8)
        params = litellm_fake.models[legacy]["litellm_params"]
        assert params["input_cost_per_token"] == pytest.approx(1.078e-6)
        assert params["cache_read_input_token_cost"] == pytest.approx(0.27e-6)
        # Unpublished id, no default prices → "No price" (never invented).
        new_row = _row(lab.model("new"))
        assert new_row["input"] is None and new_row["output"] is None
        # Same model name for the organization: its approvals keep working.
        assert _models(client, alice)[legacy]["status"] == "available"
    finally:
        route = litellm_fake.models.pop(legacy, None)
        with _admin() as conn, conn.cursor() as cur:
            cur.execute(
                "UPDATE catalog.model_catalog SET provider_id = %s, "
                "upstream_model_id = %s, provider = %s, status = %s, "
                "gateway_model_id = %s, input_price_cents_per_m = %s, "
                "output_price_cents_per_m = %s, cache_read_price_cents_per_m = %s, "
                "context_tokens = %s, last_seen_at = %s "
                "WHERE source = 'central' AND model_name = %s",
                (*saved, legacy),
            )
            conn.commit()
        assert route is None or route["model_id"]
