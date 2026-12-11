"""Native price sources of the platform catalog (spec 048, D-048-11).

A provider registered in the Provider Console is priced from the list prices
its vendor PUBLISHES, fetched automatically — the operator does not type them:

- ``huawei`` — Huawei Cloud MaaS official billing page (international site,
  text generation models, USD per million tokens). Huawei exposes no pricing
  API: this page is its published source of truth. Same convention as
  ``huawei_pricing``: worst case per model (the most expensive period/tier).
  Spec 049 (D-049-05): the page also defines time-of-day periods (Beijing
  Time) and context tiers; both are kept per model as its ``schedule``.
- ``models_dev`` — models.dev (``https://models.dev/api.json``), the catalog
  Hermes Agent prices with (spec 049, D-049-03): every vendor of Hermes'
  provider registry, cache read/write and context tiers included. Only the
  vendors of the platform's provider catalog are kept.
- ``litellm`` — LiteLLM's maintained price catalog
  (``model_prices_and_context_window.json``): OpenAI, DeepSeek, Anthropic,
  Gemini, Mistral, Groq and xAI list prices — the same map the gateway bills
  with.

Both refresh on their own (``price_refresh_hours``, default 24 h) and on
"Sync now". The last good copy lives in ``catalog.price_sources`` so the API
(the cost map served to LiteLLM) and the jobs worker (provider sync) read the
same prices. A failed fetch or a page that no longer parses keeps the last
good copy — the bundled snapshot is the floor — and records the error: a price
is never invented.
"""
from __future__ import annotations

import hashlib
import json
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from typing import Any, Callable

import httpx
from sqlalchemy import text
from sqlalchemy.engine import Engine

HUAWEI_URL = (
    "https://support.huaweicloud.com/intl/en-us/price-maas/price-maas-0002.html"
)
LITELLM_URL = (
    "https://raw.githubusercontent.com/BerriAI/litellm/main/"
    "model_prices_and_context_window.json"
)
MODELS_DEV_URL = "https://models.dev/api.json"
SOURCES = ("huawei", "models_dev", "litellm")
LABELS = {
    "huawei": "Huawei Cloud MaaS billing page",
    "models_dev": "models.dev (the catalog Hermes Agent prices with)",
    "litellm": "LiteLLM price catalog (fallback)",
}

_MIN_LITELLM_ENTRIES = 1000
_MIN_MODELS_DEV_PROVIDERS = 5
_MIN_MODELS_DEV_ENTRIES = 50
_MAX_USD_PER_MILLION = 10_000.0
_MAX_BYTES = 25 * 1024 * 1024
_MAX_USD_PER_TOKEN = 0.01          # $10,000 / M: anything above is not a price
_RETRY_AFTER_ERROR_HOURS = 1.0
_CACHE_TTL_S = 300.0


# ----------------------------------------------------------------- fetching


