"""Spec 049 — every Hermes Agent provider, cache prices and MaaS time-of-day
pricing.

Declared doubles (D-GOV-15, same pattern as spec 032/036/048):
  - ``FakeOpenAIUpstream`` (test_dynamic_discovery) and ``FakeAnthropicUpstream``
    (here): real HTTP servers with the documented model-list contracts —
    OpenAI ``GET /v1/models`` + bearer, Anthropic ``GET /v1/models`` +
    ``x-api-key``/``anthropic-version``.
  - ``litellm_fake`` (conftest): the gateway's /model/new keeps
    ``litellm_params`` and ``model_info`` as received.
  - models.dev: a synthetic catalog with models.dev's real schema; Huawei: the
    REAL snapshot of the billing page (``fixtures/huawei-maas-billing.html``).
The live evidence (a Period-2 MaaS call billed at the off-peak rates) runs
against the deployed gateway, not here.

Acceptance criteria:
  - AC-049-01: the catalog is Hermes Agent's registry + Huawei Cloud MaaS;
    registrable presets can be created, the others are refused with a reason.
  - AC-049-02: an Anthropic-protocol provider is listed with x-api-key and
    routed as ``anthropic/<id>`` on ``…/v1/messages``.
  - AC-049-03: models.dev prices a non-MaaS model from ITS vendor's entry,
    cache read + write and context tiers included, and the route carries them.
  - AC-049-04: the billing page yields both periods (hours + timezone) and
    context tiers; without a period definition no schedule is invented.
  - AC-049-05: a MaaS route carries ``off_peak_pricing`` in UTC hours (and the
    served cost map too).
  - AC-049-06: organizations read the schedule and cache write in AI Credits.
"""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from conftest import bearer_headers, mint
from test_dynamic_discovery import FakeOpenAIUpstream, UPSTREAM_SECRET
from test_model_providers import BASE, PROVIDER, _create, _detail, lab  # noqa: F401
from test_price_sources import URLS, _clear_sources, engine  # noqa: F401

FIXTURE = Path(__file__).parent / "fixtures" / "huawei-maas-billing.html"
HERMES = Path(__file__).parent.parent / "app" / "models" / "hermes_providers.json"


class FakeAnthropicUpstream:
    """DECLARED TEST DOUBLE: real HTTP server with Anthropic's documented
    ``GET /v1/models`` contract (``x-api-key`` + ``anthropic-version``)."""

    def __init__(self, models: list[str], secret: str = UPSTREAM_SECRET):
        self.models, self.secret, self.paths = list(models), secret, []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                outer.paths.append(self.path)
                if (self.headers.get("x-api-key") != outer.secret
                        or not self.headers.get("anthropic-version")):
                    return self._json(401, {"type": "error"})
                if self.path.split("?")[0] == "/v1/models":
                    return self._json(200, {"data": [
                        {"id": m, "type": "model"} for m in outer.models],
                        "has_more": False})
                return self._json(404, {"type": "error"})

            def _json(self, status, body):
                payload = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args):
                pass

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base_url = f"http://127.0.0.1:{self._server.server_address[1]}"
        threading.Thread(target=self._server.serve_forever, daemon=True).start()

    def shutdown(self):
        self._server.shutdown()


def _models_dev(extra: dict[str, dict]) -> bytes:
    """models.dev (real schema) with enough known vendors/models to pass the
    truncation guard, plus ``extra`` = {provider_id: {model_id: model}}."""
    data: dict = {}
    for pid in ("openai", "deepseek", "google", "xai", "openrouter", "anthropic"):
        data[pid] = {"id": pid, "name": pid, "models": {
            f"filler-{pid}-{i}": {"id": f"filler-{pid}-{i}",
                                  "cost": {"input": 1, "output": 2},
                                  "limit": {"context": 8000, "output": 1000}}
            for i in range(12)
        }}
    for pid, models in extra.items():
        data.setdefault(pid, {"id": pid, "name": pid, "models": {}})
        data[pid]["models"].update(models)
    return json.dumps(data).encode()


