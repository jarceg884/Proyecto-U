"""Spec 047 — AI Credits, the only money unit an organization sees.

The rest of the suite runs at 100 credits per USD (conftest, D-047-11), so its
budget arithmetic reads unchanged in credits. This file pins the REAL default,
50 credits per USD (1,000 AI Credits = $20.00), and checks the boundary itself:

* no JSON an organization principal receives carries USD, cents, the
  provider's base cost or its margin — a sweep over every org GET route;
* organizations send credits only (budgets, departments, BYOK prices);
* the provider keeps USD and reads the equivalences;
* the text an organization reads (validation errors, notices, the signed
  bundle, CSV exports) speaks credits.
"""
from __future__ import annotations

import os
import re
import uuid

import jwt
import pytest

from conftest import (
    DEVICE_ALICE,
    POLICY_JWS_PUBLIC_PEM,
    TENANT_A,
    USER_ALICE,
    USER_CAROL,
    bearer_headers,
    mint,
)

RATE = 50
PROVIDER = {"Authorization": "Bearer test-provider-token"}
# A key that would carry money in the provider's unit, or its economics.
LEAK = re.compile(r"_cents(_|$)|_usd(_|$)|^cost_base|margin")
# Org GET routes that need query parameters to answer 200 with money in them.
WITH_QUERY = (
    "/api/usage?period=30d",
    "/api/usage/requests?period=30d&limit=50&offset=0",
    "/api/audit/events?limit=200",
    "/api/budgets/history?period=monthly",
)


def _leaks(value, path="$"):
    found = []
    if isinstance(value, dict):
        for key, item in value.items():
            if isinstance(key, str) and LEAK.search(key):
                found.append(f"{path}.{key}")
            found.extend(_leaks(item, f"{path}.{key}"))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            found.extend(_leaks(item, f"{path}[{index}]"))
    return found


@pytest.fixture
def real_rate():
    """The platform default: 50 credits per USD."""
    from app.config import get_settings

    previous = os.environ.get("TRUST_AI_CREDITS_PER_USD")
    os.environ["TRUST_AI_CREDITS_PER_USD"] = str(RATE)
    get_settings.cache_clear()
    yield RATE
    if previous is None:
        os.environ.pop("TRUST_AI_CREDITS_PER_USD", None)
    else:
        os.environ["TRUST_AI_CREDITS_PER_USD"] = previous
    get_settings.cache_clear()


# --- conversion -------------------------------------------------------------
def test_rate_and_conversions(real_rate):
    from app import credits

    assert credits.credits_from_usd(20) == 1000          # the user's example
    assert credits.credits_from_cents(2000) == 1000
    assert credits.cents_from_credits(1000) == 2000
    assert credits.cents_from_credits(1) == 2
    assert credits.credits_from_cents(1) == 0.5
    assert credits.credits_from_cents("0.001") == 0.0005  # a milli-cent stays visible
    assert credits.credits_from_cents(None) is None
    assert credits.price_cents_from_credits(6.75) == 13.5
    assert credits.equivalences() == {
        "unit": "AI Credits", "credits_per_usd": 50.0,
        "usd_per_credit": 0.02, "usd_per_1000_credits": 20.0,
    }


def test_tenant_view_reexpresses_and_strips(real_rate):
    from app import credits

    view = credits.tenant_view({
        "budget_cents": 2000, "spent_cents": None,
        "max_budget_usd": 20.0,
        "initial_budget_usd": 1.0, "initial_budget_cents": 100,
        "cost_base_cents": 5, "maas_margin_bps": 1500,
        "items": [{"cost_billed_cents": 2, "mode": "central"}],
        "name": "kept",
    })
    assert view == {
        "budget_credits": 1000.0, "spent_credits": None,
        "max_budget_credits": 1000.0,
        "initial_budget_credits": 50.0,            # the USD twin is dropped
        "items": [{"cost_billed_credits": 1.0, "mode": "central"}],
        "name": "kept",
    }


# --- AC 1: the boundary is the server ----------------------------------------
def test_no_org_response_carries_usd(client, idp, real_rate):
    """Sweep every org GET route (no path params) with an org-admin session."""
    alice = bearer_headers(mint(client, idp, "alice"))
    # The OpenAPI document lists the effective paths (prefixes applied) whatever
    # the router nesting of the FastAPI version.
    paths = sorted(
        path for path, operations in client.app.openapi()["paths"].items()
        if "get" in operations and path.startswith("/api/") and "{" not in path
        and not path.startswith("/api/admin")
        and path != "/api/models/cost-map"   # gateway-only (console proxy refuses it)
    ) + list(WITH_QUERY)
    checked, leaks = [], {}
    for path in paths:
        resp = client.get(path, headers=alice)
        if resp.status_code != 200 or not resp.headers.get(
                "content-type", "").startswith("application/json"):
            continue
        checked.append(path.split("?")[0])
        found = _leaks(resp.json())
        if found:
            leaks[path] = found[:5]
    assert not leaks, leaks
    for must in ("/api/budgets/overview", "/api/budgets/me", "/api/budgets/history",
                 "/api/usage", "/api/usage/requests", "/api/models",
                 "/api/audit/events", "/api/departments", "/api/me/budget",
                 "/api/org/profile-templates"):
        assert must in checked, (must, sorted(set(checked)))


