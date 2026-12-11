"""AI Credits economy, plans and subscriptions (spec 050).

The PLATFORM PROVIDER runs the business from the Provider Console:

- D-050-02 — the equivalence USD ↔ AI Credits (``$20 = 1,000 credits`` by
  default) is a provider setting. A change applies from the next billing
  period (first day of the next month, UTC) so the month in course is never
  re-priced; the very first value can apply at once.
- D-050-03 — subscription plans, as many as the provider wants, in two
  modalities:
    * ``seats``: a price per seat (user) per month with AI Credits included per
      user; a user who uses up their credits is blocked until the monthly reset.
    * ``platform``: a monthly platform fee + a price per 1,000 AI Credits
      consumed; the client assigns the credits it needs (its own budgets), no
      limit from the plan.
- D-050-04 — one subscription per client (plan + seats). The seats plan caps
  the users (invites beyond the seats are refused) and each user's monthly
  credits (enforced by the spend worker with the budget machinery).
- D-050-05 — billing preview per client and month: revenue from the plan, the
  vendors' base cost from the spend ledger and the gross margin (provider
  only; organizations never see USD).
- D-050-06 — usage as percentages (Claude-style): each window the user is
  bound by, with its reset time and pace — never tokens.

Amounts: USD cents everywhere (as the ledger); credits are integers in plans.
"""
from __future__ import annotations

import calendar
import threading
import time
from datetime import date, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine

from .errors import ApiError, conflict, not_found, validation_failed

_RATE_TTL_S = 30.0
_rate_lock = threading.Lock()
_rate_cache: dict[str, Any] = {"at": None, "value": None}


# ===================================================================== rates


def _utc_today() -> date:
    return datetime.now(timezone.utc).date()


def _first_of_next_month(day: date) -> date:
    return date(day.year + (day.month == 12), day.month % 12 + 1, 1)


def invalidate_rate_cache() -> None:
    with _rate_lock:
        _rate_cache.update(at=None, value=None)


def _rate_rows(conn: Connection) -> list[dict]:
    return [
        dict(r) for r in conn.execute(text(
            "SELECT id, credits_per_usd, effective_from, created_at, created_by "
            "FROM ops.credit_rates ORDER BY effective_from"
        )).mappings()
    ]


def rate_in_force(day: date | None = None) -> Decimal | None:
    """Credits per USD in force on ``day`` (default today, UTC) from
    ``ops.credit_rates``; None when no rate was ever set (the setting
    ``TRUST_AI_CREDITS_PER_USD`` applies). Cached for today's lookups."""
    if day is None:
        now = time.monotonic()
        with _rate_lock:
            if _rate_cache["at"] is not None and now - _rate_cache["at"] < _RATE_TTL_S:
                return _rate_cache["value"]
    value: Decimal | None = None
    try:
        from .db import get_engine

        with get_engine().connect() as conn:
            row = conn.execute(
                text(
                    "SELECT credits_per_usd FROM ops.credit_rates "
                    "WHERE effective_from <= :d ORDER BY effective_from DESC LIMIT 1"
                ),
                {"d": day or _utc_today()},
            ).scalar()
        value = Decimal(str(row)) if row is not None else None
    except Exception:  # noqa: BLE001 - no DB/table: the setting applies
        value = None
    if day is None:
        with _rate_lock:
            _rate_cache.update(at=time.monotonic(), value=value)
    return value


def _setting_rate() -> Decimal:
    from .config import get_settings

    return Decimal(str(get_settings().ai_credits_per_usd))


def rate_for(day: date | None = None) -> Decimal:
    return rate_in_force(day) or _setting_rate()


def rates_status(engine: Engine) -> dict:
    today = _utc_today()
    with engine.connect() as conn:
        rows = _rate_rows(conn)
    current = None
    scheduled = None
    for row in rows:
        if row["effective_from"] <= today:
            current = row
        elif scheduled is None:
            scheduled = row

    def view(row: dict | None, *, default: bool = False) -> dict | None:
        if row is None and not default:
            return None
        per_usd = Decimal(str(row["credits_per_usd"])) if row else _setting_rate()
        return {
            "credits_per_usd": float(per_usd),
            "usd_per_1000_credits": float((Decimal(1000) / per_usd).quantize(Decimal("0.01"))),
            "effective_from": row["effective_from"].isoformat() if row else None,
            "set_by": row.get("created_by") if row else None,
            "source": "provider" if row else "default",
        }

    return {
        "current": view(current, default=True),
        "scheduled": view(scheduled),
        "next_period_starts": _first_of_next_month(today).isoformat(),
        "history": [view(r) for r in rows],
    }


