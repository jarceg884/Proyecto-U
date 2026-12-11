"""``/credits`` — the user's AI Credits usage as percentages (spec 050, D-050-06).

Claude-style: one bar per window the user is bound by (the monthly credits of
their seat, their budget, their department, their organization), with the
reset time in the user's local time and the pace ("Now: day 11 of 31"). Never
tokens nor USD — the platform only sends percentages and AI Credits.

``GET /api/me/device-usage`` with the device token (same auth as the
governance bundle). Hermes already has a built-in ``/usage`` (session tokens),
so the governed command is ``/credits``.
"""
from __future__ import annotations

import json
import ssl
import urllib.error
import urllib.request
from datetime import datetime
from typing import Any

from . import bundle_client

_BAR_WIDTH = 28
_TIMEOUT = 15.0


def fetch_usage(device: dict[str, str]) -> dict[str, Any]:
    req = urllib.request.Request(
        f"{bundle_client.api_base()}/api/me/device-usage",
        headers={
            "Authorization": f"Bearer {device['token']}",
            "X-Device-Token": device["token"],
        },
    )
    context = ssl.create_default_context()
    with urllib.request.urlopen(req, timeout=_TIMEOUT, context=context) as resp:
        return json.loads(resp.read() or b"{}")


def _bar(pct: float) -> str:
    filled = round(min(max(pct, 0.0), 100.0) / 100 * _BAR_WIDTH)
    return "█" * filled + "░" * (_BAR_WIDTH - filled)


def _local(iso: str) -> str:
    try:
        moment = datetime.fromisoformat(iso).astimezone()
    except ValueError:
        return iso
    return moment.strftime("%b %d, %H:%M").replace(" 0", " ")


def render(usage: dict[str, Any]) -> str:
    plan = usage.get("plan") or {}
    title = "Your usage" + (f" — {plan['name']}" if plan.get("name") else "")
    lines = [title, usage.get("headline") or "", ""]
    windows = usage.get("windows") or []
    if not windows:
        lines.append("No credit limit applies to you this period.")
    for window in windows:
        pct = window.get("used_pct")
        label = str(window.get("label") or window.get("key") or "")
        if pct is None:
            lines.append(f"{label:<24} no limit")
            continue
        lines.append(f"{label:<24} {_bar(float(pct))} {float(pct):>5.0f}%")
        detail = f"Resets {_local(str(window.get('resets_at') or ''))}"
        if window.get("elapsed_label"):
            detail += f"  ·  Now: {window['elapsed_label']}"
        lines.append(f"{'':<24} {detail}")
    return "\n".join(lines).rstrip() + "\n"


def cmd_credits(raw_args: str = "") -> str:
    device = bundle_client.load_device_token()
    if not device:
        return ("This Hermes is not enrolled in a Trust Agent organization yet — "
                "your usage appears here once it is.\n")
    try:
        return render(fetch_usage(device))
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            return ("Your device session is being renewed; try again in a moment.\n")
        return f"Trust Agent could not read your usage (HTTP {exc.code}).\n"
    except (urllib.error.URLError, OSError, ValueError):
        return "Trust Agent is unreachable right now; your usage will show when it is back.\n"


def register(ctx) -> None:
    ctx.register_command(
        "credits",
        cmd_credits,
        description="Show your AI Credits usage as percentages, with resets and pace.",
        args_hint="",
    )