_HEADERS = {
    # Huawei's support site answers 403 to a "Mozilla/…" agent without the
    # headers a browser sends (verified live 2026-12-10); an honest agent with
    # regular Accept headers is served the page.
    "User-Agent": "TrustAgent-PriceSync/1.0",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,"
              "application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}


def _http_get(url: str) -> bytes:
    with httpx.Client(
        timeout=30.0,
        follow_redirects=True,
        headers=_HEADERS,
    ) as client:
        resp = client.get(url)
        resp.raise_for_status()
        if len(resp.content) > _MAX_BYTES:
            raise ValueError(f"response too large ({len(resp.content)} bytes)")
        return resp.content


def source_urls() -> dict[str, str]:
    """Configured URLs (``""`` disables a source: bundled prices only)."""
    from ..config import get_settings

    settings = get_settings()
    return {
        "huawei": settings.price_source_huawei_url,
        "models_dev": settings.price_source_models_dev_url,
        "litellm": settings.price_source_litellm_url,
    }


# ------------------------------------------------------ Huawei billing page


class _Tables(HTMLParser):
    """Every <table> of the page as rows of cells (text, rowspan, colspan)."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.tables: list[dict] = []
        self._table: dict | None = None
        self._row: list | None = None
        self._cell: dict | None = None
        self._caption = False

    @staticmethod
    def _span(value: str | None) -> int:
        try:
            return max(1, int(value or 1))
        except ValueError:
            return 1

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "table":
            self._table = {"caption": "", "rows": []}
        elif self._table is None:
            return
        elif tag == "caption":
            self._caption = True
        elif tag == "tr":
            self._row = []
        elif tag in ("td", "th") and self._row is not None:
            self._cell = {
                "text": [],
                "rowspan": self._span(attrs.get("rowspan")),
                "colspan": self._span(attrs.get("colspan")),
                "th": tag == "th",
            }
        elif tag == "br" and self._cell is not None:
            self._cell["text"].append(" ")

    def handle_endtag(self, tag):
        if self._table is None:
            return
        if tag == "caption":
            self._caption = False
        elif tag in ("td", "th") and self._cell is not None and self._row is not None:
            self._row.append(self._cell)
            self._cell = None
        elif tag == "tr" and self._row is not None:
            self._table["rows"].append(self._row)
            self._row = None
        elif tag == "table":
            self.tables.append(self._table)
            self._table = None

    def handle_data(self, data):
        if self._cell is not None:
            self._cell["text"].append(data)
        elif self._caption and self._table is not None:
            self._table["caption"] += data


def _clean(parts: list[str]) -> str:
    return re.sub(r"\s+", " ", "".join(parts)).strip()


def _grid(rows: list[list[dict]]) -> list[list[tuple[str, bool]]]:
    """Expand rowspan/colspan into a rectangular grid of (text, is_header)."""
    grid: list[list[tuple[str, bool]]] = []
    carry: dict[int, tuple[str, int, bool]] = {}
    for row in rows:
        out: list[tuple[str, bool]] = []
        cells = list(row)
        col = 0
        while cells or col in carry:
            if col in carry:
                value, left, header = carry[col]
                out.append((value, header))
                if left > 1:
                    carry[col] = (value, left - 1, header)
                else:
                    del carry[col]
                col += 1
                continue
            cell = cells.pop(0)
            value = _clean(cell["text"])
            for _ in range(cell["colspan"]):
                out.append((value, cell["th"]))
                if cell["rowspan"] > 1:
                    carry[col] = (value, cell["rowspan"] - 1, cell["th"])
                col += 1
        grid.append(out)
    return grid


def model_id(display_name: str) -> str:
    """'DeepSeek-V4.1-Flash-1017(Text chat … supported.)' → 'deepseek-v4.1-flash-1017'."""
    name = re.sub(r"[（(].*?[)）]", "", display_name or "")
    return re.sub(r"\s+", "-", name.strip()).lower()


def _usd(value: str, factor: float) -> float | None:
    raw = re.sub(r"\s+", "", value or "").replace("$", "")
    if not re.fullmatch(r"\d+(\.\d+)?", raw):
        return None
    return round(float(raw) * factor, 6)


# Spec 049 (D-049-05): "MaaS supports time period-based differential pricing,
# which is calculated separately for two periods: Period 1 (08:00–20:59) and
# Period 2 (21:00–07:59 the next day). All times are in Beijing Time (GMT+8)."
_PERIOD_DEF = re.compile(
    r"Period\s*(\d+)\s*\(\s*(\d{1,2}):(\d{2})\s*[\u2013\u2014\-~]\s*(\d{1,2}):(\d{2})",
    re.I,
)
_TZ_DEF = re.compile(r"(?:GMT|UTC)\s*([+\-\u2212])\s*(\d{1,2})(?::?(\d{2}))?", re.I)
_TIER_NUMBER = re.compile(r"(\d+(?:\.\d+)?)\s*([kKmM])?")


def _page_text(html: str) -> str:
    import html as html_lib

    body = re.sub(r"<script.*?</script>|<style.*?</style>", " ", html, flags=re.S | re.I)
    return re.sub(r"\s+", " ", html_lib.unescape(re.sub(r"<[^>]+>", " ", body)))


def _hhmm(minutes: int) -> str:
    minutes %= 1440
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def _offset_label(offset: int) -> str:
    sign = "+" if offset >= 0 else "-"
    hours, mins = divmod(abs(offset), 60)
    return f"GMT{sign}{hours}" + (f":{mins:02d}" if mins else "")


def period_definitions(text: str) -> dict | None:
    """The page's period definitions → ``{timezone, timezone_label,
    utc_offset_minutes, periods: {key: {key, label, start, end}}}`` (``end``
    exclusive), or None when the page defines no period or no timezone for
    them — a timezone is never assumed."""
    periods: dict[str, dict] = {}
    for m in _PERIOD_DEF.finditer(text):
        key = f"period_{m.group(1)}"
        if key in periods:
            continue
        start = int(m.group(2)) * 60 + int(m.group(3))
        last = int(m.group(4)) * 60 + int(m.group(5))
        if start >= 1440 or last >= 1440:
            continue
        periods[key] = {"key": key, "label": f"Period {m.group(1)}",
                        "start": _hhmm(start), "end": _hhmm(last + 1)}
    first = _PERIOD_DEF.search(text)
    if not periods or first is None:
        return None
    window = text[first.start(): first.start() + 600]
    tz = _TZ_DEF.search(window)
    if tz is None:
        return None
    sign = -1 if tz.group(1) in "-\u2212" else 1
    offset = sign * (int(tz.group(2)) * 60 + int(tz.group(3) or 0))
    beijing = "beijing" in window.lower() and offset == 480
    if beijing:
        zone = "Asia/Shanghai"
    elif offset % 60 == 0:
        zone = f"Etc/GMT{-offset // 60:+d}"  # IANA Etc zones invert the sign
    else:
        zone = "UTC"
    label = ("Beijing Time" if beijing else "Vendor time") + f" ({_offset_label(offset)})"
    return {"timezone": zone, "timezone_label": label,
            "utc_offset_minutes": offset, "periods": periods}


def _tier_bounds(cell: str) -> tuple[int, int | None] | None:
    """'0 < Tokens ≤ 32K' → (0, 32000); '> 128K' → (128000, None); '-' → None."""
    raw = (cell or "").strip()
    if not raw or raw in ("-", "\u2013", "\u2014", "N/A", "n/a"):
        return None
    numbers = []
    for value, unit in _TIER_NUMBER.findall(raw):
        factor = {"k": 1_000, "m": 1_000_000}.get(unit.lower(), 1)
        numbers.append(int(float(value) * factor))
    if not numbers:
        return None
    if len(numbers) >= 2:
        low, high = numbers[0], numbers[1]
        return (low, high) if high > low else None
    only = numbers[0]
    if re.match(r"^\s*[\d.]+\s*[kKmM]?\s*<", raw) or (
        re.search(r">|above|over|more than|\+|\u221e", raw, re.I)
        and not re.search(r"[<\u2264]", raw)
    ):
        return (only, None)
    return (0, only)


def _schedule(rates: list[dict], defs: dict | None) -> tuple[dict | None, str | None]:
    """A model's rate rows → its schedule (USD per M), or (None, warning)."""
    used = sorted({r["period"] for r in rates if r["period"]})
    tiers = any(r["min_tokens"] is not None for r in rates)
    if not used and not tiers:
        return None, None
    if used and (defs is None or any(k not in defs["periods"] for k in used)):
        return None, "time-of-day prices without a period definition on the page"
    if used:
        peak = {
            key: max(r["input"] for r in rates if r["period"] == key) for key in used
        }
        standard = max(used, key=lambda k: (peak[k], -used.index(k)))
        periods = [
            {**defs["periods"][key], "off_peak": key != standard} for key in used
        ]
        zone = {k: defs[k] for k in ("timezone", "timezone_label", "utc_offset_minutes")}
    else:
        periods = []
        zone = {"timezone": "UTC", "timezone_label": "", "utc_offset_minutes": 0}
    return {"source": "huawei", **zone, "periods": periods, "rates": rates}, None


