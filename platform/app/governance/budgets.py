"""Hierarchical budgets org→dept→user (REQ-BUD-002/003/004/013, spec 005).

All amounts are integer USD cents. Sum validation: Σ dept budgets ≤ org
budget; Σ user budgets of a dept ≤ dept budget. Lowering a budget below
the spend already incurred in the current window requires force=true and
is audited (budget.forced_below_spend).
"""
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import uuid as _uuid

from sqlalchemy import text
from sqlalchemy.engine import Connection

from .. import credits
from ..audit import service as audit
from ..auth.service import Principal
from ..errors import not_found, validation_failed


def _credits_text(cents: Decimal | int | float) -> str:
    """Amount for a message an organization reads (spec 047): AI Credits."""
    value = credits.credits_from_cents(cents) or 0.0
    text_value = f"{value:,.2f}"
    if "." in text_value:
        text_value = text_value.rstrip("0").rstrip(".")
    unit = "AI Credit" if value == 1 else credits.UNIT
    return f"{text_value} {unit}"


# --- Period windows (D-GOV-07) ------------------------------------------------

def today() -> date:
    """Current date as the SINGLE clock seam for budget windows.

    budgets.py and spend.py always resolve the current day through this
    function so the rollover test (AC-BUD-010, spec 013 D-013-01) can
    simulate the clock. UTC by design: spend events carry UTC timestamps
    (`spend_ledger.occurred_at`), so the ingestion window (event date)
    and the enforcement window (today) MUST come from the same clock —
    a local-date seam would diverge from UTC counters every evening.
    """
    return datetime.now(timezone.utc).date()


def period_window(period: str, day: date) -> tuple[date, date]:
    """(period_start, period_end) of the window containing `day`."""
    if period == "daily":
        return day, day
    if period == "weekly":
        start = day - timedelta(days=day.weekday())  # Monday
        return start, start + timedelta(days=6)
    if period == "monthly":
        start = day.replace(day=1)
        if day.month == 12:
            end = date(day.year + 1, 1, 1) - timedelta(days=1)
        else:
            end = date(day.year, day.month + 1, 1) - timedelta(days=1)
        return start, end
    raise validation_failed(f"Unknown budget period: {period}")


def _budget_row(
    conn: Connection, *, level: str,
    department_id: str | None = None,
    user_id: str | None = None,
) -> dict | None:
    row = conn.execute(
        text(
            "SELECT id, amount_cents, period, soft_threshold_pct, status "
            "FROM budgets WHERE level = :level AND status = 'active' "
            "AND (department_id IS NULL) = (:dept_null) "
            "AND (user_id IS NULL) = (:user_null) "
            "AND (CAST(:dept AS uuid) IS NULL OR department_id = CAST(:dept AS uuid)) "
            "AND (CAST(:usr AS uuid) IS NULL OR user_id = CAST(:usr AS uuid))"
        ),
        {
            "level": level, "dept": department_id, "usr": user_id,
            "dept_null": department_id is None, "user_null": user_id is None,
        },
    ).mappings().first()
    return dict(row) if row else None


def _spent_in_window(
    conn: Connection, *, level: str, entity_id: str,
    period_start: date, period_end: date,
) -> Decimal | int:
    """Spent of the window. Decimal (milli-centavo) since migration 0029
    (D-GOV-17): budget_counters.spent_cents is numeric(12,3); 0 when the
    window has no counter row yet."""
    row = conn.execute(
        text(
            "SELECT spent_cents FROM budget_counters "
            "WHERE level = :level AND entity_id = CAST(:e AS uuid) "
            "AND period_start = :ps AND period_end = :pe"
        ),
        {"level": level, "e": entity_id, "ps": period_start, "pe": period_end},
    ).mappings().first()
    return row["spent_cents"] if row else 0