def _rate_from_input(credits_per_usd: Any = None, *, usd: Any = None,
                     credits: Any = None) -> Decimal:
    """Either credits per USD, or the pair ``$usd = credits``."""
    try:
        if credits_per_usd is not None:
            value = Decimal(str(credits_per_usd))
        else:
            value = Decimal(str(credits)) / Decimal(str(usd))
    except Exception as exc:  # noqa: BLE001
        raise validation_failed(
            "Set the equivalence as credits per USD, or as an amount in USD and "
            "its credits (e.g. $20 = 1000 credits)."
        ) from exc
    if value <= 0 or value > Decimal(1_000_000):
        raise validation_failed("The equivalence must be a positive number of credits per USD.")
    return value.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)


def set_rate(engine: Engine, *, credits_per_usd: Any = None, usd: Any = None,
             credits: Any = None, effective: str = "next_period",
             operator: dict | None = None) -> dict:
    """Schedule (or, when no equivalence was ever set, apply now) a new
    equivalence. ``effective``: ``next_period`` (default) or ``now`` — ``now``
    is only accepted for the first value (D-050-02: the month in course is
    never re-priced)."""
    from .provider import audit as provider_audit

    value = _rate_from_input(credits_per_usd, usd=usd, credits=credits)
    today = _utc_today()
    with engine.begin() as conn:
        has_current = conn.execute(text(
            "SELECT 1 FROM ops.credit_rates WHERE effective_from <= :d LIMIT 1"),
            {"d": today}).first() is not None
        if effective == "now":
            if has_current:
                raise validation_failed(
                    "The equivalence of the month in course cannot change: schedule "
                    "it for the next billing period."
                )
            start = today.replace(day=1)
        elif effective == "next_period":
            start = _first_of_next_month(today)
        else:
            raise validation_failed("effective must be 'next_period' or 'now'.")
        conn.execute(text("DELETE FROM ops.credit_rates WHERE effective_from > :d"),
                     {"d": today})
        conn.execute(
            text(
                "INSERT INTO ops.credit_rates (credits_per_usd, effective_from, created_by) "
                "VALUES (:v, :start, :by) ON CONFLICT (effective_from) DO UPDATE SET "
                "credits_per_usd = EXCLUDED.credits_per_usd, created_by = EXCLUDED.created_by, "
                "created_at = now()"
            ),
            {"v": value, "start": start, "by": (operator or {}).get("username")},
        )
        provider_audit.emit(
            conn, action="economy.rate_scheduled",
            operator_id=(operator or {}).get("operator_id"),
            username=(operator or {}).get("username"),
            payload={"credits_per_usd": float(value), "effective_from": start.isoformat()},
        )
    invalidate_rate_cache()
    return rates_status(engine)


def cancel_scheduled_rate(engine: Engine, *, operator: dict | None = None) -> dict:
    from .provider import audit as provider_audit

    with engine.begin() as conn:
        removed = conn.execute(
            text("DELETE FROM ops.credit_rates WHERE effective_from > :d"),
            {"d": _utc_today()},
        ).rowcount
        if not removed:
            raise not_found("There is no scheduled equivalence to cancel.")
        provider_audit.emit(
            conn, action="economy.rate_canceled",
            operator_id=(operator or {}).get("operator_id"),
            username=(operator or {}).get("username"), payload={},
        )
    invalidate_rate_cache()
    return rates_status(engine)


# ===================================================================== plans

_PLAN_COLUMNS = (
    "id, name, description, modality, status, seat_price_cents, credits_per_seat, "
    "min_seats, max_seats, platform_fee_cents, credit_price_cents_per_1000, "
    "created_at, updated_at"
)


def _int(value: Any, field: str, *, minimum: int = 0, allow_none: bool = False) -> int | None:
    if value is None or value == "":
        if allow_none:
            return None
        raise validation_failed(f"{field} is required.")
    try:
        number = Decimal(str(value))
    except Exception as exc:  # noqa: BLE001
        raise validation_failed(f"{field} must be a number.") from exc
    if number != number.to_integral_value():
        raise validation_failed(f"{field} must be a whole number.")
    if number < minimum:
        raise validation_failed(f"{field} must be >= {minimum}.")
    return int(number)