def parse_huawei_billing(html: str) -> dict[str, Any]:
    """Text-generation prices of the official MaaS billing page.

    -> ``{"models": {id: {name, input, output, cache_read[, schedule]}},
    "updated_on", "warnings"}`` in USD per million tokens. The flat prices are
    the worst case per model (peak period / highest tier) — what is billed
    when the period is unknown; ``schedule`` (spec 049, D-049-05) keeps every
    period (with its hours and timezone) and context tier the page publishes.
    Raises ``ValueError`` when the page has no such table any more.
    """
    parser = _Tables()
    parser.feed(html)
    models: dict[str, dict[str, Any]] = {}
    for table in parser.tables:
        grid = _grid(table["rows"])
        header_rows = []
        for row in grid:
            if row and all(is_header for _, is_header in row):
                header_rows.append(row)
            else:
                break
        if not header_rows:
            continue
        unit_text = " ".join(v for row in header_rows for v, _ in row).lower()
        if "million" in unit_text:
            factor = 1.0
        elif re.search(r"1,?000\s*tokens", unit_text):
            factor = 1000.0
        else:
            continue
        names = [v.lower() for v, _ in header_rows[-1]]
        cols: dict[str, int] = {}
        for i, name in enumerate(names):
            if "model" in name and "model" not in cols:
                cols["model"] = i
            elif "cache" in name and "cache" not in cols:
                cols["cache"] = i
            elif name.startswith("input") and "input" not in cols:
                cols["input"] = i
            elif name.startswith("output") and "output" not in cols:
                cols["output"] = i
            elif "period" in name and "peak" not in name and "period" not in cols:
                cols["period"] = i
            elif "token" in name and "request" in name and "tier" not in cols:
                cols["tier"] = i
        if not {"model", "input", "output"} <= cols.keys():
            continue
        for row in grid[len(header_rows):]:
            if len(row) <= max(cols.values()):
                continue
            display = row[cols["model"]][0]
            ident = model_id(display)
            price_in = _usd(row[cols["input"]][0], factor)
            price_out = _usd(row[cols["output"]][0], factor)
            if not ident or price_in is None or price_out is None:
                continue
            cache = _usd(row[cols["cache"]][0], factor) if "cache" in cols else None
            period_match = (
                re.search(r"period\s*(\d+)", row[cols["period"]][0], re.I)
                if "period" in cols else None
            )
            bounds = _tier_bounds(row[cols["tier"]][0]) if "tier" in cols else None
            rate = {
                "period": f"period_{period_match.group(1)}" if period_match else None,
                "min_tokens": bounds[0] if bounds else None,
                "max_tokens": bounds[1] if bounds else None,
                "input": price_in, "output": price_out, "cache_read": cache,
                "cache_write": None,
            }
            current = models.get(ident)
            if current is None:
                models[ident] = {
                    "name": re.sub(r"[（(].*?[)）]", "", display).strip(),
                    "input": price_in, "output": price_out, "cache_read": cache,
                    "_rates": [rate],
                }
                continue
            current["_rates"].append(rate)
            current["input"] = max(current["input"], price_in)
            current["output"] = max(current["output"], price_out)
            if cache is not None:
                current["cache_read"] = max(current["cache_read"] or 0.0, cache)
    if not models:
        raise ValueError("no text-generation prices found on the billing page")
    defs = period_definitions(_page_text(html))
    warnings: list[str] = []
    for model in models.values():
        schedule, warning = _schedule(model.pop("_rates"), defs)
        if schedule is not None:
            model["schedule"] = schedule
        if warning:
            warnings.append(f"{model['name']}: {warning} (billed at the highest rate)")
    match = re.search(r"Updated on\s*(?:<[^>]*>\s*)*(\d{4}-\d{2}-\d{2})", html)
    return {"models": models, "updated_on": match.group(1) if match else None,
            "warnings": warnings}


