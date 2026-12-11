"""Spec 048 (D-048-11) — native price sources.

The prices the vendors PUBLISH are fetched automatically, nobody types them:
  - Huawei Cloud MaaS: the official billing page (Huawei exposes no pricing
    API). Parsed here from a REAL snapshot of that page
    (``fixtures/huawei-maas-billing.html``, "Updated on 2026-12-01"); the
    live evidence runs against the real URL.
  - OpenAI / DeepSeek / …: LiteLLM's price catalog (JSON). A synthetic
    catalog with the real schema stands in for it (declared double,
    D-GOV-15, same pattern as the upstream doubles of spec 032/036).
No network here: each test injects its fetcher (conftest disables the real
URLs for the whole suite).

Acceptance criteria:
  - AC-048-11a: the billing page parses to its published prices, worst case
    per model (peak period).
  - AC-048-11b: a page without prices or a broken catalog is rejected, the
    error is recorded and the last good copy stays (never an invented price).
  - AC-048-11c: a provider is priced from ITS vendor's source (MaaS → billing
    page, OpenAI/DeepSeek → LiteLLM catalog; never another vendor's price) and
    the catalog records where each price came from.
  - AC-048-11d: a vendor price change re-prices the catalog and rebuilds the
    routes that carry their own price — "Refresh prices" and the automatic
    leg (only when due).
  - AC-048-11e: the cost map served to LiteLLM carries the fetched prices.
"""
import json
from pathlib import Path

import httpx
import psycopg
import pytest

from conftest import ADMIN_DSN, TEST_DB, bearer_headers, mint
from test_model_providers import BASE, PROVIDER, _create, _detail, lab  # noqa: F401

FIXTURE = Path(__file__).parent / "fixtures" / "huawei-maas-billing.html"
URLS = {"huawei": "https://huawei.test/billing.html",
        "litellm": "https://litellm.test/prices.json"}


def _admin():
    return psycopg.connect(ADMIN_DSN.format(db=TEST_DB))


def _clear_sources() -> None:
    from app.models import price_catalog

    with _admin() as conn, conn.cursor() as cur:
        cur.execute("DELETE FROM catalog.price_sources")
        conn.commit()
    price_catalog.invalidate()


@pytest.fixture()
def engine(client):
    from app.config import get_settings
    from app.db import build_engine

    _clear_sources()
    eng = build_engine(get_settings())
    yield eng
    eng.dispose()
    _clear_sources()


def _catalog(extra: dict) -> bytes:
    """LiteLLM price catalog (real schema) with 1,000 filler entries — the
    parser refuses a catalog that small, as a truncated download."""
    data: dict = {"sample_spec": {"input_cost_per_token": 0}}
    for i in range(1000):
        data[f"filler-model-{i}"] = {
            "input_cost_per_token": 1e-7, "output_cost_per_token": 2e-7,
            "litellm_provider": "openai", "mode": "chat",
        }
    data.update(extra)
    return json.dumps(data).encode()


def _fetcher(huawei: bytes | None, litellm: bytes | None):
    def fetch(url: str) -> bytes:
        body = huawei if "huawei" in url else litellm
        if body is None:
            raise httpx.ConnectError("unreachable")
        return body
    return fetch


def _price_row(model_name: str) -> dict:
    with _admin() as conn, conn.cursor() as cur:
        cur.execute(
            "SELECT input_price_cents_per_m, output_price_cents_per_m, "
            "cache_read_price_cents_per_m, price_source, gateway_model_id "
            "FROM catalog.model_catalog WHERE source = 'central' "
            "AND model_name = %s", (model_name,),
        )
        row = cur.fetchone()
    assert row is not None, f"no central row {model_name}"
    num = (lambda v: float(v) if v is not None else None)
    return {"input": num(row[0]), "output": num(row[1]), "cache_read": num(row[2]),
            "source": row[3], "route": row[4]}


# ---------------------------------------------------------------------------
# AC-048-11a / 11b — parsing and storage
# ---------------------------------------------------------------------------