def _monthly_spent(conn: Connection, *, level: str, entity_id: str) -> Decimal | int:
    """This month's spend of an entity WITHOUT its own budget.

    Ingestion counts every level's spend whether or not it has a budget,
    into the monthly window by default (spend._bump_counters), so the spend
    is known: an overview that reported 0 here showed "Used $0.00" for a
    user who had spent dollars.
    """
    start, end = period_window("monthly", today())
    return _spent_in_window(
        conn, level=level, entity_id=entity_id,
        period_start=start, period_end=end,
    )


# Which spend_ledger rows belong to a level (RLS already scopes the tenant).
_LEDGER_SCOPE = {
    "org": "TRUE",
    "dept": "department_id = CAST(:e AS uuid)",
    "user": "user_id = CAST(:e AS uuid)",
}


def _window_bounds(period_start: date, period_end: date) -> tuple[datetime, datetime]:
    """Half-open UTC instants of an inclusive window of UTC dates.

    Ingestion buckets an event by ``occurred_at.date()`` in UTC
    (period_window), so the window is [start 00:00 UTC, end+1 00:00 UTC) —
    comparing against ``period_end`` itself would drop its last day.
    """
    return (
        datetime(period_start.year, period_start.month, period_start.day,
                 tzinfo=timezone.utc),
        datetime(period_end.year, period_end.month, period_end.day,
                 tzinfo=timezone.utc) + timedelta(days=1),
    )


def _ledger_spent_in_window(
    conn: Connection, *, level: str, entity_id: str,
    period_start: date, period_end: date,
) -> Decimal:
    """Spend of the window straight from ``spend_ledger`` — the accounting
    source of truth (ADR-014); the counters are its running total."""
    since, until = _window_bounds(period_start, period_end)
    row = conn.execute(
        text(
            "SELECT COALESCE(SUM(cost_billed_cents), 0) AS s FROM spend_ledger "
            f"WHERE {_LEDGER_SCOPE[level]} "
            "AND occurred_at >= :since AND occurred_at < :until"
        ),
        {"e": entity_id, "since": since, "until": until},
    ).mappings().first()
    return Decimal(row["s"])


def _reseed_window_counter(
    conn: Connection, *, level: str, entity_id: str, period: str,
    amount_cents: int,
) -> Decimal:
    """Make the current window's counter equal the ledger and carry the
    budget in force. Called on every budget write.

    Why: ingestion only adds to the window of the period in force WHEN it
    ingests, so a budget created today with a weekly/daily period — or a
    period change (monthly → weekly) — started its window at 0 even when
    the window already had spend, and the cutoff fired late. And
    ``budget_cents`` (what the closed-period history shows) kept the value of
    the window's first spend, e.g. $0 for a budget set later that month.

    The counter key is (tenant, level, entity, period_start): a new window
    may start on the same day as the old one (a monthly window and a daily
    one both start on the 1st), so the row is re-pointed to this window's
    ``period_end`` instead of assuming it is new.

    Race-safe against the spend worker, whose ingestion is a ledger INSERT
    plus this counter's UPSERT in ONE transaction: lock the counter row
    FIRST (FOR UPDATE waits for an in-flight ingestion to commit), then sum
    the ledger in a LATER statement, whose READ COMMITTED snapshot includes
    that ingestion. An ingestion that starts after the lock blocks on the
    row and adds on top of the reseeded value. Summing before locking would
    lose the concurrent spend.
    """
    start, end = period_window(period, today())
    params = {
        "t": _tenant_id(conn), "level": level, "e": entity_id,
        "ps": start, "pe": end, "budget": amount_cents,
    }
    conn.execute(
        text(
            "INSERT INTO budget_counters (tenant_id, level, entity_id, "
            "period_start, period_end, spent_cents, budget_cents) "
            "VALUES (CAST(:t AS uuid), :level, CAST(:e AS uuid), :ps, :pe, "
            "0, :budget) "
            "ON CONFLICT (tenant_id, level, entity_id, period_start) DO NOTHING"
        ),
        params,
    )
    conn.execute(
        text(
            "SELECT 1 FROM budget_counters WHERE tenant_id = CAST(:t AS uuid) "
            "AND level = :level AND entity_id = CAST(:e AS uuid) "
            "AND period_start = :ps FOR UPDATE"
        ),
        params,
    )
    spent = _ledger_spent_in_window(
        conn, level=level, entity_id=entity_id,
        period_start=start, period_end=end,
    )
    conn.execute(
        text(
            "UPDATE budget_counters SET spent_cents = :spent, "
            "budget_cents = :budget, period_end = :pe, updated_at = now() "
            "WHERE tenant_id = CAST(:t AS uuid) AND level = :level "
            "AND entity_id = CAST(:e AS uuid) AND period_start = :ps"
        ),
        {**params, "spent": spent},
    )
    return spent