# ------------------------------------------------------ LiteLLM price catalog


def parse_litellm_catalog(raw: bytes) -> dict[str, Any]:
    """Validated LiteLLM price map (entries with absurd prices are dropped)."""
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("the price catalog is not a JSON object")
    out: dict[str, Any] = {}
    for key, entry in data.items():
        if key == "sample_spec" or not isinstance(entry, dict):
            continue
        sane = True
        for field in ("input_cost_per_token", "output_cost_per_token",
                      "cache_read_input_token_cost"):
            value = entry.get(field)
            if value is None:
                continue
            if (isinstance(value, bool) or not isinstance(value, (int, float))
                    or value < 0 or value > _MAX_USD_PER_TOKEN):
                sane = False
        if sane:
            out[key] = entry
    if len(out) < _MIN_LITELLM_ENTRIES:
        raise ValueError(f"the price catalog has only {len(out)} entries")
    return out


# ------------------------------------------------------- models.dev catalog


def _md_number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if value < 0 or value > _MAX_USD_PER_MILLION:
        return None
    return float(value)


def _md_rates(cost: dict) -> dict | None:
    price_in, price_out = _md_number(cost.get("input")), _md_number(cost.get("output"))
    if price_in is None or price_out is None:
        return None
    return {
        "input": price_in, "output": price_out,
        "cache_read": _md_number(cost.get("cache_read")),
        "cache_write": _md_number(cost.get("cache_write")),
    }