def test_money_in_credits_at_the_real_rate(client, idp, real_rate):
    """Org $10,000 (seed, 1,000,000 cents) = 500,000 AI Credits."""
    alice = bearer_headers(mint(client, idp, "alice"))
    overview = client.get("/api/budgets/overview", headers=alice).json()
    assert overview["organization"]["budget_credits"] == 500_000
    me = client.get("/api/budgets/me", headers=alice).json()
    remaining = me["organization"]["remaining_credits"]
    assert remaining == pytest.approx(
        me["organization"]["budget_credits"] - me["organization"]["spent_credits"], abs=1e-3)


# --- AC 2: organizations send credits ----------------------------------------
def test_budget_written_in_credits(client, idp, admin_conn, real_rate, tenant_a_budget_state):
    """50,000 credits = 100,000 cents ($1,000, Carol's seed budget); cents are refused."""
    alice = bearer_headers(mint(client, idp, "alice"))
    resp = client.put(f"/api/budgets/user/{USER_CAROL}",
                      json={"amount_credits": 50_000}, headers=alice)
    assert resp.status_code == 200, resp.text
    assert not _leaks(resp.json())
    with admin_conn.cursor() as cur:
        cur.execute(
            "SELECT amount_cents FROM budgets WHERE tenant_id = %s "
            "AND level = 'user' AND user_id = %s", (TENANT_A, USER_CAROL))
        assert cur.fetchone()[0] == 100_000
    carol = bearer_headers(mint(client, idp, "carol"))
    assert client.get("/api/budgets/me", headers=carol).json()["user"]["budget_credits"] == 50_000

    for body in ({"amount_cents": 100_000}, {"amount_credits": 1.5},
                 {"amount_credits": -1}, {"amount_credits": 50_000, "amount_cents": 1}):
        bad = client.put(f"/api/budgets/user/{USER_CAROL}", json=body, headers=alice)
        assert bad.status_code == 422, (body, bad.text)


def test_department_initial_budget_in_credits(client, idp, admin_conn, real_rate,
                                              tenant_a_budget_state):
    alice = bearer_headers(mint(client, idp, "alice"))
    refused = client.post("/api/departments", headers=alice, json={
        "name": f"Credits-{uuid.uuid4().hex[:8]}", "initial_budget_cents": 1000})
    assert refused.status_code == 422, refused.text

    resp = client.post("/api/departments", headers=alice, json={
        "name": f"Credits-{uuid.uuid4().hex[:8]}", "initial_budget_credits": 500})
    assert resp.status_code in (200, 201), resp.text
    body = resp.json()
    assert body["budget_credits"] == 500 and not _leaks(body)
    dept_id = body["department_id"] if "department_id" in body else body["id"]
    try:
        with admin_conn.cursor() as cur:
            cur.execute("SELECT amount_cents FROM budgets WHERE department_id = %s "
                        "AND level = 'dept'", (dept_id,))
            assert cur.fetchone()[0] == 1000   # 500 credits = $10.00
    finally:
        client.delete(f"/api/departments/{dept_id}", headers=alice)


def test_byok_prices_declared_in_credits(real_rate):
    """D-047-13: credits per million in, cents per million stored (4 decimals)."""
    from app.errors import ApiError
    from app.vault.connections import _validate_metadata

    base = {"base_url": "https://llm.example.test/v1"}
    stored = _validate_metadata("llm", {**base, "input_price_credits_per_m": 7,
                                        "output_price_credits_per_m": 6.75})
    assert stored == {**base, "input_price_cents_per_m": 14.0,
                      "output_price_cents_per_m": 13.5}
    for bad in ({"input_price_cents_per_m": 14}, {"output_price_credits_per_m": -1},
                {"input_price_credits_per_m": True}):
        with pytest.raises(ApiError) as exc:
            _validate_metadata("llm", {**base, **bad})
        assert exc.value.status_code == 422
    # Read back, the organization gets credits (the middleware's job).
    from app import credits
    assert credits.tenant_view({"metadata": stored})["metadata"] == {
        **base, "input_price_credits_per_m": 7.0, "output_price_credits_per_m": 6.75}


