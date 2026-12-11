"""Export the model providers Hermes Agent integrates with (spec 048, D-048-12).

Runs INSIDE a Hermes Agent checkout with its own interpreter and an isolated
HOME/HERMES_HOME (never a real profile), loads Hermes' provider registry the
way Hermes does (``providers.list_providers()`` = bundled model-provider
plugins + the auth registry) and writes the platform's preset table:

    HOME=$(mktemp -d) HERMES_HOME=$HOME/.hermes \\
      /usr/local/lib/hermes-agent/venv/bin/python \\
      platform/scripts/export_hermes_providers.py /usr/local/lib/hermes-agent \\
      > platform/app/models/hermes_providers.json

Only public, non-secret metadata is exported (names, URLs, API shape, auth
kind, env var NAMES); never a key.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from datetime import datetime, timezone


def main(repo: str) -> None:
    sys.path.insert(0, repo)
    os.chdir(repo)
    import providers as hermes_providers  # noqa: E402  (Hermes checkout on sys.path)
    from agent.models_dev import models_dev_provider_map  # noqa: E402
    from hermes_cli.auth import PROVIDER_REGISTRY  # noqa: E402

    md_map = models_dev_provider_map()
    rows = []
    seen: set[str] = set()
    for profile in sorted(hermes_providers.list_providers(), key=lambda p: p.name):
        reg = dict.get(PROVIDER_REGISTRY, profile.name)
        label = (profile.display_name or (reg.name if reg else "") or profile.name).strip()
        seen.add(profile.name)
        rows.append({
            "id": profile.name,
            "label": label,
            "description": (profile.description or "").strip(),
            "signup_url": profile.signup_url or "",
            "api_mode": profile.api_mode or "chat_completions",
            "auth_type": profile.auth_type or "api_key",
            "base_url": (profile.base_url or (reg.inference_base_url if reg else "") or "").strip(),
            "models_url": profile.models_url or "",
            "supports_model_listing": bool(profile.supports_model_listing),
            "aliases": sorted(set(profile.aliases or ())),
            "env_vars": list(profile.env_vars or (reg.api_key_env_vars if reg else ()) or ()),
            "models_dev_id": md_map.get(profile.name) or getattr(profile, "models_dev_id", "") or "",
            "hidden": bool(profile.hidden),
        })
    # Auth-registry rows without a provider profile (e.g. "openai-api"): Hermes
    # resolves them through the generic OpenAI-compatible path. Registry rows
    # that are only another name of a profile (aliases) are skipped.
    aliases = {a for r in rows for a in r["aliases"]}
    signatures = {(r["label"], r["base_url"], r["auth_type"]) for r in rows}
    for pid, cfg in sorted(dict.items(PROVIDER_REGISTRY)):
        signature = ((cfg.name or pid).strip(), (cfg.inference_base_url or "").strip(),
                     cfg.auth_type or "api_key")
        if pid in seen or pid in aliases or signature in signatures:
            continue
        signatures.add(signature)
        rows.append({
            "id": pid,
            "label": (cfg.name or pid).strip(),
            "description": "",
            "signup_url": "",
            "api_mode": "chat_completions",
            "auth_type": cfg.auth_type or "api_key",
            "base_url": (cfg.inference_base_url or "").strip(),
            "models_url": "",
            "supports_model_listing": bool(cfg.inference_base_url) and cfg.auth_type == "api_key",
            "aliases": [],
            "env_vars": list(cfg.api_key_env_vars or ()),
            "models_dev_id": md_map.get(pid, ""),
            "hidden": False,
        })
    rows.sort(key=lambda r: r["id"])
    commit = subprocess.run(
        ["git", "-C", repo, "rev-parse", "HEAD"], capture_output=True, text=True,
    ).stdout.strip()
    json.dump({
        "source": "Hermes Agent provider registry (providers.list_providers)",
        "hermes_commit": commit,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "providers": rows,
    }, sys.stdout, indent=1, sort_keys=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "/usr/local/lib/hermes-agent")
