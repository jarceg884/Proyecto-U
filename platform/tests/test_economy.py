"""Spec 050 — AI Credits economy: equivalence, plans, subscriptions, billing,
usage as percentages, and BYOK off by default.

The provider runs the business from the Provider Console (USD cents); an
organization reads its plan and usage in AI Credits and percentages only.

Acceptance criteria:
  - AC-050-01: an organization without a BYOK policy row has BYOK off.
  - AC-050-02: the equivalence USD ↔ credits is the provider's: the first value
    can apply at once, a change applies from the next billing period and can be
    canceled; the credits conversion follows the value in force.
  - AC-050-03: plans in two modalities with their economics — seats ($35 a
    seat with 1,000 credits at $20/1,000 → $15 margin per seat, $175 for 5)
    and platform (fee + price per 1,000 credits consumed).
  - AC-050-04: a seats subscription caps the users (invites beyond the seats
    are refused) and each user's monthly credits (the spend worker cuts off a
    user who used them up, level ``plan``).
  - AC-050-05: billing preview — revenue from the plan, base cost from the
    ledger, margin; platform plans bill fee + credits consumed.
  - AC-050-06: users read their usage as percentages with reset and pace
    (never tokens); admins read every user; organizations never see USD.
"""
import uuid
from datetime import datetime, timezone
from decimal import Decimal

import psycopg
import pytest

from conftest import (
    ADMIN_DSN,
    DEPT_A1,
    TENANT_A,
    TENANT_B,
    TEST_DB,
    USER_DAVE,
    bearer_headers,
    mint,
)

PROVIDER = {"Authorization": "Bearer test-provider-token"}


def _admin():
    return psycopg.connect(ADMIN_DSN.format(db=TEST_DB))


def _slug(tenant_id: str) -> str:
    with _admin() as conn, conn.cursor() as cur:
        cur.execute("SELECT slug FROM tenants WHERE id = %s", (tenant_id,))
        return cur.fetchone()[0]


@pytest.fixture()
def economy_reset(client):
    """Every test starts and ends without provider rates, plans or
    subscriptions (the suite's default equivalence is the setting)."""
    from app import economy

    def wipe():
        with _admin() as conn, conn.cursor() as cur:
            cur.execute("DELETE FROM ops.tenant_subscriptions")
            cur.execute("DELETE FROM ops.plans")
            cur.execute("DELETE FROM ops.credit_rates")
            conn.commit()
        economy.invalidate_rate_cache()

    wipe()
    yield
    wipe()


def _rate_50(client):
    resp = client.put("/api/admin/economy/rate", headers=PROVIDER,
                      json={"usd": 20, "credits": 1000, "effective": "now"})
    assert resp.status_code == 200, resp.text
    return resp.json()


def _seats_plan(client, **overrides):
    body = {"name": f"Team {uuid.uuid4().hex[:6]}", "modality": "seats",
            "seat_price_cents": 3500, "credits_per_seat": 1000,
            "min_seats": 1, "max_seats": 5, **overrides}
    resp = client.post("/api/admin/plans", headers=PROVIDER, json=body)
    assert resp.status_code == 201, resp.text
    return resp.json()


# ---------------------------------------------------------------- AC-050-01

def test_ac050_01_byok_is_off_without_a_policy_row(client):
    from app.db import get_engine
    from app.models.providers import tenant_byok_allowed

    with _admin() as conn, conn.cursor() as cur:
        cur.execute("SELECT byok_allowed, set_by FROM ops.tenant_byok_policy "
                    "WHERE tenant_id = %s", (TENANT_B,))
        saved = cur.fetchone()
        cur.execute("DELETE FROM ops.tenant_byok_policy WHERE tenant_id = %s", (TENANT_B,))
        conn.commit()
    try:
        with get_engine().connect() as conn:
            assert tenant_byok_allowed(conn, TENANT_B) is False
        listing = client.get("/api/admin/model-providers/byok-policy",
                             headers=PROVIDER).json()
        rows = listing if isinstance(listing, list) else listing.get("tenants", listing)
        mine = next(r for r in rows if r["tenant_id"] == TENANT_B)
        assert mine["byok_allowed"] is False
    finally:
        with _admin() as conn, conn.cursor() as cur:
            cur.execute("INSERT INTO ops.tenant_byok_policy (tenant_id, byok_allowed, set_by) "
                        "VALUES (%s, %s, %s)", (TENANT_B, saved[0], saved[1]))
            conn.commit()