def economics(plan: dict, rate: Decimal, *, seats: int | None = None,
              expected_credits: int | None = None) -> dict:
    """What the provider earns with a plan (D-050-03), USD cents.

    Cost basis = the vendors' list price of the credits (``1000 / rate`` USD
    per 1,000 credits: $20 at 50 credits/USD). Seats: a seat costs its
    included credits when fully used — the margin per seat is the floor of the
    profit. Platform: each 1,000 credits sold earn ``price - cost``."""
    cost_per_1000 = (Decimal(1000) / rate * 100).quantize(Decimal("0.01"))
    out: dict[str, Any] = {
        "credits_per_usd": float(rate),
        "cost_cents_per_1000_credits": float(cost_per_1000),
    }
    if plan["modality"] == "seats":
        price = Decimal(plan["seat_price_cents"])
        cost = (Decimal(plan["credits_per_seat"]) / 1000 * cost_per_1000).quantize(Decimal("0.01"))
        # Example: the plan's maximum ("a 5-user plan") or else its minimum.
        n = seats if seats is not None else max(
            int(plan.get("max_seats") or plan.get("min_seats") or 1), 1)
        margin = price - cost
        out.update({
            "seat_price_cents": float(price),
            "cost_cents_per_seat": float(cost),
            "margin_cents_per_seat": float(margin),
            "margin_pct": float((margin / price * 100).quantize(Decimal("0.1"))) if price else None,
            "example_seats": n,
            "revenue_cents": float(price * n),
            "max_cost_cents": float(cost * n),
            "min_margin_cents": float(margin * n),
            "included_credits": int(plan["credits_per_seat"]) * n,
        })
    else:
        price = Decimal(plan["credit_price_cents_per_1000"])
        fee = Decimal(plan["platform_fee_cents"])
        credits_n = expected_credits if expected_credits is not None else 10_000
        units = Decimal(credits_n) / 1000
        revenue = fee + price * units
        cost = cost_per_1000 * units
        out.update({
            "platform_fee_cents": float(fee),
            "price_cents_per_1000_credits": float(price),
            "margin_cents_per_1000_credits": float(price - cost_per_1000),
            "margin_pct_on_credits": (
                float(((price - cost_per_1000) / price * 100).quantize(Decimal("0.1")))
                if price else None
            ),
            "example_credits": credits_n,
            "revenue_cents": float(revenue.quantize(Decimal("0.01"))),
            "cost_cents": float(cost.quantize(Decimal("0.01"))),
            "margin_cents": float((revenue - cost).quantize(Decimal("0.01"))),
        })
    return out


def _plan_view(row: dict, rate: Decimal, subscribers: int = 0) -> dict:
    plan = {
        "id": str(row["id"]),
        "name": row["name"],
        "description": row["description"],
        "modality": row["modality"],
        "status": row["status"],
        "seat_price_cents": row["seat_price_cents"],
        "credits_per_seat": row["credits_per_seat"],
        "min_seats": row["min_seats"],
        "max_seats": row["max_seats"],
        "platform_fee_cents": row["platform_fee_cents"],
        "credit_price_cents_per_1000": row["credit_price_cents_per_1000"],
        "subscribers": subscribers,
        "created_at": row["created_at"].isoformat() if row.get("created_at") else None,
    }
    plan["economics"] = economics(plan, rate)
    return plan


def _plan_row(conn: Connection, plan_id: str) -> dict:
    from .errors import require_uuid

    require_uuid(plan_id, "plan_id")
    row = conn.execute(
        text(f"SELECT {_PLAN_COLUMNS} FROM ops.plans WHERE id = CAST(:id AS uuid)"),
        {"id": plan_id},
    ).mappings().first()
    if row is None:
        raise not_found("Plan not found.")
    return dict(row)


def list_plans(engine: Engine) -> dict:
    rate = rate_for()
    with engine.connect() as conn:
        counts = {
            str(r["plan_id"]): int(r["n"]) for r in conn.execute(text(
                "SELECT plan_id, count(*) AS n FROM ops.tenant_subscriptions "
                "WHERE status = 'active' GROUP BY plan_id")).mappings()
        }
        rows = conn.execute(text(
            f"SELECT {_PLAN_COLUMNS} FROM ops.plans "
            "ORDER BY status, modality, COALESCE(seat_price_cents, platform_fee_cents), name"
        )).mappings().all()
    return {
        "plans": [_plan_view(dict(r), rate, counts.get(str(r["id"]), 0)) for r in rows],
        "rate": rates_status(engine),
    }


def _plan_fields(body: dict, current: dict | None = None) -> dict:
    merged = {**(current or {}), **{k: v for k, v in body.items() if v is not None
                                     or k in ("max_seats",)}}
    name = (merged.get("name") or "").strip()
    if not name or len(name) > 80:
        raise validation_failed("Plan name is required (up to 80 characters).")
    modality = merged.get("modality")
    if modality not in ("seats", "platform"):
        raise validation_failed("Modality must be 'seats' or 'platform'.")
    fields: dict[str, Any] = {
        "name": name,
        "description": (merged.get("description") or "").strip()[:500],
        "modality": modality,
        "seat_price_cents": None, "credits_per_seat": None,
        "min_seats": 1, "max_seats": None,
        "platform_fee_cents": None, "credit_price_cents_per_1000": None,
    }
    if modality == "seats":
        fields["seat_price_cents"] = _int(merged.get("seat_price_cents"), "Price per seat")
        fields["credits_per_seat"] = _int(merged.get("credits_per_seat"),
                                          "Credits per seat", minimum=1)
        fields["min_seats"] = _int(merged.get("min_seats", 1), "Minimum seats") or 0
        fields["max_seats"] = _int(merged.get("max_seats"), "Maximum seats",
                                   minimum=max(fields["min_seats"], 1), allow_none=True)
    else:
        fields["platform_fee_cents"] = _int(merged.get("platform_fee_cents", 0),
                                            "Platform fee")
        fields["credit_price_cents_per_1000"] = _int(
            merged.get("credit_price_cents_per_1000"), "Price per 1,000 credits")
        fields["min_seats"] = 0
    return fields