def _resolve_terms(
    conn: Connection, *, level: str, department_id: str | None,
    user_id: str | None, period: str | None, soft_threshold_pct: int | None,
) -> tuple[str, int]:
    """Period and soft threshold of a budget write.

    A write that omits them keeps the budget's current ones (monthly / 80 %
    for a new budget). The console edits only the amount: with fixed
    defaults every edit silently turned a weekly budget into a monthly one
    and a custom threshold back into 80 %.
    """
    current = _budget_row(
        conn, level=level, department_id=department_id, user_id=user_id,
    )
    resolved_period = period or (current["period"] if current else "monthly")
    period_window(resolved_period, today())  # 422 on an unknown period, before any write
    resolved_pct = (
        soft_threshold_pct if soft_threshold_pct is not None
        else (current["soft_threshold_pct"] if current else 80)
    )
    return resolved_period, resolved_pct


def _upsert(
    conn: Connection, *, level: str,
    department_id: str | None, user_id: str | None,
    amount_cents: int, period: str, soft_threshold_pct: int,
) -> dict:
    existing = conn.execute(
        text(
            "SELECT id FROM budgets WHERE level = :level "
            "AND (department_id IS NULL) = (:dept_null) "
            "AND (user_id IS NULL) = (:user_null) "
            "AND (CAST(:dept AS uuid) IS NULL OR department_id = CAST(:dept AS uuid)) "
            "AND (CAST(:usr AS uuid) IS NULL OR user_id = CAST(:usr AS uuid))"
        ),
        {
            "level": level, "dept": department_id, "usr": user_id,
            "dept_null": department_id is None, "user_null": user_id is None,
        },
    ).mappings().first()
    if existing is not None:
        conn.execute(
            text(
                "UPDATE budgets SET amount_cents = :amount, period = :period, "
                "soft_threshold_pct = :pct, status = 'active', updated_at = now() "
                "WHERE id = CAST(:id AS uuid)"
            ),
            {"amount": amount_cents, "period": period, "pct": soft_threshold_pct,
             "id": str(existing["id"])},
        )
        result = {"id": str(existing["id"]), "created": False}
    else:
        inserted = conn.execute(
            text(
                "INSERT INTO budgets (tenant_id, level, department_id, user_id, "
                "amount_cents, period, soft_threshold_pct) "
                "VALUES (CAST(:t AS uuid), :level, CAST(:dept AS uuid), "
                "CAST(:usr AS uuid), :amount, :period, :pct) RETURNING id"
            ),
            {
                "t": _tenant_id(conn), "level": level, "dept": department_id,
                "usr": user_id, "amount": amount_cents, "period": period,
                "pct": soft_threshold_pct,
            },
        ).mappings().first()
        result = {"id": str(inserted["id"]), "created": True}
    _reseed_window_counter(
        conn, level=level,
        entity_id=user_id or department_id or _tenant_id(conn),
        period=period, amount_cents=amount_cents,
    )
    result["soft_threshold_pct"] = soft_threshold_pct
    return result


def _tenant_id(conn: Connection) -> str:
    row = conn.execute(text("SELECT id FROM tenants")).mappings().first()
    return str(row["id"])


def _actor_role(principal: Principal) -> str:
    return principal.role_keys[0] if principal.role_keys else "user"