def parse_models_dev(raw: bytes, provider_ids: set[str] | None = None, *,
                     min_providers: int = _MIN_MODELS_DEV_PROVIDERS,
                     min_entries: int = _MIN_MODELS_DEV_ENTRIES) -> dict[str, Any]:
    """models.dev → ``{"providers": {id: {name, models: {model: {input, output,
    cache_read, cache_write, context, max_output[, tiers]}}}}, "entries": n}``
    in USD per million tokens (models.dev's unit). ``tiers`` = context tiers:
    ``{"above": tokens, ...rates}`` applies when a request's input exceeds
    ``above``. Models that do not output text are skipped (the gateway serves
    chat). Only ``provider_ids`` are kept (default: the platform's presets)."""
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("models.dev is not a JSON object")
    if provider_ids is None:
        from .provider_catalog import models_dev_ids

        provider_ids = models_dev_ids()
    providers: dict[str, dict] = {}
    entries = 0
    for pid, provider in data.items():
        if pid not in provider_ids or not isinstance(provider, dict):
            continue
        models = provider.get("models")
        if not isinstance(models, dict):
            continue
        kept: dict[str, dict] = {}
        for mid, model in models.items():
            if not isinstance(model, dict) or not isinstance(model.get("cost"), dict):
                continue
            outputs = (model.get("modalities") or {}).get("output")
            if isinstance(outputs, list) and outputs and "text" not in outputs:
                continue
            row = _md_rates(model["cost"])
            if row is None:
                continue
            limit = model.get("limit") if isinstance(model.get("limit"), dict) else {}
            context, max_output = limit.get("context"), limit.get("output")
            row["context"] = (int(context) if isinstance(context, (int, float))
                              and not isinstance(context, bool) and context > 0
                              else None)
            row["max_output"] = (int(max_output) if isinstance(max_output, (int, float))
                                 and max_output > 0 else None)
            tiers = []
            for tier in model["cost"].get("tiers") or []:
                spec = tier.get("tier") if isinstance(tier, dict) else None
                rates = _md_rates(tier) if isinstance(tier, dict) else None
                size = spec.get("size") if isinstance(spec, dict) else None
                if (rates and isinstance(spec, dict) and spec.get("type") == "context"
                        and isinstance(size, (int, float)) and size > 0):
                    tiers.append({"above": int(size), **rates})
            over = model["cost"].get("context_over_200k")
            if not tiers and isinstance(over, dict) and _md_rates(over):
                tiers.append({"above": 200_000, **_md_rates(over)})
            if tiers:
                row["tiers"] = sorted(tiers, key=lambda t: t["above"])
            kept[str(mid)] = row
        if kept:
            providers[pid] = {"name": provider.get("name") or pid, "models": kept}
            entries += len(kept)
    if len(providers) < min_providers or entries < min_entries:
        raise ValueError(
            f"models.dev has only {len(providers)} known providers / {entries} models"
        )
    return {"providers": providers, "entries": entries}