def _row(model_name: str) -> dict:
    from test_price_sources import _admin

    with _admin() as conn, conn.cursor() as cur:
        cur.execute(
            "SELECT input_price_cents_per_m, output_price_cents_per_m, "
            "cache_read_price_cents_per_m, cache_write_price_cents_per_m, "
            "price_source, price_schedule FROM catalog.model_catalog "
            "WHERE source = 'central' AND model_name = %s", (model_name,))
        row = cur.fetchone()
    assert row is not None, model_name
    num = (lambda v: float(v) if v is not None else None)
    return {"input": num(row[0]), "output": num(row[1]), "cache_read": num(row[2]),
            "cache_write": num(row[3]), "source": row[4], "schedule": row[5]}


# ---------------------------------------------------------------- AC-049-01

def test_ac049_01_catalog_is_the_hermes_registry_plus_maas():
    from app.models import provider_catalog

    hermes = [p for p in json.loads(HERMES.read_text())["providers"] if not p["hidden"]]
    presets = provider_catalog.presets()
    ids = [p["id"] for p in presets]
    assert len(ids) == len(set(ids)) == len(hermes) + 1
    assert provider_catalog.hermes_meta()["providers"] == len(hermes)
    # Every Hermes provider is there (legacy ids kept for openai-api/custom).
    expected = {provider_catalog.LEGACY_IDS.get(p["id"], p["id"]) for p in hermes}
    assert expected | {"huawei-maas"} == set(ids)
    by_id = {p["id"]: p for p in presets}
    assert presets[0]["id"] == "huawei-maas" and by_id["huawei-maas"]["hermes"] is False
    assert by_id["huawei-maas"]["time_of_day_pricing"] is True
    for pid in ("bedrock", "vertex"):
        assert by_id[pid]["group"] == "cloud" and by_id[pid]["available"] is False
    assert by_id["openai-codex"]["group"] == "sign_in"
    assert by_id["openai-codex"]["unavailable_reason"]
    assert by_id["anthropic"]["protocol"] == "anthropic"
    assert by_id["openai"]["hermes_id"] == "openai-api"
    assert by_id["openai-compatible"]["base_url_editable"] is True
    assert by_id["gemini"]["base_url"].endswith("/v1beta/openai")
    for preset in presets:
        assert preset["available"] == (preset["protocol"] is not None)
        assert preset["available"] == (preset["unavailable_reason"] is None)
    # URLs per protocol: version paths kept, Anthropic on /v1/messages.
    assert provider_catalog.models_list_url(
        "https://api.z.ai/api/paas/v4", "zai") == "https://api.z.ai/api/paas/v4/models"
    assert provider_catalog.route_api_base("https://h.test", "openai-compatible") \
        == "https://h.test/v1"
    assert provider_catalog.route_api_base(
        "https://api.minimax.io/anthropic", "minimax") \
        == "https://api.minimax.io/anthropic/v1/messages"
    assert provider_catalog.route_model("claude-x", "anthropic") == "anthropic/claude-x"


def test_ac049_01_list_serves_presets_and_refuses_unavailable(client, lab):
    listing = client.get(BASE, headers=PROVIDER).json()
    assert {p["id"] for p in listing["presets"]} >= {"huawei-maas", "anthropic", "openai"}
    assert listing["hermes_catalog"]["providers"] >= 1
    assert {s["source"] for s in listing["price_sources"]} == {
        "huawei", "models_dev", "litellm"}
    upstream = lab.upstream("a")
    for preset, code in (("bedrock", 422), ("openai-codex", 422), ("nope", 422)):
        resp = _create(client, upstream, name=lab.name(preset.replace("-", "")),
                       preset=preset)
        assert resp.status_code == code, resp.text
    refused = _create(client, upstream, name=lab.name("b"), preset="bedrock").json()
    assert "cloud credentials" in refused["error"]["message"]


# ---------------------------------------------------------------- AC-049-02

def test_ac049_02_anthropic_protocol_provider(client, lab, litellm_fake):
    model = lab.model("claude")
    upstream = FakeAnthropicUpstream([model])
    try:
        probe = client.post(f"{BASE}/test", headers=PROVIDER, json={
            "base_url": upstream.base_url, "api_key": UPSTREAM_SECRET,
            "preset": "anthropic"}).json()
        assert probe["ok"] is True and probe["models"] == [model]
        assert upstream.paths[-1] == "/v1/models?limit=1000"
        body = _create(client, upstream, name=lab.name("anthropic"),
                       preset="anthropic").json()
        assert body["sync"]["ok"] is True, body["sync"]
        route = litellm_fake.models[model]["litellm_params"]
        assert route["model"] == f"anthropic/{model}"
        assert route["api_base"] == f"{upstream.base_url}/v1/messages"
    finally:
        upstream.shutdown()