def _audit_update(conn: Connection, principal: Principal, level: str,
                  department_id: str | None, user_id: str | None,
                  amount_cents: int, period: str) -> None:
    audit.emit(
        conn, tenant_id=principal.tenant_id, actor_role=_actor_role(principal),
        action="budget.updated", actor_id=principal.user_id,
        target_type="budget", target_id=level,
        payload={"level": level, "department_id": department_id,
                 "user_id": user_id, "amount_cents": amount_cents,
                 "period": period},
    )


def _check_force_below_spend(
    conn: Connection, principal: Principal, *, level: str,
    department_id: str | None, user_id: str | None,
    amount_cents: int, period: str, force: bool,
) -> None:
    """REQ-BUD-013: lowering below current-window spend needs force=true.

    The spend comes from the ledger, not the counter: with a new period the
    counter of the new window does not exist yet (it is reseeded right after
    this check), and reading it as 0 waved through a budget already below
    what the window had spent.
    """
    entity = user_id or department_id or _tenant_id(conn)
    start, end = period_window(period, today())
    spent = _ledger_spent_in_window(
        conn, level=level, entity_id=entity,
        period_start=start, period_end=end,
    )
    if amount_cents < spent and not force:
        raise validation_failed(
            f"Budget ({_credits_text(amount_cents)}) is below the spend already "
            f"incurred this period ({_credits_text(spent)}). Pass force=true to "
            "confirm (the decision is audited)."
        )
    if amount_cents < spent and force:
        audit.emit(
            conn, tenant_id=principal.tenant_id,
            actor_role=_actor_role(principal),
            action="budget.forced_below_spend", actor_id=principal.user_id,
            target_type="budget", target_id=level,
            payload={"level": level, "department_id": department_id,
                     "user_id": user_id, "amount_cents": amount_cents,
                     "spent_cents": float(spent)},  # Decimal no es JSON-safe
        )


def _check_force_below_allocations(
    conn: Connection, principal: Principal, *, level: str, department_id: str | None,
    amount_cents: int, allocated_cents, force: bool, children: str, parent: str, remedy: str,
) -> None:
    """A parent budget below what it already handed out to the level below (departments of the
    organization, people of a department) leaves them over-allocated. Like a budget below the
    spend it is the admin's call — an emergency cut must stay possible — so it needs force=true
    and is audited as budget.forced_below_allocations; the parent's own limit still applies
    first at enforcement."""
    if amount_cents >= allocated_cents:
        return
    if not force:
        raise validation_failed(
            f"{children} add up to {_credits_text(allocated_cents)}, "
            f"{_credits_text(allocated_cents - amount_cents)} more than the new {parent} "
            f"({_credits_text(amount_cents)}). {remedy}, or pass force=true to confirm "
            "(the decision is audited)."
        )
    audit.emit(
        conn, tenant_id=principal.tenant_id,
        actor_role=_actor_role(principal),
        action="budget.forced_below_allocations", actor_id=principal.user_id,
        target_type="budget", target_id=level,
        payload={"level": level, "department_id": department_id,
                 "amount_cents": amount_cents,
                 "allocated_cents": int(allocated_cents)},
    )


# --- Public API ----------------------------------------------------------------

def set_org_budget(
    conn: Connection, principal: Principal, *,
    amount_cents: int, period: str | None = None,
    soft_threshold_pct: int | None = None, force: bool = False,
) -> dict:
    period, soft_threshold_pct = _resolve_terms(
        conn, level="org", department_id=None, user_id=None,
        period=period, soft_threshold_pct=soft_threshold_pct,
    )
    # REQ-BUD-002 seen from above: the organization budget may drop below what is already
    # allocated to departments only with force=true (audited as budget.forced_below_allocations);
    # set_dept_budget checks the same invariant from below, without that escape.
    allocated = conn.execute(
        text("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM budgets "
             "WHERE level = 'dept' AND status = 'active'")
    ).mappings().first()["s"]
    _check_force_below_allocations(
        conn, principal, level="org", department_id=None,
        amount_cents=amount_cents, allocated_cents=allocated, force=force,
        children="Department budgets", parent="organization budget",
        remedy="Lower the department budgets first",
    )
    _check_force_below_spend(
        conn, principal, level="org", department_id=None, user_id=None,
        amount_cents=amount_cents, period=period, force=force,
    )
    result = _upsert(
        conn, level="org", department_id=None, user_id=None,
        amount_cents=amount_cents, period=period,
        soft_threshold_pct=soft_threshold_pct,
    )
    _audit_update(conn, principal, "org", None, None, amount_cents, period)
    result.update({"level": "org", "amount_cents": amount_cents,
                   "period": period})
    return result