def create_plan(engine: Engine, body: dict, *, operator: dict | None = None) -> dict:
    from .provider import audit as provider_audit

    fields = _plan_fields(body)
    with engine.begin() as conn:
        if conn.execute(text("SELECT 1 FROM ops.plans WHERE lower(name) = lower(:n)"),
                        {"n": fields["name"]}).first():
            raise conflict(f"A plan named '{fields['name']}' already exists.")
        plan_id = str(conn.execute(
            text(
                "INSERT INTO ops.plans (name, description, modality, seat_price_cents, "
                "credits_per_seat, min_seats, max_seats, platform_fee_cents, "
                "credit_price_cents_per_1000) VALUES (:name, :description, :modality, "
                ":seat_price_cents, :credits_per_seat, :min_seats, :max_seats, "
                ":platform_fee_cents, :credit_price_cents_per_1000) RETURNING id"
            ),
            fields,
        ).scalar_one())
        provider_audit.emit(
            conn, action="plan.created",
            operator_id=(operator or {}).get("operator_id"),
            username=(operator or {}).get("username"),
            payload={"plan_id": plan_id, **{k: v for k, v in fields.items()}},
        )
        row = _plan_row(conn, plan_id)
    return _plan_view(row, rate_for())


def update_plan(engine: Engine, plan_id: str, body: dict, *,
                operator: dict | None = None) -> dict:
    from .provider import audit as provider_audit

    with engine.begin() as conn:
        current = _plan_row(conn, plan_id)
        if body.get("modality") and body["modality"] != current["modality"]:
            subscribed = conn.execute(text(
                "SELECT 1 FROM ops.tenant_subscriptions WHERE plan_id = CAST(:p AS uuid) "
                "AND status = 'active' LIMIT 1"), {"p": plan_id}).first()
            if subscribed:
                raise conflict("A plan with clients cannot change its modality; "
                               "create a new plan instead.")
        fields = _plan_fields(body, current)
        if conn.execute(text("SELECT 1 FROM ops.plans WHERE lower(name) = lower(:n) "
                             "AND id <> CAST(:id AS uuid)"),
                        {"n": fields["name"], "id": plan_id}).first():
            raise conflict(f"A plan named '{fields['name']}' already exists.")
        status = body.get("status") or current["status"]
        if status not in ("active", "archived"):
            raise validation_failed("Status must be 'active' or 'archived'.")
        conn.execute(
            text(
                "UPDATE ops.plans SET name = :name, description = :description, "
                "modality = :modality, seat_price_cents = :seat_price_cents, "
                "credits_per_seat = :credits_per_seat, min_seats = :min_seats, "
                "max_seats = :max_seats, platform_fee_cents = :platform_fee_cents, "
                "credit_price_cents_per_1000 = :credit_price_cents_per_1000, "
                "status = :status, updated_at = now() WHERE id = CAST(:id AS uuid)"
            ),
            {**fields, "status": status, "id": plan_id},
        )
        provider_audit.emit(
            conn, action="plan.archived" if status == "archived" and current["status"] != "archived"
            else "plan.updated",
            operator_id=(operator or {}).get("operator_id"),
            username=(operator or {}).get("username"),
            payload={"plan_id": plan_id, "status": status, **fields},
        )
        row = _plan_row(conn, plan_id)
    return _plan_view(row, rate_for())


def delete_plan(engine: Engine, plan_id: str, *, operator: dict | None = None) -> None:
    """A plan no client is subscribed to can be deleted (a plan created by
    mistake); one with clients is archived instead."""
    from .provider import audit as provider_audit

    with engine.begin() as conn:
        plan = _plan_row(conn, plan_id)
        if conn.execute(text("SELECT 1 FROM ops.tenant_subscriptions "
                             "WHERE plan_id = CAST(:p AS uuid) LIMIT 1"),
                        {"p": plan_id}).first():
            raise conflict("Clients are subscribed to this plan: archive it instead "
                           "(it stops being offered and they keep it).")
        conn.execute(text("DELETE FROM ops.plans WHERE id = CAST(:p AS uuid)"),
                     {"p": plan_id})
        provider_audit.emit(
            conn, action="plan.deleted",
            operator_id=(operator or {}).get("operator_id"),
            username=(operator or {}).get("username"),
            payload={"plan_id": plan_id, "name": plan["name"],
                     "modality": plan["modality"]},
        )


# ============================================================= subscriptions