# ---------------------------------------------------------------- AC-049-03

def test_ac049_03_models_dev_prices_with_cache_and_tiers(client, engine, lab,
                                                         litellm_fake):
    from app.models import price_catalog

    model = lab.model("sonnet")
    catalog = _models_dev({"anthropic": {model: {
        "id": model,
        "cost": {"input": 3, "output": 15, "cache_read": 0.3, "cache_write": 3.75,
                 "tiers": [{"input": 6, "output": 22.5, "cache_read": 0.6,
                            "cache_write": 7.5,
                            "tier": {"type": "context", "size": 200000}}]},
        "limit": {"context": 1000000, "output": 64000},
    }}})
    report = price_catalog.refresh(
        engine, force=True, urls={"huawei": "", "litellm": "",
                                  "models_dev": "https://models.test/api.json"},
        fetch=lambda url: catalog)
    assert report["sources"]["models_dev"]["ok"] is True, report

    upstream = FakeAnthropicUpstream([model])
    try:
        body = _create(client, upstream, name=lab.name("anth"), preset="anthropic").json()
        assert body["sync"]["ok"] is True, body["sync"]
    finally:
        upstream.shutdown()
    row = _row(model)
    assert (row["input"], row["output"], row["cache_read"], row["cache_write"]) \
        == (300, 1500, 30, 375)
    assert row["source"] == "models_dev"
    assert [(r["min_tokens"], r["max_tokens"]) for r in row["schedule"]["rates"]] \
        == [(0, 200000), (200000, None)]
    params = litellm_fake.models[model]["litellm_params"]
    assert params["cache_read_input_token_cost"] == pytest.approx(0.3e-6)
    assert params["cache_creation_input_token_cost"] == pytest.approx(3.75e-6)
    assert [t["range"][0] for t in params["tiered_pricing"]] == [0, 200000]
    assert params["tiered_pricing"][1]["input_cost_per_token"] == pytest.approx(6e-6)
    detail = _detail(client, body["id"])
    mine = next(m for m in detail["models"] if m["model_name"] == model)
    assert mine["cache_write_price_cents_per_m"] == 375
    assert mine["price_schedule"]["rates"][1]["input_cents_per_m"] == 600


# ---------------------------------------------------------------- AC-049-04

def test_ac049_04_billing_page_periods_and_tiers():
    from app.models import price_catalog

    parsed = price_catalog.parse_huawei_billing(FIXTURE.read_text(encoding="utf-8"))
    assert parsed["warnings"] == []
    assert "schedule" not in parsed["models"]["glm-5.3"]  # one price all day
    ds = parsed["models"]["deepseek-v4.1-flash-1017"]
    assert (ds["input"], ds["output"], ds["cache_read"]) == (0.3, 1.2, 0.006)
    schedule = ds["schedule"]
    assert (schedule["timezone"], schedule["utc_offset_minutes"]) == ("Asia/Shanghai", 480)
    assert schedule["timezone_label"] == "Beijing Time (GMT+8)"
    assert [(p["key"], p["start"], p["end"], p["off_peak"]) for p in schedule["periods"]] \
        == [("period_1", "08:00", "21:00", False), ("period_2", "21:00", "08:00", True)]
    rates = {r["period"]: (r["input"], r["output"], r["cache_read"])
             for r in schedule["rates"]}
    assert rates == {"period_1": (0.3, 1.2, 0.006), "period_2": (0.15, 0.6, 0.003)}

    # Without the period definition the page's periods are not guessed.
    html = FIXTURE.read_text(encoding="utf-8").replace("Beijing Time (GMT+8)", "local time")
    blind = price_catalog.parse_huawei_billing(html)
    assert "schedule" not in blind["models"]["deepseek-v4.1-flash-1017"]
    assert blind["models"]["deepseek-v4.1-flash-1017"]["input"] == 0.3  # worst case
    assert blind["warnings"]

    # Context tiers ("Tokens per Request").
    tiered = price_catalog.parse_huawei_billing(
        "<p>Updated on 2026-12-01</p><table><thead><tr>"
        "<th rowspan='2'>Model Name</th><th rowspan='2'>Tokens per Request</th>"
        "<th colspan='3'>Unit Price (USD/1 Million Tokens)</th></tr>"
        "<tr><th>Input (Cache Hit)</th><th>Input</th><th>Output</th></tr>"
        "</thead><tbody>"
        "<tr><td rowspan='2'>GLM-5.1</td><td>0 &lt; Tokens &le; 32K</td><td>0.2</td>"
        "<td>0.9</td><td>3.6</td></tr>"
        "<tr><td>32K &lt; Tokens &le; 198K</td><td>0.3</td><td>1.2</td><td>4.2</td></tr>"
        "</tbody></table>")
    glm = tiered["models"]["glm-5.1"]
    assert [(r["min_tokens"], r["max_tokens"]) for r in glm["schedule"]["rates"]] \
        == [(0, 32000), (32000, 198000)]
    assert glm["schedule"]["periods"] == []
    assert price_catalog._tier_bounds("-") is None
    assert price_catalog._tier_bounds("Tokens > 128K") == (128000, None)