def test_ac048_11a_huawei_billing_page_parses():
    from app.models import price_catalog

    parsed = price_catalog.parse_huawei_billing(FIXTURE.read_text(encoding="utf-8"))
    assert parsed["updated_on"] == "2026-12-01"
    models = parsed["models"]
    assert set(models) == {"glm-5.3", "deepseek-v4.1-flash-1017"}
    glm = models["glm-5.3"]
    assert (glm["input"], glm["output"], glm["cache_read"]) == (1.4, 4.4, 0.26)
    # Peak/off-peak pricing: the platform bills the worst case (Period 1).
    ds = models["deepseek-v4.1-flash-1017"]
    assert (ds["input"], ds["output"], ds["cache_read"]) == (0.3, 1.2, 0.006)
    with pytest.raises(ValueError):
        price_catalog.parse_huawei_billing(
            "<html><table><tr><th>Model Name</th></tr></table></html>"
        )


def test_ac048_11b_litellm_catalog_validation():
    from app.models import price_catalog

    raw = _catalog({"absurd": {"input_cost_per_token": 5.0,
                               "output_cost_per_token": 1.0,
                               "litellm_provider": "openai", "mode": "chat"}})
    parsed = price_catalog.parse_litellm_catalog(raw)
    assert "absurd" not in parsed and "sample_spec" not in parsed
    assert len(parsed) == 1000
    for broken in (b"[]", json.dumps({"only": {}}).encode()):
        with pytest.raises(ValueError):
            price_catalog.parse_litellm_catalog(broken)


def test_ac048_11b_refresh_stores_and_keeps_last_good_copy(engine):
    from app.models import huawei_pricing, price_catalog

    good = _fetcher(FIXTURE.read_bytes(), _catalog({}))
    report = price_catalog.refresh(engine, force=True, urls=URLS, fetch=good)
    assert report["changed"] is True
    assert report["sources"]["huawei"] == {"ok": True, "changed": True,
                                           "entries": 2, "updated_on": "2026-12-01"}
    assert report["sources"]["litellm"]["ok"] is True
    # Same content → nothing changes; not forced and not due → not fetched.
    assert price_catalog.refresh(engine, force=True, urls=URLS,
                                 fetch=good)["changed"] is False
    calls: list[str] = []
    lazy = price_catalog.refresh(engine, urls=URLS,
                                 fetch=lambda url: calls.append(url) or b"")
    assert calls == [] and lazy["sources"]["huawei"]["skipped"] == "fresh"

    # The page changes shape and the catalog is unreachable: both errors are
    # recorded, the last good copy stays.
    broken = _fetcher(b"<html>Under maintenance</html>", None)
    bad = price_catalog.refresh(engine, force=True, urls=URLS, fetch=broken)
    assert bad["sources"]["huawei"]["ok"] is False
    assert "no text-generation prices" in bad["sources"]["huawei"]["error"]
    assert bad["sources"]["litellm"] == {"ok": False,
                                         "error": "ConnectError: unreachable"}
    models, updated_on = price_catalog.live_huawei(fresh=True)
    assert updated_on == "2026-12-01" and "glm-5.3" in models
    status = {s["source"]: s for s in price_catalog.status(engine)}
    assert status["huawei"]["entries"] == 2 and status["huawei"]["error"]
    assert status["huawei"]["updated_on"] == "2026-12-01"

    # The published price comes from the fetched page: DeepSeek's cache hit
    # is $0.006 / M there (the bundled table still said $0.03).
    price = huawei_pricing.published_price("deepseek-v4.1-flash-1017", "huawei-maas")
    assert price is not None
    assert price["source"] == "huawei" and price["cache_read"] == pytest.approx(0.6)
    assert price["input"] == pytest.approx(30) and price["output"] == pytest.approx(120)


# ---------------------------------------------------------------------------
# AC-048-11c — each provider priced from its own vendor
# ---------------------------------------------------------------------------