def set_dept_budget(
    conn: Connection, principal: Principal, *,
    department_id: str, amount_cents: int, period: str | None = None,
    soft_threshold_pct: int | None = None, force: bool = False,
) -> dict:
    dept = conn.execute(
        text("SELECT id FROM departments WHERE id = CAST(:d AS uuid)"),
        {"d": department_id},
    ).mappings().first()
    if dept is None:
        raise not_found("Department not found.")
    period, soft_threshold_pct = _resolve_terms(
        conn, level="dept", department_id=department_id, user_id=None,
        period=period, soft_threshold_pct=soft_threshold_pct,
    )
    org = _budget_row(conn, level="org")
    if org is None:
        raise validation_failed(
            "The organization has no budget yet; set it first (REQ-BUD-001)."
        )
    # REQ-BUD-002: Σ dept budgets (with the new value) ≤ org budget.
    old = _budget_row(conn, level="dept", department_id=department_id)
    old_amount = old["amount_cents"] if old else 0
    total = conn.execute(
        text("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM budgets "
             "WHERE level = 'dept' AND status = 'active'")
    ).mappings().first()["s"]
    if total - old_amount + amount_cents > org["amount_cents"]:
        excess = total - old_amount + amount_cents - org["amount_cents"]
        raise validation_failed(
            f"Department budgets would exceed the organization budget by "
            f"{_credits_text(excess)} (Σ departments = "
            f"{_credits_text(total - old_amount + amount_cents)} > organization = "
            f"{_credits_text(org['amount_cents'])})."
        )
    # REQ-BUD-003 seen from above: the department budget may drop below what is already
    # allocated to its people only with force=true (audited); set_user_budget checks the same
    # invariant from below.
    allocated = conn.execute(
        text("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM budgets "
             "WHERE level = 'user' AND status = 'active' "
             "AND department_id = CAST(:d AS uuid)"),
        {"d": department_id},
    ).mappings().first()["s"]
    _check_force_below_allocations(
        conn, principal, level="dept", department_id=department_id,
        amount_cents=amount_cents, allocated_cents=allocated, force=force,
        children="User budgets of the department", parent="department budget",
        remedy="Lower those user budgets first",
    )
    _check_force_below_spend(
        conn, principal, level="dept", department_id=department_id,
        user_id=None, amount_cents=amount_cents, period=period, force=force,
    )
    result = _upsert(
        conn, level="dept", department_id=department_id, user_id=None,
        amount_cents=amount_cents, period=period,
        soft_threshold_pct=soft_threshold_pct,
    )
    _audit_update(conn, principal, "dept", department_id, None,
                  amount_cents, period)
    result.update({"level": "dept", "department_id": department_id,
                   "amount_cents": amount_cents, "period": period})
    return result