# ---------------------------------------------------------------- AC-050-02

def test_ac050_02_equivalence_is_the_providers(client, economy_reset):
    from app import credits

    status = client.get("/api/admin/economy/rate", headers=PROVIDER).json()
    assert status["current"]["source"] == "default"
    first = _rate_50(client)
    assert first["current"]["credits_per_usd"] == 50
    assert first["current"]["usd_per_1000_credits"] == 20
    assert credits.rate() == Decimal(50)
    # The month in course is never re-priced …
    now = client.put("/api/admin/economy/rate", headers=PROVIDER,
                     json={"credits_per_usd": 40, "effective": "now"})
    assert now.status_code == 422, now.text
    # … a change applies from the next billing period.
    scheduled = client.put("/api/admin/economy/rate", headers=PROVIDER,
                           json={"usd": 25, "credits": 1000}).json()
    assert scheduled["scheduled"]["credits_per_usd"] == 40
    assert scheduled["scheduled"]["effective_from"] == scheduled["next_period_starts"]
    assert credits.rate() == Decimal(50)
    canceled = client.delete("/api/admin/economy/rate/scheduled", headers=PROVIDER).json()
    assert canceled["scheduled"] is None
    assert client.delete("/api/admin/economy/rate/scheduled",
                         headers=PROVIDER).status_code == 404


# ---------------------------------------------------------------- AC-050-03

def test_ac050_03_plans_and_their_economics(client, economy_reset):
    _rate_50(client)
    plan = _seats_plan(client, name="Team")
    eco = plan["economics"]
    assert eco["cost_cents_per_1000_credits"] == 2000           # $20 = 1,000 credits
    assert (eco["cost_cents_per_seat"], eco["margin_cents_per_seat"]) == (2000, 1500)
    assert eco["margin_pct"] == pytest.approx(42.9)
    five = client.post("/api/admin/plans/preview", headers=PROVIDER, json={
        "modality": "seats", "seat_price_cents": 3500, "credits_per_seat": 1000,
        "seats": 5}).json()
    assert (five["revenue_cents"], five["max_cost_cents"], five["min_margin_cents"]) \
        == (17500, 10000, 7500)                                    # $175, $100, $75
    platform = client.post("/api/admin/plans", headers=PROVIDER, json={
        "name": "Platform", "modality": "platform", "platform_fee_cents": 5000,
        "credit_price_cents_per_1000": 2500}).json()
    p_eco = platform["economics"]
    assert p_eco["margin_cents_per_1000_credits"] == 500         # $25 - $20
    assert (p_eco["revenue_cents"], p_eco["cost_cents"], p_eco["margin_cents"]) \
        == (30000, 20000, 10000)                                   # 10,000 credits
    assert client.post("/api/admin/plans", headers=PROVIDER, json={
        "name": "team", "modality": "seats", "seat_price_cents": 1,
        "credits_per_seat": 1}).status_code == 409
    assert client.post("/api/admin/plans", headers=PROVIDER, json={
        "name": "Broken", "modality": "seats"}).status_code == 422
    edited = client.patch(f"/api/admin/plans/{plan['id']}", headers=PROVIDER,
                          json={"seat_price_cents": 4000}).json()
    assert edited["economics"]["margin_cents_per_seat"] == 2000
    archived = client.patch(f"/api/admin/plans/{plan['id']}", headers=PROVIDER,
                            json={"status": "archived"}).json()
    assert archived["status"] == "archived"
    listing = client.get("/api/admin/plans", headers=PROVIDER).json()
    assert {p["name"] for p in listing["plans"]} == {"Team", "Platform"}
    # Organizations cannot manage plans.
    assert client.get("/api/admin/plans").status_code in (401, 403)