def _subscription_row(conn: Connection, tenant_id: str) -> dict | None:
    row = conn.execute(
        text(
            "SELECT s.tenant_id, s.plan_id, s.seats, s.status, s.started_at, "
            "s.updated_at, s.updated_by, p.name, p.modality, p.status AS plan_status, "
            "p.seat_price_cents, p.credits_per_seat, p.min_seats, p.max_seats, "
            "p.platform_fee_cents, p.credit_price_cents_per_1000, p.description "
            "FROM ops.tenant_subscriptions s JOIN ops.plans p ON p.id = s.plan_id "
            "WHERE s.tenant_id = CAST(:t AS uuid) AND s.status = 'active'"
        ),
        {"t": tenant_id},
    ).mappings().first()
    return dict(row) if row else None


def users_count(conn: Connection, tenant_id: str) -> int:
    return int(conn.execute(
        text("SELECT count(*) FROM users WHERE tenant_id = CAST(:t AS uuid) "
             "AND status IN ('pending', 'active')"),
        {"t": tenant_id},
    ).scalar_one())


def subscription_view(conn: Connection, tenant_id: str, *, for_provider: bool) -> dict | None:
    sub = _subscription_row(conn, tenant_id)
    if sub is None:
        return None
    rate = rate_for()
    out: dict[str, Any] = {
        "plan_id": str(sub["plan_id"]),
        "plan_name": sub["name"],
        "plan_description": sub["description"],
        "modality": sub["modality"],
        "seats": sub["seats"],
        "seats_used": users_count(conn, tenant_id),
        "credits_per_seat": sub["credits_per_seat"],
        "included_credits": (
            int(sub["credits_per_seat"]) * int(sub["seats"] or 0)
            if sub["modality"] == "seats" else None
        ),
        "started_at": sub["started_at"].isoformat(),
    }
    if for_provider:
        out.update({
            "seat_price_cents": sub["seat_price_cents"],
            "platform_fee_cents": sub["platform_fee_cents"],
            "credit_price_cents_per_1000": sub["credit_price_cents_per_1000"],
            "min_seats": sub["min_seats"],
            "max_seats": sub["max_seats"],
            "updated_by": sub["updated_by"],
            "economics": economics(
                {k: sub[k] for k in ("modality", "seat_price_cents", "credits_per_seat",
                                     "min_seats", "platform_fee_cents",
                                     "credit_price_cents_per_1000")},
                rate, seats=sub["seats"]),
        })
    return out


def set_subscription(engine: Engine, migrator_engine: Engine, tenant_id: str, *,
                     plan_id: str, seats: Any = None, operator: dict | None = None) -> dict:
    from .provider import audit as provider_audit

    with engine.begin() as conn:
        plan = _plan_row(conn, plan_id)
        if plan["status"] != "active":
            raise validation_failed("Archived plans cannot take new subscriptions.")
        if plan["modality"] == "seats":
            requested = _int(seats, "Seats", minimum=max(plan["min_seats"], 1))
            assert requested is not None  # allow_none=False raises instead
            n: int | None = requested
            if plan["max_seats"] is not None and requested > plan["max_seats"]:
                raise validation_failed(
                    f"The plan allows up to {plan['max_seats']} seats.")
            # Seats below the users the client already has would bill fewer
            # seats than people using the platform.
            with migrator_engine.connect() as mconn:
                used = users_count(mconn, tenant_id)
            if requested < used:
                raise validation_failed(
                    f"The client has {used} users: choose at least {used} seats, "
                    "or have the client disable users first.",
                    details={"seats_used": used})
        else:
            n = None
        conn.execute(
            text(
                "INSERT INTO ops.tenant_subscriptions (tenant_id, plan_id, seats, status, "
                "updated_by) VALUES (CAST(:t AS uuid), CAST(:p AS uuid), :n, 'active', :by) "
                "ON CONFLICT (tenant_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, "
                "seats = EXCLUDED.seats, status = 'active', updated_by = EXCLUDED.updated_by, "
                "updated_at = now(), started_at = CASE WHEN "
                "ops.tenant_subscriptions.status = 'active' THEN "
                "ops.tenant_subscriptions.started_at ELSE now() END"
            ),
            {"t": tenant_id, "p": plan_id, "n": n,
             "by": (operator or {}).get("username")},
        )
        provider_audit.emit(
            conn, action="subscription.set",
            operator_id=(operator or {}).get("operator_id"),
            username=(operator or {}).get("username"),
            payload={"tenant_id": tenant_id, "plan_id": plan_id, "plan": plan["name"],
                     "modality": plan["modality"], "seats": n},
        )
    with migrator_engine.connect() as conn:
        return subscription_view(conn, tenant_id, for_provider=True) or {}


def cancel_subscription(engine: Engine, tenant_id: str, *,
                        operator: dict | None = None) -> None:
    from .provider import audit as provider_audit

    with engine.begin() as conn:
        # The row goes away (the provider audit keeps the history: plan,
        # seats and who canceled), so the plan can be deleted later.
        gone = conn.execute(
            text("DELETE FROM ops.tenant_subscriptions "
                 "WHERE tenant_id = CAST(:t AS uuid) AND status = 'active' "
                 "RETURNING plan_id, seats"),
            {"t": tenant_id},
        ).mappings().first()
        if gone is None:
            raise not_found("The client has no active subscription.")
        provider_audit.emit(
            conn, action="subscription.canceled",
            operator_id=(operator or {}).get("operator_id"),
            username=(operator or {}).get("username"),
            payload={"tenant_id": tenant_id, "plan_id": str(gone["plan_id"]),
                     "seats": gone["seats"]},
        )