# --- D-047-07: catalog prices = what the organization pays -------------------
def test_catalog_prices_carry_the_margin(client, idp, admin_conn, real_rate):
    alice = bearer_headers(mint(client, idp, "alice"))
    with admin_conn.cursor() as cur:
        cur.execute("SELECT maas_margin_bps FROM tenants WHERE id = %s", (TENANT_A,))
        before = cur.fetchone()[0]
        cur.execute("UPDATE tenants SET maas_margin_bps = 1000 WHERE id = %s", (TENANT_A,))
    try:
        models = {m["model_name"]: m
                  for m in client.get("/api/models", headers=alice).json()["models"]}
        # glm-5.2: 140 ¢/M base × 1.10 = 154 ¢/M = 77 credits per million tokens.
        assert models["glm-5.2"]["input_price_credits_per_m"] == 77
        assert models["glm-5.2"]["output_price_credits_per_m"] == 242   # 440 × 1.1 / 2
        assert not _leaks(models["glm-5.2"])
    finally:
        with admin_conn.cursor() as cur:
            cur.execute("UPDATE tenants SET maas_margin_bps = %s WHERE id = %s",
                        (before, TENANT_A))


# --- AC 3: exports -----------------------------------------------------------
def test_exports_in_credits(client, idp, real_rate):
    alice = bearer_headers(mint(client, idp, "alice"))
    usage = client.get("/api/usage/export?level=users&period=today", headers=alice)
    assert usage.status_code == 200, usage.text
    header = usage.text.splitlines()[0]
    assert header.endswith(",credits,models"), header
    audit = client.get("/api/audit/events/export", headers=alice,
                       params={"format": "csv", "q": "budget"})
    assert audit.status_code == 200, audit.text
    columns = audit.text.splitlines()[0].split(",")
    assert "cost_credits" in columns and "cost_cents" not in columns
    for text in (header.lower(), audit.text.splitlines()[0].lower()):
        assert "usd" not in text and "cents" not in text and "margin" not in text


# --- AC 4: the provider keeps USD and sees the equivalence -------------------
def test_provider_sees_usd_and_credits(client, real_rate):
    resp = client.get("/api/admin/tenants", headers=PROVIDER)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["ai_credits"] == {
        "unit": "AI Credits", "credits_per_usd": 50.0,
        "usd_per_credit": 0.02, "usd_per_1000_credits": 20.0,
    }
    tenant = next(t for t in body["tenants"] if t["slug"] == "tenant-a")
    assert "org_budget_cents" in tenant                       # USD stays for the provider
    assert tenant["org_budget_credits"] == tenant["org_budget_cents"] / 2
    assert tenant["spent_credits_period"] == pytest.approx(
        tenant["spent_cents_period"] / 2, abs=1e-4)


# --- D-047-06 / D-047-14: text the organization reads ------------------------
def test_messages_speak_credits(real_rate):
    from app.governance.budgets import _credits_text
    from app.governance.notifications import _rendered_payload, activation_message

    assert _credits_text(2000) == "1,000 AI Credits"
    assert _credits_text(2) == "1 AI Credit"
    assert _credits_text(1) == "0.5 AI Credits"
    assert activation_message(25_000) == (
        "Your organization is now active. An initial budget of 25,000 AI Credits "
        "has been assigned.")
    legacy = {"message": "Your organization is now active. An initial budget of "
                         "USD 500.00 has been assigned.",
              "initial_budget_usd": 500.0, "activated_by": "provider"}
    rendered = _rendered_payload("tenant_activated", legacy)
    assert "25,000 AI Credits" in rendered["message"] and "USD" not in rendered["message"]
    assert legacy["message"].endswith("USD 500.00 has been assigned.")  # stored row untouched


def test_budget_validation_message_in_credits(client, idp, real_rate, tenant_a_budget_state):
    """An over-allocation error names credits, never cents or dollars."""
    alice = bearer_headers(mint(client, idp, "alice"))
    resp = client.put(f"/api/budgets/user/{USER_CAROL}",
                      json={"amount_credits": 10_000_000}, headers=alice)
    assert resp.status_code == 422, resp.text
    message = resp.json()["error"]["message"]
    assert "AI Credits" in message, message
    assert "cents" not in message and "USD" not in message and "$" not in message


# --- D-047-08: the signed bundle only carries credits ------------------------
def test_bundle_budget_in_credits(client, idp, real_rate):
    from app.config import get_settings
    from app.devices.tokens import issue_device_token

    tokens = mint(client, idp, "alice")
    headers = {**bearer_headers(tokens), "X-Device-Token": issue_device_token(
        get_settings(), device_id=DEVICE_ALICE, user_id=USER_ALICE, tenant_id=TENANT_A)}
    resp = client.get("/api/me/governance-bundle", headers=headers)
    assert resp.status_code == 200, resp.text
    payload = jwt.decode(resp.json()["bundle"], POLICY_JWS_PUBLIC_PEM,
                         algorithms=["RS256"], audience=DEVICE_ALICE)
    assert not _leaks(payload)
    me = client.get("/api/budgets/me", headers=bearer_headers(tokens)).json()
    assert payload["budget"]["org"]["remaining_credits"] == pytest.approx(
        me["organization"]["remaining_credits"], abs=1e-4)