# ------------------------------------------------------------ AC-050-04/05

def test_ac050_04_seats_cap_users_and_monthly_credits(client, idp, economy_reset):
    from app.db import get_engine
    from app.governance.spend import enforce_tenant

    _rate_50(client)
    with _admin() as conn, conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM users WHERE tenant_id = %s "
                    "AND status IN ('pending', 'active')", (TENANT_B,))
        users_b = cur.fetchone()[0]
    plan = _seats_plan(client, credits_per_seat=10, max_seats=None)
    slug = _slug(TENANT_B)
    sub = client.put(f"/api/admin/tenants/{slug}/subscription", headers=PROVIDER,
                     json={"plan_id": plan["id"], "seats": users_b}).json()
    assert sub["subscription"]["seats"] == users_b
    assert sub["users"] == users_b
    assert sub["subscription"]["included_credits"] == 10 * users_b
    assert sub["billing"]["revenue_cents"] == 3500 * users_b

    # Every seat is taken: a new user is refused (the invite route runs this
    # check before enqueuing the invite).
    from app import economy
    from app.errors import ApiError

    from app.db import tenant_tx

    with tenant_tx(get_engine(), TENANT_B) as conn:
        with pytest.raises(ApiError) as excinfo:
            economy.assert_seat_available(conn, TENANT_B)
    assert excinfo.value.status_code == 409
    assert "seats" in getattr(excinfo.value, "message", "")

    # Dave used 20 cents (= 10 credits at $20/1,000) this month: cut off.
    request_id = f"t050-{uuid.uuid4().hex}"
    key_hash = f"t050-hash-{uuid.uuid4().hex}"
    with _admin() as conn, conn.cursor() as cur:
        cur.execute("SELECT department_id FROM users WHERE id = %s", (USER_DAVE,))
        dept = cur.fetchone()[0]
        cur.execute(
            "INSERT INTO spend_ledger (tenant_id, request_id, user_id, department_id, "
            "model_name, mode, cost_base_cents, cost_billed_cents, occurred_at) "
            "VALUES (%s, %s, %s, %s, 'glm-5.2', 'central', 20, 20, %s)",
            (TENANT_B, request_id, USER_DAVE, dept, datetime.now(timezone.utc)))
        cur.execute("INSERT INTO api_keys (tenant_id, user_id, litellm_key_hash, status) "
                    "VALUES (%s, %s, %s, 'active')", (TENANT_B, USER_DAVE, key_hash))
        conn.commit()

    class Gateway:
        def __init__(self):
            self.blocked: list[str] = []

        def block_key(self, h):
            self.blocked.append(h)

        def unblock_key(self, h):
            pass

        def update_key_budget(self, h, usd):
            pass

    gateway = Gateway()
    try:
        enforce_tenant(get_engine(), gateway, TENANT_B)
        assert key_hash in gateway.blocked
        with _admin() as conn, conn.cursor() as cur:
            cur.execute("SELECT payload->>'level' FROM audit_log WHERE tenant_id = %s "
                        "AND action = 'budget.cutoff' AND target_id = "
                        "(SELECT id::text FROM api_keys WHERE litellm_key_hash = %s)",
                        (TENANT_B, key_hash))
            assert cur.fetchone()[0] == "plan"
        # (Tenant B has no IdP in the suite: Dave's view through the service +
        # the same credits boundary the API applies to organizations.)
        from app import credits
        from app.db import tenant_tx

        with tenant_tx(get_engine(), TENANT_B) as conn:
            usage = credits.tenant_view(
                economy.usage_for_user(conn, TENANT_B, USER_DAVE, str(dept)))
        plan_window = next(w for w in usage["windows"] if w["key"] == "plan")
        assert plan_window["used_pct"] == 100 and plan_window["status"] == "limit_reached"
        assert plan_window["limit_credits"] == 10
        assert usage["blocked"] is True and "Limit reached" in usage["headline"]

        # AC-050-05: the provider's billing preview of the month.
        billing = client.get(f"/api/admin/tenants/{slug}/subscription",
                             headers=PROVIDER).json()["billing"]
        assert billing["billing_model"] == "seats"
        assert billing["revenue_cents"] == 3500 * users_b
        assert billing["base_cost_cents"] >= 20
        assert billing["margin_cents"] == pytest.approx(
            billing["revenue_cents"] - billing["base_cost_cents"], abs=0.01)
        platform = client.post("/api/admin/plans", headers=PROVIDER, json={
            "name": "Platform", "modality": "platform", "platform_fee_cents": 5000,
            "credit_price_cents_per_1000": 2500}).json()
        switched = client.put(f"/api/admin/tenants/{slug}/subscription",
                              headers=PROVIDER, json={"plan_id": platform["id"]}).json()
        bill = switched["billing"]
        assert bill["billing_model"] == "platform"
        expected = 5000 + Decimal(str(bill["credits_used"])) / 1000 * 2500
        assert bill["revenue_cents"] == pytest.approx(float(expected), abs=0.01)
        summary = client.get("/api/admin/billing", headers=PROVIDER).json()
        assert any(t["tenant_id"] == TENANT_B for t in summary["tenants"])
        assert set(summary["totals"]) == {"revenue_cents", "base_cost_cents", "margin_cents"}

        # A plan with clients is archived, not deleted; without clients it goes.
        plan_url = f"/api/admin/plans/{platform['id']}"
        assert client.delete(plan_url, headers=PROVIDER).status_code == 409
        sub_url = f"/api/admin/tenants/{slug}/subscription"
        assert client.delete(sub_url, headers=PROVIDER).status_code == 204
        assert client.delete(sub_url, headers=PROVIDER).status_code == 404
        assert client.get(sub_url, headers=PROVIDER).json()["subscription"] is None
        assert client.delete(plan_url, headers=PROVIDER).status_code == 204
        assert client.delete(f"/api/admin/plans/{plan['id']}", headers=PROVIDER).status_code == 204
        with _admin() as conn, conn.cursor() as cur:
            cur.execute("SELECT action FROM ops.provider_audit WHERE action IN "
                        "('subscription.canceled', 'plan.deleted') ORDER BY ts")
            assert {r[0] for r in cur.fetchall()} == {"subscription.canceled", "plan.deleted"}
    finally:
        with _admin() as conn, conn.cursor() as cur:
            cur.execute("DELETE FROM api_keys WHERE litellm_key_hash = %s", (key_hash,))
            cur.execute("DELETE FROM spend_ledger WHERE request_id = %s", (request_id,))
            conn.commit()