def seat_allowance_cents(conn: Connection, tenant_id: str) -> Decimal | None:
    """Monthly credits per user of a seats plan, in USD cents at the rate in
    force — None when the client is not on a seats plan."""
    sub = _subscription_row(conn, tenant_id)
    if sub is None or sub["modality"] != "seats":
        return None
    return Decimal(sub["credits_per_seat"]) * 100 / rate_for()


def assert_seat_available(conn: Connection, tenant_id: str, *,
                          for_admin: bool = True) -> None:
    """D-050-04: a seats plan caps the organization's users (pending and
    active ones; a disabled user frees its seat). Every path that adds a user
    or re-enables one calls this: invite (route + job), self-registration,
    first brokered login and re-activation. ``conn`` must see the tenant's
    users (tenant-scoped or migrator)."""
    sub = _subscription_row(conn, tenant_id)
    if sub is None or sub["modality"] != "seats" or sub["seats"] is None:
        return
    used = users_count(conn, tenant_id)
    if used >= int(sub["seats"]):
        raise ApiError(
            status_code=409, code="conflict", reason="seats_exhausted",
            message=(
                f"Your plan includes {sub['seats']} seats and all of them are in "
                "use. Ask your provider for more seats, or disable a user first."
                if for_admin else
                "Your organization has no free seats in its plan. Ask your "
                "administrator to free a seat or add more."
            ),
            details={"seats": int(sub["seats"]), "seats_used": used},
        )


# =================================================================== billing


def _month_bounds(month: str | None) -> tuple[date, date]:
    today = _utc_today()
    if month:
        try:
            year, mon = (int(x) for x in month.split("-"))
            start = date(year, mon, 1)
        except Exception as exc:  # noqa: BLE001
            raise validation_failed("month must be YYYY-MM.") from exc
    else:
        start = today.replace(day=1)
    end = start.replace(day=calendar.monthrange(start.year, start.month)[1])
    return start, end


def billing_preview(conn: Connection, tenant_id: str, month: str | None = None) -> dict:
    """D-050-05 — what the client is billed this month and what it costs
    the provider. ``conn`` is tenant-scoped (RLS) or the migrator."""
    start, end = _month_bounds(month)
    rate = rate_for(start)
    row = conn.execute(
        text(
            "SELECT COALESCE(sum(cost_base_cents), 0) AS base, "
            "COALESCE(sum(cost_billed_cents), 0) AS billed, count(*) AS requests "
            "FROM spend_ledger WHERE tenant_id = CAST(:t AS uuid) "
            "AND occurred_at >= :s AND occurred_at < :e"
        ),
        {"t": tenant_id, "s": start, "e": end + timedelta(days=1)},
    ).mappings().first()
    base = Decimal(str(row["base"]))
    billed = Decimal(str(row["billed"]))
    credits_used = (billed * rate / 100).quantize(Decimal("0.01"))
    sub = _subscription_row(conn, tenant_id)
    lines: list[dict] = []
    if sub is None:
        revenue = billed
        lines.append({"label": "Usage billed at the client's margin",
                      "amount_cents": float(billed)})
        model = "usage"
    elif sub["modality"] == "seats":
        seats = int(sub["seats"] or 0)
        revenue = Decimal(sub["seat_price_cents"]) * seats
        lines.append({"label": f"{seats} seats × plan {sub['name']}",
                      "amount_cents": float(revenue)})
        model = "seats"
    else:
        fee = Decimal(sub["platform_fee_cents"])
        usage_charge = (credits_used / 1000 * Decimal(sub["credit_price_cents_per_1000"])
                        ).quantize(Decimal("0.01"))
        revenue = fee + usage_charge
        lines += [{"label": f"Platform fee · plan {sub['name']}", "amount_cents": float(fee)},
                  {"label": f"{credits_used} AI Credits consumed", "amount_cents": float(usage_charge)}]
        model = "platform"
    margin = revenue - base
    return {
        "month": start.strftime("%Y-%m"),
        "period_start": start.isoformat(),
        "period_end": end.isoformat(),
        "billing_model": model,
        "plan_name": sub["name"] if sub else None,
        "credits_per_usd": float(rate),
        "requests": int(row["requests"]),
        "credits_used": float(credits_used),
        "included_credits": (int(sub["credits_per_seat"]) * int(sub["seats"] or 0)
                             if sub and sub["modality"] == "seats" else None),
        "lines": lines,
        "revenue_cents": float(revenue.quantize(Decimal("0.01"))),
        "base_cost_cents": float(base.quantize(Decimal("0.001"))),
        "margin_cents": float(margin.quantize(Decimal("0.01"))),
        "margin_pct": float((margin / revenue * 100).quantize(Decimal("0.1"))) if revenue else None,
    }


