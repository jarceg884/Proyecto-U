"""Spec 050 (D-050-06) — the desktop's ``/credits``: the governed Hermes reads
the user's usage as percentages from the REAL control plane (uvicorn on an
ephemeral port, same harness as the governance bundle) with its device token.
"""
import importlib

import httpx

from test_governance_bundle import (  # noqa: F401 - pytest fixtures
    _issue_device_token,
    _plugin_env,
    _write_device_token,
    pinned_pubkey_file,
    real_api,
    tag,
)


def test_ac050_07_desktop_credits_command(tag, real_api, tmp_path, monkeypatch,
                                          pinned_pubkey_file):
    trust = _plugin_env(monkeypatch, tmp_path, real_api, pinned_pubkey_file)
    usage = importlib.import_module(f"{tag.__name__}.usage")

    # Not enrolled yet: a clear message, no traceback, no network.
    assert "not enrolled" in usage.cmd_credits("")

    _write_device_token(trust)
    token = _issue_device_token()
    raw = httpx.get(f"{real_api}/api/me/device-usage", timeout=15, headers={
        "Authorization": f"Bearer {token}", "X-Device-Token": token})
    assert raw.status_code == 200, raw.text
    body = raw.json()
    assert body["windows"], body
    text = raw.text
    for forbidden in ("_cents", "tokens_in", "tokens_out", "_usd"):
        assert forbidden not in text
    assert all("used_credits" in w and "used_pct" in w for w in body["windows"])

    rendered = usage.cmd_credits("")
    assert rendered.startswith("Your usage"), rendered
    assert "%" in rendered and "Resets " in rendered and "Now: day " in rendered
    assert "█" in rendered or "░" in rendered

    # Without the device token header the endpoint refuses.
    assert httpx.get(f"{real_api}/api/me/device-usage", timeout=15, headers={
        "Authorization": f"Bearer {token}"}).status_code in (401, 403)

    # Control plane down: a calm message (the desktop keeps working).
    monkeypatch.setenv("TRUST_AGENT_API", "http://127.0.0.1:1")
    assert "unreachable" in usage.cmd_credits("")