# --------------------------------------------------------------- AC-050-04b

def test_ac050_04b_every_path_that_adds_a_user_respects_the_seats(client, idp,
                                                                  economy_reset):
    """Invite (route + job), first brokered login, re-activation of a
    disabled user, and the provider cannot sell fewer seats than users."""
    from app import economy
    from app.auth import register
    from app.db import get_engine, tenant_tx
    from app.errors import ApiError
    from app.org import invite

    with _admin() as conn, conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM users WHERE tenant_id = %s "
                    "AND status IN ('pending', 'active')", (TENANT_A,))
        users_a = cur.fetchone()[0]
    plan = _seats_plan(client, max_seats=None)
    url = f"/api/admin/tenants/{_slug(TENANT_A)}/subscription"
    short = client.put(url, headers=PROVIDER, json={"plan_id": plan["id"],
                                                    "seats": users_a - 1})
    assert short.status_code == 422, short.text
    assert f"{users_a} users" in short.json()["error"]["message"]
    assert client.put(url, headers=PROVIDER, json={
        "plan_id": plan["id"], "seats": users_a}).status_code == 200

    alice = mint(client, idp, "alice")
    sent = client.post("/api/users", headers=bearer_headers(alice), json={
        "email": f"seat-{uuid.uuid4().hex[:8]}@tenant-a.test", "department_id": DEPT_A1})
    assert sent.status_code == 409, sent.text
    assert sent.json()["error"]["reason"] == "seats_exhausted"
    assert sent.json()["seats"] == users_a

    def refused(call):
        with pytest.raises(ApiError) as excinfo:
            with tenant_tx(get_engine(), TENANT_A) as conn:
                call(conn)
        assert excinfo.value.status_code == 409
        return excinfo.value

    job = {"tenant_id": TENANT_A, "payload": {
        "email": f"queued-{uuid.uuid4().hex[:8]}@tenant-a.test", "department_id": DEPT_A1}}
    refused(lambda conn: invite.handle_invite(conn, job))
    error = refused(lambda conn: register.auto_provision_brokered(
        conn, tenant_id=TENANT_A, sub=f"sub-{uuid.uuid4().hex}",
        email=f"sso-{uuid.uuid4().hex[:8]}@tenant-a.test", display_name="SSO", via="oidc"))
    assert "administrator" in error.message  # end-user wording

    # A disabled user frees a seat; re-enabling it needs one free.
    disabled = str(uuid.uuid4())
    with _admin() as conn, conn.cursor() as cur:
        cur.execute(
            "INSERT INTO users (id, tenant_id, department_id, email, display_name, status, "
            "mfa_enrolled) VALUES (%s, %s, %s, %s, 'Seat QA', 'disabled', false)",
            (disabled, TENANT_A, DEPT_A1, f"disabled-{uuid.uuid4().hex[:8]}@tenant-a.test"))
        conn.commit()
    try:
        back = client.put(f"/api/users/{disabled}", headers=bearer_headers(alice),
                          json={"status": "active"})
        assert back.status_code == 409, back.text
        assert back.json()["error"]["reason"] == "seats_exhausted"
        client.put(url, headers=PROVIDER, json={"plan_id": plan["id"], "seats": users_a + 1})
        back = client.put(f"/api/users/{disabled}", headers=bearer_headers(alice),
                          json={"status": "active"})
        assert back.status_code == 200, back.text
        # … and that seat is taken again.
        refused(lambda conn: economy.assert_seat_available(conn, TENANT_A))
    finally:
        with _admin() as conn, conn.cursor() as cur:
            cur.execute("DELETE FROM users WHERE id = %s", (disabled,))
            conn.commit()