def test_ac048_11c_each_provider_priced_by_its_vendor(client, engine, lab,
                                                     litellm_fake):
    from app.models import price_catalog

    gpt, ds, mx = lab.model("gpt"), lab.model("ds"), lab.model("mx")
    catalog = _catalog({
        gpt: {"input_cost_per_token": 2.5e-6, "output_cost_per_token": 1e-5,
              "cache_read_input_token_cost": 1.25e-6, "max_input_tokens": 128000,
              "litellm_provider": "openai", "mode": "chat"},
        f"deepseek/{ds}": {"input_cost_per_token": 2.8e-7,
                           "output_cost_per_token": 4.2e-7,
                           "litellm_provider": "deepseek", "mode": "chat"},
        mx: {"input_cost_per_token": 1e-6, "output_cost_per_token": 3e-6,
             "litellm_provider": "mistral", "mode": "chat"},
    })
    price_catalog.refresh(engine, force=True, urls=URLS,
                          fetch=_fetcher(FIXTURE.read_bytes(), catalog))

    # OpenAI: priced from the catalog with no operator input; its route relies
    # on the served cost map (cache-hit pricing included). A model only another
    # vendor prices gets no price (never a Mistral price on an OpenAI API).
    body = _create(client, lab.upstream("gpt", "mx"), name=lab.name("openai"),
                   preset="openai").json()
    assert body["sync"]["ok"] is True, body["sync"]
    row = _price_row(gpt)
    assert (row["input"], row["output"], row["cache_read"]) == (250, 1000, 125)
    assert row["source"] == "litellm"
    assert "input_cost_per_token" not in litellm_fake.models[gpt]["litellm_params"]
    other = _price_row(mx)
    assert other["input"] is None and other["source"] is None
    detail = _detail(client, body["id"])
    by_name = {m["model_name"]: m for m in detail["models"]}
    assert by_name[gpt]["price_source"] == "litellm"
    assert by_name[mx]["price_source"] is None
    assert {s["source"] for s in detail["price_sources"]} == {
        "huawei", "models_dev", "litellm"}

    # DeepSeek: its vendor's entry (deepseek/<id>); the route carries the
    # price itself (the served cost map keys it under DeepSeek, not openai/).
    body = _create(client, lab.upstream("ds"), name=lab.name("deepseek"),
                   preset="deepseek").json()
    row = _price_row(ds)
    assert (row["input"], row["output"], row["source"]) == (28, 42, "litellm")
    params = litellm_fake.models[ds]["litellm_params"]
    assert params["input_cost_per_token"] == pytest.approx(2.8e-7)
    assert params["output_cost_per_token"] == pytest.approx(4.2e-7)

    # Huawei MaaS never takes a LiteLLM price, even for an id LiteLLM knows.
    name = lab.name("maas")
    _create(client, lab.upstream("gpt"), name=name, preset="huawei-maas")
    namespaced = _price_row(f"{name}/{gpt}")  # D-048-02: gpt is taken
    assert namespaced["input"] is None and namespaced["source"] is None

    # The listing tells the operator where the prices come from.
    listing = client.get(BASE, headers=PROVIDER).json()
    sources = {s["source"]: s for s in listing["price_sources"]}
    assert sources["huawei"]["entries"] == 2
    assert sources["huawei"]["updated_on"] == "2026-12-01"
    assert sources["litellm"]["entries"] == 1003  # 1,000 fillers + 3 models


# ---------------------------------------------------------------------------
# AC-048-11d — a price change re-prices the catalog and the routes
# ---------------------------------------------------------------------------