def billing_summary(migrator_engine: Engine, month: str | None = None) -> dict:
    with migrator_engine.connect() as conn:
        tenants = conn.execute(text(
            "SELECT id, slug, name, status FROM tenants ORDER BY name")).mappings().all()
        rows = []
        for t in tenants:
            preview = billing_preview(conn, str(t["id"]), month)
            rows.append({"tenant_id": str(t["id"]), "slug": t["slug"], "name": t["name"],
                         "status": t["status"], **preview})
    totals = {
        key: round(sum(r[key] for r in rows), 2)
        for key in ("revenue_cents", "base_cost_cents", "margin_cents")
    }
    start, _ = _month_bounds(month)
    return {"month": start.strftime("%Y-%m"), "tenants": rows, "totals": totals}


# ===================================================================== usage


def _window(*, key: str, label: str, used_cents: Decimal, limit_cents: Decimal | None,
            start: date, end: date, now: datetime) -> dict:
    days = (end - start).days + 1
    elapsed = min(max((now - datetime.combine(start, datetime.min.time(),
                                              tzinfo=timezone.utc)).total_seconds()
                      / (days * 86400), 0.0), 1.0)
    used_pct = None
    if limit_cents is not None:
        used_pct = 100.0 if limit_cents <= 0 and used_cents > 0 else (
            float(min(used_cents / limit_cents * 100, Decimal(999))) if limit_cents > 0 else 0.0)
    status = "no_limit"
    if used_pct is not None:
        if used_pct >= 100:
            status = "limit_reached"
        elif used_pct > elapsed * 100 + 10:
            status = "ahead"
        else:
            status = "on_track"
    projected_date = None
    if used_pct and 0 < used_pct < 100 and elapsed > 0:
        run_out = start + timedelta(days=days * elapsed * 100 / used_pct)
        if run_out <= end:
            projected_date = run_out.isoformat()
    day_of = min(int(elapsed * days) + 1, days)
    return {
        "key": key,
        "label": label,
        "used_pct": round(used_pct, 1) if used_pct is not None else None,
        "used_cents": float(used_cents),
        "limit_cents": float(limit_cents) if limit_cents is not None else None,
        "period_start": start.isoformat(),
        "period_end": end.isoformat(),
        "resets_at": datetime.combine(end + timedelta(days=1), datetime.min.time(),
                                      tzinfo=timezone.utc).isoformat(),
        "elapsed_pct": round(elapsed * 100, 1),
        "elapsed_label": f"day {day_of} of {days}",
        "status": status,
        "projected_limit_date": projected_date,
    }


def _spent(conn: Connection, *, start: date, end: date, user_id: str | None = None,
           department_id: str | None = None) -> Decimal:
    clauses: list[str] = ["occurred_at >= :s", "occurred_at < :e"]
    params: dict[str, Any] = {"s": start, "e": end + timedelta(days=1)}
    if user_id:
        clauses.append("user_id = CAST(:u AS uuid)")
        params["u"] = user_id
    if department_id:
        clauses.append("department_id = CAST(:d AS uuid)")
        params["d"] = department_id
    value = conn.execute(
        text(f"SELECT COALESCE(sum(cost_billed_cents), 0) FROM spend_ledger "
             f"WHERE {' AND '.join(clauses)}"), params).scalar()
    return Decimal(str(value or 0))


def _headline(window: dict | None) -> str:
    """One sentence, Claude-style. Dates stay out of it: each client shows
    ``resets_at`` / ``projected_limit_date`` in the viewer's own timezone."""
    if window is None or window["used_pct"] is None:
        return "No usage limit applies to you this period."
    if window["status"] == "limit_reached":
        return "Limit reached. Your credits come back at the next reset."
    if window["status"] == "ahead" and window["projected_limit_date"]:
        return "Ahead of pace. At this rate you will reach the limit before the reset."
    return "On track. You should reach the reset with room to spare."