# ------------------------------------------------------------------ storage


def _state(engine: Engine) -> dict[str, dict]:
    try:
        with engine.connect() as conn:
            return {
                r["source"]: dict(r)
                for r in conn.execute(text(
                    "SELECT source, checked_at, last_error, sha256 "
                    "FROM catalog.price_sources"
                )).mappings()
            }
    except Exception:  # noqa: BLE001 - table missing: nothing stored yet
        return {}


def _due(state: dict | None, max_age_hours: float, now: datetime) -> bool:
    if state is None or state.get("checked_at") is None:
        return True
    age = now - state["checked_at"]
    if state.get("last_error"):
        return age >= timedelta(hours=min(max_age_hours, _RETRY_AFTER_ERROR_HOURS))
    return age >= timedelta(hours=max_age_hours)


def _store_ok(engine: Engine, source: str, url: str, payload: dict,
              entries: int, updated_on: str | None) -> bool:
    blob = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    sha = hashlib.sha256(blob.encode("utf-8")).hexdigest()
    with engine.begin() as conn:
        previous = conn.execute(
            text("SELECT sha256 FROM catalog.price_sources WHERE source = :s"),
            {"s": source},
        ).scalar()
        if previous == sha:
            conn.execute(
                text(
                    "UPDATE catalog.price_sources SET url = :u, entries = :n, "
                    "source_updated_on = :upd, fetched_at = now(), "
                    "checked_at = now(), last_error = NULL WHERE source = :s"
                ),
                {"s": source, "u": url, "n": entries, "upd": updated_on},
            )
            return False
        conn.execute(
            text(
                "INSERT INTO catalog.price_sources (source, url, payload, sha256, "
                "  entries, source_updated_on, fetched_at, changed_at, checked_at, "
                "  last_error) "
                "VALUES (:s, :u, CAST(:p AS jsonb), :sha, :n, :upd, now(), now(), "
                "        now(), NULL) "
                "ON CONFLICT (source) DO UPDATE SET url = EXCLUDED.url, "
                "  payload = EXCLUDED.payload, sha256 = EXCLUDED.sha256, "
                "  entries = EXCLUDED.entries, "
                "  source_updated_on = EXCLUDED.source_updated_on, "
                "  fetched_at = now(), changed_at = now(), checked_at = now(), "
                "  last_error = NULL"
            ),
            {"s": source, "u": url, "p": blob, "sha": sha, "n": entries,
             "upd": updated_on},
        )
    return True


def _store_error(engine: Engine, source: str, url: str, error: str) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO catalog.price_sources (source, url, checked_at, "
                "  last_error) VALUES (:s, :u, now(), :e) "
                "ON CONFLICT (source) DO UPDATE SET url = EXCLUDED.url, "
                "  checked_at = now(), last_error = EXCLUDED.last_error"
            ),
            {"s": source, "u": url, "e": error},
        )


def refresh(engine: Engine, *, max_age_hours: float = 24.0, force: bool = False,
            urls: dict[str, str] | None = None,
            fetch: Callable[[str], bytes] | None = None) -> dict[str, Any]:
    """Fetch the sources that are due → ``{"sources": {...}, "changed": bool}``.

    ``changed`` = a source now publishes different prices (the caller re-syncs
    the providers and reloads LiteLLM's cost map)."""
    fetch = fetch or _http_get
    targets = {**source_urls(), **(urls or {})}
    state = _state(engine)
    now = datetime.now(timezone.utc)
    report: dict[str, Any] = {}
    for source in SOURCES:
        url = (targets.get(source) or "").strip()
        if not url:
            report[source] = {"ok": None, "skipped": "disabled"}
            continue
        if not force and not _due(state.get(source), max_age_hours, now):
            report[source] = {"ok": None, "skipped": "fresh"}
            continue
        try:
            raw = fetch(url)
            if source == "huawei":
                parsed = parse_huawei_billing(raw.decode("utf-8", "replace"))
                entries, updated_on = len(parsed["models"]), parsed["updated_on"]
                payload: dict = parsed
            elif source == "models_dev":
                payload = parse_models_dev(raw)
                entries, updated_on = payload["entries"], None
            else:
                payload = parse_litellm_catalog(raw)
                entries, updated_on = len(payload), None
            changed = _store_ok(engine, source, url, payload, entries, updated_on)
            report[source] = {"ok": True, "changed": changed, "entries": entries,
                              "updated_on": updated_on}
        except Exception as exc:  # noqa: BLE001 - recorded; last good copy kept
            error = f"{type(exc).__name__}: {exc}"[:300]
            try:
                _store_error(engine, source, url, error)
            except Exception:  # noqa: BLE001 - table missing: report only
                pass
            report[source] = {"ok": False, "error": error}
    invalidate()
    return {
        "sources": report,
        "changed": any(v.get("changed") for v in report.values()),
    }