def test_ac048_11d_refresh_prices_reprices_catalog_and_routes(
    client, engine, lab, litellm_fake, monkeypatch,
):
    from app.models import price_catalog

    ds = lab.model("ds")

    def catalog(cin: float, cout: float) -> bytes:
        return _catalog({f"deepseek/{ds}": {
            "input_cost_per_token": cin, "output_cost_per_token": cout,
            "litellm_provider": "deepseek", "mode": "chat"}})

    price_catalog.refresh(engine, force=True, urls=URLS,
                          fetch=_fetcher(None, catalog(2.8e-7, 4.2e-7)))
    pid = _create(client, lab.upstream("ds"), name=lab.name("deepseek"),
                  preset="deepseek").json()["id"]
    old_route = litellm_fake.models[ds]["model_id"]

    # DeepSeek doubles its price. "Refresh prices" fetches it now.
    monkeypatch.setattr(price_catalog, "source_urls",
                        lambda: {"huawei": "", "litellm": URLS["litellm"]})
    monkeypatch.setattr(price_catalog, "_http_get",
                        lambda url: catalog(5.6e-7, 8.4e-7))
    resp = client.post(f"{BASE}/prices/refresh", headers=PROVIDER)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["changed"] is True
    assert body["sources"]["huawei"] == {"ok": None, "skipped": "disabled"}
    assert body["sources"]["litellm"]["ok"] is True
    mine = next(p for p in body["providers"] if p["provider_id"] == pid)
    assert mine["ok"] is True and mine["repriced"] == [ds]
    row = _price_row(ds)
    assert (row["input"], row["output"]) == (56, 84)
    route = litellm_fake.models[ds]
    assert route["model_id"] != old_route and row["route"] == route["model_id"]
    assert route["litellm_params"]["input_cost_per_token"] == pytest.approx(5.6e-7)

    # Audited, sources summarized (never a payload).
    with _admin() as conn, conn.cursor() as cur:
        cur.execute("SELECT payload FROM ops.provider_audit "
                    "WHERE action = 'prices.refreshed' ORDER BY ts DESC LIMIT 1")
        audit = cur.fetchone()[0]
    assert audit["changed"] is True and audit["trigger"] == "operator"
    assert len(json.dumps(audit)) < 5000

    # Same prices again: nothing re-priced, no provider re-synced.
    again = client.post(f"{BASE}/prices/refresh", headers=PROVIDER).json()
    assert again["changed"] is False and again["providers"] == []


def test_ac048_11d_automatic_leg_fetches_only_when_due(engine, monkeypatch):
    from app.jobs.worker import refresh_platform_prices
    from app.models import price_catalog

    calls: list[str] = []
    monkeypatch.setattr(price_catalog, "source_urls",
                        lambda: {"huawei": URLS["huawei"], "litellm": ""})
    monkeypatch.setattr(price_catalog, "_http_get",
                        lambda url: calls.append(url) or FIXTURE.read_bytes())
    first = refresh_platform_prices(engine)
    assert first["sources"]["huawei"]["ok"] is True and first["changed"] is True
    second = refresh_platform_prices(engine)
    assert second["sources"]["huawei"] == {"ok": None, "skipped": "fresh"}
    assert calls == [URLS["huawei"]]


# ---------------------------------------------------------------------------
# AC-048-11e — the cost map served to LiteLLM
# ---------------------------------------------------------------------------

def test_ac048_11e_served_cost_map_carries_fetched_prices(client, engine):
    from app.models import price_catalog

    bundled = client.get("/api/models/cost-map").json()
    assert bundled["deepseek-v4.1-flash-1017"]["cache_read_input_token_cost"] \
        == pytest.approx(0.03e-6)  # the bundled floor until a fetch
    price_catalog.refresh(
        engine, force=True, urls=URLS,
        fetch=_fetcher(FIXTURE.read_bytes(), _catalog({"t-served-gpt": {
            "input_cost_per_token": 2.5e-6, "output_cost_per_token": 1e-5,
            "litellm_provider": "openai", "mode": "chat"}})),
    )
    served = client.get("/api/models/cost-map").json()
    assert served["deepseek-v4.1-flash-1017"]["cache_read_input_token_cost"] \
        == pytest.approx(0.006e-6)
    assert served["glm-5.3"]["input_cost_per_token"] == pytest.approx(1.4e-6)
    assert served["t-served-gpt"]["input_cost_per_token"] == pytest.approx(2.5e-6)
    assert len(served) >= 1000


def test_ac048_11f_organization_cannot_trigger_price_sync(client, idp):
    """Prices are the platform's: the old org button (POST /api/models/pricing/sync)
    answers 410 and reloads nothing."""
    alice = mint(client, idp, "alice")  # org admin with models.approve
    resp = client.post("/api/models/pricing/sync", headers=bearer_headers(alice))
    assert resp.status_code == 410, resp.text
    assert "refresh automatically" in resp.json()["error"]["message"]