def set_user_budget(
    conn: Connection, principal: Principal, *,
    user_id: str, amount_cents: int, period: str | None = None,
    soft_threshold_pct: int | None = None, force: bool = False,
) -> dict:
    user = conn.execute(
        text("SELECT id, department_id FROM users WHERE id = CAST(:u AS uuid)"),
        {"u": user_id},
    ).mappings().first()
    if user is None:
        raise not_found("User not found.")
    if not user["department_id"]:
        raise validation_failed("The user has no department; user budgets "
                                "are scoped to a department.")
    dept_id = str(user["department_id"])
    period, soft_threshold_pct = _resolve_terms(
        conn, level="user", department_id=dept_id, user_id=user_id,
        period=period, soft_threshold_pct=soft_threshold_pct,
    )
    dept = _budget_row(conn, level="dept", department_id=dept_id)
    if dept is None:
        raise validation_failed(
            "The user's department has no budget yet; set it first."
        )
    # REQ-BUD-003: Σ user budgets of the dept (with the new value) ≤ dept.
    old = _budget_row(conn, level="user", department_id=dept_id, user_id=user_id)
    old_amount = old["amount_cents"] if old else 0
    total = conn.execute(
        text(
            "SELECT COALESCE(SUM(amount_cents), 0) AS s FROM budgets "
            "WHERE level = 'user' AND status = 'active' "
            "AND department_id = CAST(:d AS uuid)"
        ),
        {"d": dept_id},
    ).mappings().first()["s"]
    if total - old_amount + amount_cents > dept["amount_cents"]:
        excess = total - old_amount + amount_cents - dept["amount_cents"]
        raise validation_failed(
            f"User budgets of the department would exceed the department "
            f"budget by {_credits_text(excess)}."
        )
    _check_force_below_spend(
        conn, principal, level="user", department_id=dept_id,
        user_id=user_id, amount_cents=amount_cents, period=period,
        force=force,
    )
    result = _upsert(
        conn, level="user", department_id=dept_id, user_id=user_id,
        amount_cents=amount_cents, period=period,
        soft_threshold_pct=soft_threshold_pct,
    )
    _audit_update(conn, principal, "user", dept_id, user_id,
                  amount_cents, period)
    result.update({"level": "user", "department_id": dept_id,
                   "user_id": user_id, "amount_cents": amount_cents,
                   "period": period})
    return result


def _cents_out(value: Decimal | int | float) -> int | float:
    """Monto en centavos JSON-safe (D-GOV-17): int si es entero (contrato
    previo de la API/bundle), float solo si hay fracción sub-centavo."""
    if value == int(value):
        return int(value)
    return float(value)


@dataclass
class LevelStatus:
    level: str
    budget_cents: int | None
    spent_cents: Decimal | int  # milli-centavo (D-GOV-17, migración 0029)
    period: str
    cutoff: bool

    def as_dict(self) -> dict:
        return {
            "level": self.level,
            "budget_cents": self.budget_cents,
            # JSON-safe: int cuando el monto es entero (contrato previo,
            # ej. bundle AC-GOH-002 exige int) y float SOLO si la fracción
            # sub-centavo existe (D-GOV-17).
            "spent_cents": _cents_out(self.spent_cents),
            "remaining_cents": (
                _cents_out(self.budget_cents - self.spent_cents)
                if self.budget_cents is not None else None
            ),
            "period": self.period,
            "cutoff": self.cutoff,
        }


def _level_status(
    conn: Connection, *, level: str, entity_id: str,
    department_id: str | None = None, user_id: str | None = None,
) -> LevelStatus:
    budget = _budget_row(
        conn, level=level, department_id=department_id, user_id=user_id
    )
    if budget is None:
        return LevelStatus(level, None, 0, "monthly", False)
    start, end = period_window(budget["period"], today())
    spent = _spent_in_window(
        conn, level=level, entity_id=entity_id,
        period_start=start, period_end=end,
    )
    # A budget ROW is an explicit budget, even at 0 cents: cutoff is
    # spent >= amount, exactly like the enforcement path (spend.py
    # enforce_tenant). The old `amount_cents > 0` guard conflated
    # "budget 0" with "no budget" (budget is None here) and made
    # GET /api/budgets/me report cutoff=false while the spend worker
    # had already cut the user off (AC-GOV-012, edge amount=0,
    # gap B-1 t_ac2d2611).
    return LevelStatus(
        level, budget["amount_cents"], spent, budget["period"],
        spent >= budget["amount_cents"],
    )