# ------------------------------------------------------------------ reading

_lock = threading.Lock()
_cache: dict[str, Any] = {"at": None, "rows": {}}


def invalidate() -> None:
    with _lock:
        _cache["at"] = None


def _rows(fresh: bool = False) -> dict[str, dict]:
    now = time.monotonic()
    with _lock:
        if (not fresh and _cache["at"] is not None
                and now - _cache["at"] < _CACHE_TTL_S):
            return _cache["rows"]
    rows: dict[str, dict] = {}
    try:
        from ..db import get_engine

        with get_engine().connect() as conn:
            for r in conn.execute(text(
                "SELECT source, payload, source_updated_on, fetched_at "
                "FROM catalog.price_sources WHERE payload IS NOT NULL"
            )).mappings():
                rows[r["source"]] = dict(r)
    except Exception:  # noqa: BLE001 - no DB/table: bundled prices only
        rows = {}
    with _lock:
        _cache.update(at=now, rows=rows)
    return rows


def live_huawei(fresh: bool = False) -> tuple[dict[str, dict], str | None]:
    """Last good copy of the Huawei page: ({id: {input, output, cache_read}}
    in USD per M, updated_on) — ({}, None) when never fetched."""
    row = _rows(fresh).get("huawei")
    if not row or not isinstance(row.get("payload"), dict):
        return {}, None
    models = row["payload"].get("models")
    return (models if isinstance(models, dict) else {}), row.get("source_updated_on")


def live_models_dev(fresh: bool = False) -> dict[str, dict]:
    """Last good copy of models.dev: {provider_id: {name, models}} ({} when
    never fetched)."""
    row = _rows(fresh).get("models_dev")
    payload = row.get("payload") if row else None
    providers = payload.get("providers") if isinstance(payload, dict) else None
    return providers if isinstance(providers, dict) else {}


def live_litellm(fresh: bool = False) -> dict[str, Any] | None:
    row = _rows(fresh).get("litellm")
    payload = row.get("payload") if row else None
    return payload if isinstance(payload, dict) and payload else None


def status(engine: Engine) -> list[dict[str, Any]]:
    """What the Provider Console shows about each source (no payload)."""
    try:
        with engine.connect() as conn:
            rows = {
                r["source"]: dict(r)
                for r in conn.execute(text(
                    "SELECT source, url, entries, source_updated_on, fetched_at, "
                    "changed_at, checked_at, last_error FROM catalog.price_sources"
                )).mappings()
            }
    except Exception:  # noqa: BLE001
        rows = {}
    urls = source_urls()
    out = []
    for source in SOURCES:
        row = rows.get(source, {})
        out.append({
            "source": source,
            "label": LABELS[source],
            "url": row.get("url") or urls.get(source) or None,
            "enabled": bool((urls.get(source) or "").strip()),
            "entries": row.get("entries"),
            "updated_on": row.get("source_updated_on"),
            "fetched_at": _iso(row.get("fetched_at")),
            "changed_at": _iso(row.get("changed_at")),
            "checked_at": _iso(row.get("checked_at")),
            "error": row.get("last_error"),
        })
    return out


def _iso(value) -> str | None:
    return value.isoformat() if value is not None else None