# ---------------------------------------------------------------- AC-049-05

def test_ac049_05_maas_route_and_cost_map_carry_off_peak(client, engine, lab,
                                                         litellm_fake, monkeypatch):
    from app.models import huawei_pricing, price_catalog

    price_catalog.refresh(engine, force=True,
                          urls={"huawei": URLS["huawei"], "litellm": "",
                                "models_dev": ""},
                          fetch=lambda url: FIXTURE.read_bytes())
    price = huawei_pricing.published_price("deepseek-v4.1-flash-1017", "huawei-maas")
    off_peak = price["gateway"]["off_peak_pricing"]
    # Period 2 = 21:00–07:59 Beijing Time = 13:00–23:59 UTC.
    assert off_peak["hours_utc"] == ["13:00-00:00"]
    assert off_peak["input_cost_per_token"] == pytest.approx(0.15e-6)
    assert off_peak["output_cost_per_token"] == pytest.approx(0.6e-6)
    assert off_peak["cache_read_input_token_cost"] == pytest.approx(0.003e-6)
    assert price["input"] == pytest.approx(30)  # the standard (peak) rate
    served = client.get("/api/models/cost-map").json()
    assert served["deepseek-v4.1-flash-1017"]["off_peak_pricing"]["hours_utc"] \
        == ["13:00-00:00"]

    # A MaaS model of a registered provider: its route carries the block.
    model = lab.model("ds")
    rows = huawei_pricing._huawei_rows()
    monkeypatch.setattr(huawei_pricing, "_huawei_rows", lambda: {
        **rows, model: rows["deepseek-v4.1-flash-1017"]})
    body = _create(client, lab.upstream("ds"), name=lab.name("maas"),
                   preset="huawei-maas").json()
    assert body["sync"]["ok"] is True, body["sync"]
    route = litellm_fake.models[model]
    assert route["model_info"]["off_peak_pricing"]["hours_utc"] == ["13:00-00:00"]
    assert route["litellm_params"]["cache_read_input_token_cost"] \
        == pytest.approx(0.006e-6)
    assert _row(model)["schedule"]["periods"][1]["off_peak"] is True


# ---------------------------------------------------------------- AC-049-06

def test_ac049_06_organization_reads_schedule_in_credits(client, idp, engine, lab,
                                                         monkeypatch):
    from app.models import huawei_pricing, price_catalog

    price_catalog.refresh(engine, force=True,
                          urls={"huawei": URLS["huawei"], "litellm": "",
                                "models_dev": ""},
                          fetch=lambda url: FIXTURE.read_bytes())
    model = lab.model("ds")
    rows = huawei_pricing._huawei_rows()
    monkeypatch.setattr(huawei_pricing, "_huawei_rows", lambda: {
        **rows, model: rows["deepseek-v4.1-flash-1017"]})
    _create(client, lab.upstream("ds"), name=lab.name("maas"), preset="huawei-maas")
    alice = mint(client, idp, "alice")
    models = {m["model_name"]: m for m in client.get(
        "/api/models", headers=bearer_headers(alice)).json()["models"]}
    mine = models[model]
    assert "cache_write_price_credits_per_m" in mine
    schedule = mine["price_schedule"]
    assert schedule["timezone"] == "Asia/Shanghai"
    assert [p["off_peak"] for p in schedule["periods"]] == [False, True]
    text = json.dumps(schedule)
    assert "_cents" not in text and "input_credits_per_m" in text