def status_for_user(
    conn: Connection, tenant_id: str, user_id: str,
    department_id: str | None,
) -> dict:
    """GET /api/budgets/me (REQ-GOV-012)."""
    user = _level_status(
        conn, level="user", entity_id=user_id,
        department_id=department_id, user_id=user_id,
    )
    dept = (
        _level_status(conn, level="dept", entity_id=department_id,
                      department_id=department_id)
        if department_id else LevelStatus("dept", None, 0, "monthly", False)
    )
    org = _level_status(conn, level="org", entity_id=tenant_id)
    cutoff_level = next(
        (s.level for s in (user, dept, org) if s.cutoff), None
    )
    return {
        "user": user.as_dict(),
        "department": dept.as_dict(),
        "organization": org.as_dict(),
        "cutoff": cutoff_level is not None,
        "cutoff_level": cutoff_level,
    }


def overview(conn: Connection, tenant_id: str) -> dict:
    """Org overview (REQ-BUD-004): per-level budget/spent + unassigned.

    Departments WITHOUT a budget are listed too (spec 013 D-013-07,
    AC-ORG-001): budget_cents is null until PUT /api/budgets/dept/{id}.
    """
    org = _level_status(conn, level="org", entity_id=tenant_id)
    # LEFT JOIN: every department shows up, budget or not (D-013-07).
    dept_rows = conn.execute(
        text(
            "SELECT d.id AS department_id, d.name, b.amount_cents, b.period "
            "FROM departments d LEFT JOIN budgets b "
            "  ON b.department_id = d.id AND b.level = 'dept' "
            "  AND b.status = 'active' "
            "ORDER BY d.name"
        )
    ).mappings()
    # t_6b40c758 (QA F3): per-user budgets nested under each department —
    # the read path the console needs to edit them (PUT /api/budgets/user/
    # {id}) and to surface Σ user budgets vs dept, mirroring Σ dept vs org
    # (REQ-BUD-003). Users are grouped by their CURRENT department.
    user_budget_rows = conn.execute(
        text(
            "SELECT user_id, amount_cents, period FROM budgets "
            "WHERE level = 'user' AND status = 'active'"
        )
    ).mappings()
    budget_by_user = {str(r["user_id"]): r for r in user_budget_rows}
    users_by_dept: dict[str, list[dict]] = {}
    for u in conn.execute(
        text(
            "SELECT id, email, display_name, department_id FROM users "
            "ORDER BY email"
        )
    ).mappings():
        if u["department_id"] is None:
            continue  # user budgets are scoped to a department
        uid = str(u["id"])
        b = budget_by_user.get(uid)
        if b is not None:
            b_start, b_end = period_window(b["period"], today())
            b_spent = _spent_in_window(
                conn, level="user", entity_id=uid,
                period_start=b_start, period_end=b_end,
            )
        else:
            # No own budget: still show what the user spent this month (the
            # dept/org budgets that DO apply count it).
            b_spent = _monthly_spent(conn, level="user", entity_id=uid)
        users_by_dept.setdefault(str(u["department_id"]), []).append({
            "user_id": uid,
            "email": u["email"],
            "display_name": u["display_name"],
            # null until PUT /api/budgets/user/{id} assigns one.
            "budget_cents": b["amount_cents"] if b is not None else None,
            "period": b["period"] if b is not None else None,
            "spent_cents": b_spent,
        })
    departments = []
    dept_total = 0
    for r in dept_rows:
        if r["amount_cents"] is not None:
            dept_total += r["amount_cents"]
        start, end = period_window(r["period"] or "monthly", today())
        spent = (
            _spent_in_window(
                conn, level="dept", entity_id=str(r["department_id"]),
                period_start=start, period_end=end,
            )
            if r["amount_cents"] is not None
            else _monthly_spent(conn, level="dept",
                                entity_id=str(r["department_id"]))
        )
        dept_id = str(r["department_id"])
        dept_users = users_by_dept.get(dept_id, [])
        departments.append({
            "department_id": dept_id,
            "name": r["name"],
            "budget_cents": r["amount_cents"],
            "period": r["period"],
            "spent_cents": spent,
            "members": len(dept_users),
            "users": dept_users,
            "user_budgets_total_cents": sum(
                u["budget_cents"] for u in dept_users
                if u["budget_cents"] is not None
            ),
        })
    return {
        "organization": org.as_dict(),
        "departments": departments,
        "dept_budgets_total_cents": dept_total,
        "unassigned_cents": (
            org.budget_cents - dept_total
            if org.budget_cents is not None else None
        ),
    }