def usage_for_user(conn: Connection, tenant_id: str, user_id: str,
                   department_id: str | None) -> dict:
    """D-050-06 — the windows a user is bound by, as percentages (no tokens).
    ``conn`` is tenant-scoped."""
    from .governance import budgets as budgets_service

    now = datetime.now(timezone.utc)
    windows: list[dict] = []
    sub = _subscription_row(conn, tenant_id)
    month_start, month_end = budgets_service.period_window("monthly", budgets_service.today())
    allowance = seat_allowance_cents(conn, tenant_id)
    if allowance is not None:
        windows.append(_window(
            key="plan", label="Your monthly credits",
            used_cents=_spent(conn, start=month_start, end=month_end, user_id=user_id),
            limit_cents=allowance, start=month_start, end=month_end, now=now))
    levels: list[tuple[str, str, str, str | None, str | None]] = [
        ("user", "Your budget", user_id, department_id, user_id)]
    if department_id:
        levels.append(("dept", "Your department", department_id, department_id, None))
    levels.append(("org", "Your organization", tenant_id, None, None))
    for level, label, entity, dept, usr in levels:
        budget = budgets_service._budget_row(conn, level=level, department_id=dept,
                                             user_id=usr)
        if budget is None:
            continue
        start, end = budgets_service.period_window(budget["period"], budgets_service.today())
        used = _spent(conn, start=start, end=end,
                      user_id=usr if level == "user" else None,
                      department_id=dept if level == "dept" else None)
        windows.append(_window(key=level, label=label, used_cents=used,
                               limit_cents=Decimal(budget["amount_cents"]),
                               start=start, end=end, now=now))
    primary = next((w for w in windows if w["used_pct"] is not None), None)
    return {
        "plan": ({"name": sub["name"], "modality": sub["modality"],
                  "credits_per_seat": sub["credits_per_seat"]} if sub else None),
        "windows": windows,
        "headline": _headline(primary),
        "blocked": any(w["status"] == "limit_reached" for w in windows),
    }


def usage_overview(conn: Connection, tenant_id: str, *,
                   department_ids: list[str] | None = None) -> dict:
    """Admin view: the organization's windows + every user as a percentage of
    their own limit (plan allowance or user budget). ``conn`` tenant-scoped."""
    from .governance import budgets as budgets_service

    now = datetime.now(timezone.utc)
    start, end = budgets_service.period_window("monthly", budgets_service.today())
    sub = _subscription_row(conn, tenant_id)
    allowance = seat_allowance_cents(conn, tenant_id)
    org_windows: list[dict] = []
    org_spent = _spent(conn, start=start, end=end)
    if sub and sub["modality"] == "seats" and allowance is not None:
        org_windows.append(_window(
            key="plan", label="Included credits this month", used_cents=org_spent,
            limit_cents=allowance * int(sub["seats"] or 0), start=start, end=end, now=now))
    org_budget = budgets_service._budget_row(conn, level="org", department_id=None,
                                             user_id=None)
    if org_budget is not None:
        b_start, b_end = budgets_service.period_window(org_budget["period"],
                                                       budgets_service.today())
        org_windows.append(_window(
            key="org", label="Organization budget",
            used_cents=_spent(conn, start=b_start, end=b_end),
            limit_cents=Decimal(org_budget["amount_cents"]), start=b_start, end=b_end,
            now=now))
    if not org_windows:
        org_windows.append(_window(key="org", label="Organization this month",
                                   used_cents=org_spent, limit_cents=None,
                                   start=start, end=end, now=now))
    spent_by_user = {
        str(r["user_id"]): Decimal(str(r["s"])) for r in conn.execute(
            text("SELECT user_id, sum(cost_billed_cents) AS s FROM spend_ledger "
                 "WHERE occurred_at >= :s AND occurred_at < :e AND user_id IS NOT NULL "
                 "GROUP BY user_id"),
            {"s": start, "e": end + timedelta(days=1)}).mappings()
    }
    budgets_by_user = {
        str(r["user_id"]): Decimal(r["amount_cents"]) for r in conn.execute(text(
            "SELECT user_id, amount_cents FROM budgets WHERE level = 'user' "
            "AND status = 'active' AND period = 'monthly'")).mappings()
    }
    params: dict[str, Any] = {}
    scope = ""
    if department_ids is not None:
        scope = "AND u.department_id = ANY(CAST(:d AS uuid[]))"
        params["d"] = department_ids
    users = conn.execute(
        text("SELECT u.id, u.display_name, u.email, u.status, d.name AS department "
             "FROM users u LEFT JOIN departments d ON d.id = u.department_id "
             f"WHERE u.status IN ('active', 'pending') {scope} ORDER BY u.display_name"),
        params,
    ).mappings().all()
    rows = []
    for user in users:
        uid = str(user["id"])
        limits = [v for v in (allowance, budgets_by_user.get(uid)) if v is not None]
        limit = min(limits) if limits else None
        window = _window(key="user", label="This month",
                         used_cents=spent_by_user.get(uid, Decimal(0)),
                         limit_cents=limit, start=start, end=end, now=now)
        rows.append({"user_id": uid, "display_name": user["display_name"],
                     "email": user["email"], "department": user["department"],
                     "status": user["status"], **{k: window[k] for k in (
                         "used_pct", "used_cents", "limit_cents", "status",
                         "projected_limit_date")}})
    rows.sort(key=lambda r: (r["used_pct"] is None, -(r["used_pct"] or 0)))
    return {
        "plan": subscription_view(conn, tenant_id, for_provider=False),
        "windows": org_windows,
        "users": rows,
        "headline": _headline(next((w for w in org_windows if w["used_pct"] is not None),
                                   None)),
        "period_start": start.isoformat(),
        "period_end": end.isoformat(),
    }