# ---------------------------------------------------------------- AC-050-06

def test_ac050_06_usage_as_percentages_never_tokens_nor_usd(client, idp, economy_reset):
    _rate_50(client)
    plan = _seats_plan(client, max_seats=None)
    with _admin() as conn, conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM users WHERE tenant_id = %s "
                    "AND status IN ('pending', 'active')", (TENANT_A,))
        users_a = cur.fetchone()[0]
    client.put(f"/api/admin/tenants/{_slug(TENANT_A)}/subscription", headers=PROVIDER,
               json={"plan_id": plan["id"], "seats": users_a + 2})
    carol = mint(client, idp, "carol")
    usage = client.get("/api/me/usage", headers=bearer_headers(carol)).json()
    keys = {w["key"] for w in usage["windows"]}
    assert {"plan", "user", "dept", "org"} <= keys
    for window in usage["windows"]:
        assert 0 <= window["used_pct"] <= 999
        assert window["resets_at"].endswith("+00:00")
        assert window["elapsed_label"].startswith("day ")
        assert "limit_credits" in window and "limit_cents" not in window
    text = str(usage)
    for forbidden in ("tokens_in", "tokens_out", "_usd", "_cents"):
        assert forbidden not in text
    assert usage["plan"]["modality"] == "seats"

    alice = mint(client, idp, "alice")
    overview = client.get("/api/usage/overview", headers=bearer_headers(alice))
    assert overview.status_code == 200, overview.text
    body = overview.json()
    assert body["users"] and all("used_pct" in u for u in body["users"])
    assert body["plan"]["seats"] == users_a + 2
    assert "seat_price_cents" not in str(body) and "_cents" not in str(body)
    assert client.get("/api/usage/overview",
                      headers=bearer_headers(carol)).status_code == 403
    mine = client.get("/api/subscription", headers=bearer_headers(alice)).json()
    assert mine["subscription"]["plan_name"] == plan["name"]
    assert "price" not in str(mine)