def history(
    conn: Connection, *, scope_depts: list[str] | None = None, limit: int = 12,
) -> dict:
    """GET /api/budgets/history (REQ-BUD-012, spec 013 D-013-03).

    CLOSED windows only (period_end < today): budget vs spent per level
    (org / departments / users) plus a per-model breakdown taken from the
    ledger for the same window, so each level reconciles with the sum of
    spend_ledger rows in that window (AC-013-012).

    scope_depts: None = whole tenant (org_admin); a list = dept_admin
    scope (org block omitted; departments, users and models filtered to
    the scoped departments).
    """
    counters = conn.execute(
        text(
            "SELECT level, entity_id, period_start, period_end, "
            "spent_cents, budget_cents FROM budget_counters "
            "WHERE period_end < :today "
            "ORDER BY period_start DESC, period_end DESC"
        ),
        {"today": today()},
    ).mappings()

    dept_names = {
        str(r["id"]): r["name"]
        for r in conn.execute(text("SELECT id, name FROM departments")).mappings()
    }
    user_meta = {
        str(r["id"]): (
            r["display_name"],
            str(r["department_id"]) if r["department_id"] else None,
        )
        for r in conn.execute(
            text("SELECT id, display_name, department_id FROM users")
        ).mappings()
    }

    windows: dict[tuple[date, date], dict] = {}
    for r in counters:
        key = (r["period_start"], r["period_end"])
        w = windows.setdefault(key, {
            "period_start": r["period_start"].isoformat(),
            "period_end": r["period_end"].isoformat(),
            "organization": None,
            "departments": [],
            "users": [],
        })
        entity = str(r["entity_id"])
        if r["level"] == "org":
            if scope_depts is None:
                w["organization"] = {
                    "budget_cents": r["budget_cents"],
                    "spent_cents": _cents_out(r["spent_cents"]),
                }
        elif r["level"] == "dept":
            if scope_depts is None or entity in scope_depts:
                w["departments"].append({
                    "department_id": entity,
                    "name": dept_names.get(entity),
                    "budget_cents": r["budget_cents"],
                    "spent_cents": _cents_out(r["spent_cents"]),
                })
        else:  # user
            display_name, user_dept = user_meta.get(entity, (None, None))
            if scope_depts is None or user_dept in scope_depts:
                w["users"].append({
                    "user_id": entity,
                    "display_name": display_name,
                    "department_id": user_dept,
                    "budget_cents": r["budget_cents"],
                    "spent_cents": _cents_out(r["spent_cents"]),
                })

    out = []
    for (ps, pe), w in sorted(windows.items(), key=lambda kv: kv[0],
                              reverse=True)[: max(1, int(limit))]:
        model_sql = (
            "SELECT model_name, SUM(cost_billed_cents) AS s "
            "FROM spend_ledger "
            "WHERE occurred_at::date >= :ps AND occurred_at::date <= :pe "
        )
        params: dict = {"ps": ps, "pe": pe}
        if scope_depts is not None:
            model_sql += "AND department_id = ANY(CAST(:depts AS uuid[])) "
            params["depts"] = [_uuid.UUID(d) for d in scope_depts]
        model_sql += "GROUP BY model_name ORDER BY s DESC, model_name"
        w["by_model"] = [
            {"model_name": r["model_name"], "spent_cents": _cents_out(r["s"])}
            for r in conn.execute(text(model_sql), params).mappings()
        ]
        out.append(w)
    return {"periods": out}
