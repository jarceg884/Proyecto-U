"use client";

/**
 * A client's subscription (spec 050, D-050-04/05) on the tenant detail page:
 * its plan (seats in use, AI Credits included per user), what the plan earns
 * with this client, and the billing preview of a month — revenue from the
 * plan, the vendors' cost from the spend ledger and the margin. The provider
 * changes the plan / seats or cancels the subscription from here.
 *
 * Every amount in USD and AI Credits (D-047-09). Months are UTC calendar
 * months as the API sends them (no browser clock: no hydration mismatch).
 */
import { useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api-client";
import { DualAmount } from "@/components/dual-amount";
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  ConfirmDialog,
  Dialog,
  ErrorState,
  Field,
  Input,
  Progress,
  Select,
  useToast,
} from "@/components/ui";
import { centsToCredits, credits, usd } from "@/lib/format";
import {
  dayLabel,
  errorMessage,
  monthLabel,
  monthsUpTo,
  parseWhole,
  pct,
  seatRange,
} from "@/lib/economy-format";
import type {
  Billing,
  LoadError,
  Plan,
  PlansResponse,
  TenantSubscriptionResponse,
} from "@/lib/economy-types";

function Money({
  cents,
  perUsd,
  emphasis = false,
  align = "right",
}: {
  cents: number | null | undefined;
  perUsd: number | null;
  emphasis?: boolean;
  align?: "left" | "right";
}) {
  return (
    <DualAmount
      cents={cents}
      creditsValue={centsToCredits(cents, perUsd)}
      emphasis={emphasis}
      align={align}
    />
  );
}

const MODEL_LABEL: Record<Billing["billing_model"], string> = {
  seats: "Seats",
  platform: "Platform",
  usage: "Usage",
};

export function SubscriptionCard({
  slug,
  initial,
  initialError,
  className = "",
}: {
  slug: string;
  initial: TenantSubscriptionResponse | null;
  initialError: LoadError | null;
  className?: string;
}) {
  const toast = useToast();
  const [data, setData] = useState<TenantSubscriptionResponse | null>(initial);
  const [error, setError] = useState<LoadError | null>(initialError);
  // The month list hangs from the month the API sent first (server clock).
  const [anchorMonth] = useState<string | null>(initial?.billing.month ?? null);
  const [month, setMonth] = useState<string | null>(initial?.billing.month ?? null);
  const [loading, setLoading] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [plansError, setPlansError] = useState<string | null>(null);
  const [planId, setPlanId] = useState("");
  const [seatsText, setSeatsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [canceling, setCanceling] = useState(false);

  const base = `/api/admin/tenants/${encodeURIComponent(slug)}/subscription`;

  async function load(nextMonth: string | null) {
    setLoading(true);
    try {
      const fresh = await api<TenantSubscriptionResponse>(
        nextMonth ? `${base}?month=${nextMonth}` : base,
      );
      setData(fresh);
      setError(null);
      setMonth(fresh.billing.month);
    } catch (cause) {
      setError({
        status: 500,
        reason: "unknown",
        message: errorMessage(cause, "The subscription could not be loaded."),
      });
    } finally {
      setLoading(false);
    }
  }

  async function openDialog() {
    setDialogOpen(true);
    setSaveError(null);
    const sub = data?.subscription ?? null;
    setPlanId(sub?.plan_id ?? "");
    setSeatsText(sub?.seats != null ? String(sub.seats) : "");
    if (plans === null) {
      try {
        const list = await api<PlansResponse>("/api/admin/plans");
        const active = list.plans.filter((p) => p.status === "active");
        setPlans(active);
        setPlansError(null);
        if (!sub && active.length) selectPlan(active[0]);
      } catch (cause) {
        setPlansError(errorMessage(cause, "Plans could not be loaded."));
      }
    }
  }

  function selectPlan(plan: Plan | undefined) {
    if (!plan) {
      setPlanId("");
      return;
    }
    setPlanId(plan.id);
    if (plan.modality === "seats") {
      // Proposal: the seats the client has on this plan, else one per user
      // it already has (never below the plan's minimum).
      const used = data?.users ?? data?.subscription?.seats_used ?? 1;
      const current = data?.subscription?.plan_id === plan.id ? data.subscription.seats : null;
      const floor = Math.max(plan.min_seats || 1, used, 1);
      setSeatsText(String(current ?? floor));
    } else {
      setSeatsText("");
    }
  }

  const selected = plans?.find((p) => p.id === planId) ?? null;
  const seatsN = parseWhole(seatsText);
  const usersToday = data?.users ?? data?.subscription?.seats_used ?? null;
  let seatsProblem: string | null = null;
  if (selected?.modality === "seats") {
    const min = Math.max(selected.min_seats || 1, 1);
    if (seatsN === null || !Number.isFinite(seatsN)) seatsProblem = "A whole number of seats.";
    else if (seatsN < min) seatsProblem = `This plan starts at ${min} seats.`;
    else if (usersToday !== null && seatsN < usersToday) {
      seatsProblem = `The client has ${usersToday} users: choose at least ${usersToday} seats.`;
    }
    else if (selected.max_seats != null && seatsN > selected.max_seats) {
      seatsProblem = `This plan allows up to ${selected.max_seats} seats.`;
    }
  }

  async function save() {
    if (!selected || seatsProblem) return;
    setSaving(true);
    setSaveError(null);
    try {
      const fresh = await api<TenantSubscriptionResponse>(base, {
        method: "PUT",
        body: {
          plan_id: selected.id,
          seats: selected.modality === "seats" ? seatsN : null,
        },
      });
      setData(fresh);
      setMonth(fresh.billing.month);
      setError(null);
      setDialogOpen(false);
      toast.push("success", `Plan set: ${selected.name}.`);
    } catch (cause) {
      setSaveError(errorMessage(cause, "The plan could not be set."));
    } finally {
      setSaving(false);
    }
  }

  async function cancelSubscription() {
    setCanceling(true);
    try {
      await api(base, { method: "DELETE" });
      setConfirmCancel(false);
      toast.push("success", "Subscription canceled: usage is billed at the client's margin.");
      await load(anchorMonth);
    } catch (cause) {
      toast.push("error", errorMessage(cause, "The subscription could not be canceled."));
    } finally {
      setCanceling(false);
    }
  }

  const sub = data?.subscription ?? null;
  const billing = data?.billing ?? null;
  const perUsd = billing?.credits_per_usd ?? sub?.economics.credits_per_usd ?? null;
  const seatsFull = sub?.modality === "seats" && sub.seats !== null && sub.seats_used >= sub.seats;

  return (
    <Card className={className}>
      <CardHeader
        title="Plan and billing"
        description="The client's subscription, what it earns and the billing of the month. The organization sees its plan and usage in AI Credits only."
        actions={
          <>
            {sub ? (
              <Button variant="ghost" size="sm" onClick={() => setConfirmCancel(true)}>
                Cancel subscription
              </Button>
            ) : null}
            <Button variant={sub ? "secondary" : "primary"} size="sm" onClick={() => void openDialog()}>
              {sub ? "Change plan" : "Choose plan"}
            </Button>
          </>
        }
      />
      {error && !data ? (
        <ErrorState error={error} onRetry={() => void load(month)} context="GET subscription" />
      ) : (
        <CardBody className="grid gap-6 lg:grid-cols-2">
          {/* --- the plan */}
          <section aria-label="Plan" className="space-y-4">
            {sub ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-base font-semibold text-foreground">{sub.plan_name}</p>
                  <Badge tone={sub.modality === "seats" ? "info" : "accent"}>
                    {sub.modality === "seats" ? "Seats" : "Platform"}
                  </Badge>
                </div>
                {sub.modality === "seats" ? (
                  <>
                    <div className="space-y-1.5">
                      <div className="flex items-baseline justify-between text-sm">
                        <span className="text-muted">Seats in use</span>
                        <span className="tabular-nums text-foreground">
                          {sub.seats_used} of {sub.seats}
                        </span>
                      </div>
                      <Progress
                        pct={Math.min(100, sub.seats ? Math.round((sub.seats_used / sub.seats) * 100) : 0)}
                        tone={seatsFull ? "warning" : "accent"}
                      />
                      {seatsFull ? (
                        <p className="text-xs text-warning">
                          All seats are in use: the client&apos;s admins cannot invite more users
                          until you add seats.
                        </p>
                      ) : null}
                    </div>
                    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
                      <div>
                        <dt className="text-xs uppercase tracking-wider text-faint">Price per seat</dt>
                        <dd className="mt-1">
                          <Money cents={sub.seat_price_cents} perUsd={perUsd} align="left" />
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs uppercase tracking-wider text-faint">Per user / month</dt>
                        <dd className="mt-1 tabular-nums">{credits(sub.credits_per_seat)}</dd>
                      </div>
                      <div>
                        <dt className="text-xs uppercase tracking-wider text-faint">Included / month</dt>
                        <dd className="mt-1 tabular-nums">{credits(sub.included_credits)}</dd>
                      </div>
                      <div>
                        <dt className="text-xs uppercase tracking-wider text-faint">Plan range</dt>
                        <dd className="mt-1">{seatRange(sub.min_seats, sub.max_seats)}</dd>
                      </div>
                    </dl>
                    <p className="rounded-lg bg-success-soft px-3.5 py-2.5 text-xs font-medium text-success">
                      With {sub.seats} seats: {usd(sub.economics.revenue_cents)} billed a month,
                      at least {usd(sub.economics.min_margin_cents)} margin (
                      {pct(sub.economics.margin_pct)}) — up to{" "}
                      {usd(sub.economics.max_cost_cents)} vendor cost if every user spends every
                      credit.
                    </p>
                  </>
                ) : (
                  <>
                    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
                      <div>
                        <dt className="text-xs uppercase tracking-wider text-faint">Platform fee</dt>
                        <dd className="mt-1">
                          <Money cents={sub.platform_fee_cents} perUsd={perUsd} align="left" />
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs uppercase tracking-wider text-faint">Per 1,000 AI Credits</dt>
                        <dd className="mt-1">
                          <Money cents={sub.credit_price_cents_per_1000} perUsd={perUsd} align="left" />
                        </dd>
                      </div>
                    </dl>
                    <p className="rounded-lg bg-success-soft px-3.5 py-2.5 text-xs font-medium text-success">
                      Margin {usd(sub.economics.margin_cents_per_1000_credits)} per 1,000 AI Credits
                      consumed ({pct(sub.economics.margin_pct_on_credits)}), plus the platform fee.
                      The client assigns its credits with budgets; the plan sets no limit.
                    </p>
                  </>
                )}
                <p className="text-xs text-muted">
                  Since {dayLabel(sub.started_at)}
                  {sub.updated_by ? ` · last change by ${sub.updated_by}` : ""} ·{" "}
                  <Link href="/plans" className="text-accent hover:underline">
                    Plans & pricing
                  </Link>
                </p>
              </>
            ) : (
              <div className="rounded-lg border border-dashed border-border-subtle px-4 py-6 text-center">
                <p className="text-sm font-semibold text-foreground">No plan</p>
                <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-muted">
                  Usage is billed at the client&apos;s margin. Choose a seats plan (AI Credits
                  included per user) or a platform plan (fee + AI Credits consumed).
                </p>
              </div>
            )}
          </section>

          {/* --- billing of the month */}
          {billing ? (
            <section aria-label="Billing of the month" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-foreground">Billing</p>
                  <Badge>{MODEL_LABEL[billing.billing_model]}</Badge>
                </div>
                {anchorMonth ? (
                  <label className="flex items-center gap-2 text-xs text-muted">
                    <span>Month</span>
                    <span className="w-44">
                      <Select
                        aria-label="Billing month"
                        value={month ?? anchorMonth}
                        disabled={loading}
                        onChange={(e) => void load(e.target.value)}
                      >
                        {monthsUpTo(anchorMonth, 6).map((m) => (
                          <option key={m} value={m}>
                            {monthLabel(m)}
                          </option>
                        ))}
                      </Select>
                    </span>
                  </label>
                ) : null}
              </div>
              <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle">
                {billing.lines.map((line) => (
                  <li key={line.label} className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-sm">
                    <span className="text-muted">{line.label}</span>
                    <Money cents={line.amount_cents} perUsd={perUsd} />
                  </li>
                ))}
              </ul>
              <dl className="grid grid-cols-3 gap-3 rounded-lg bg-surface-alt/60 px-3.5 py-3">
                <div>
                  <dt className="text-[11px] uppercase tracking-wider text-faint">Revenue</dt>
                  <dd className="mt-1">
                    <Money cents={billing.revenue_cents} perUsd={perUsd} align="left" emphasis />
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] uppercase tracking-wider text-faint">Vendors&apos; cost</dt>
                  <dd className="mt-1">
                    <Money cents={billing.base_cost_cents} perUsd={perUsd} align="left" />
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] uppercase tracking-wider text-faint">
                    Margin · {pct(billing.margin_pct)}
                  </dt>
                  <dd className={`mt-1 ${billing.margin_cents < 0 ? "text-danger" : ""}`}>
                    <Money cents={billing.margin_cents} perUsd={perUsd} align="left" />
                  </dd>
                </div>
              </dl>
              <p className="text-xs text-muted">
                {credits(billing.credits_used)} used
                {billing.included_credits !== null
                  ? ` of ${credits(billing.included_credits)} included`
                  : ""}{" "}
                · {billing.requests.toLocaleString("en-US")} requests ·{" "}
                {dayLabel(billing.period_start)} – {dayLabel(billing.period_end)} (UTC)
              </p>
            </section>
          ) : null}
        </CardBody>
      )}

      <Dialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title={sub ? "Change plan" : "Choose plan"}
        description="Takes effect now. A seats plan caps the users and gives each one the plan's AI Credits every month."
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={!selected || !!seatsProblem}
              onClick={() => void save()}
            >
              Save
            </Button>
          </>
        }
      >
        {plansError ? (
          <p role="alert" className="text-sm text-danger">
            {plansError}
          </p>
        ) : plans === null ? (
          <p className="text-sm text-muted">Loading plans…</p>
        ) : plans.length === 0 ? (
          <p className="text-sm text-muted">
            There are no active plans yet.{" "}
            <Link href="/plans" className="text-accent hover:underline">
              Create one in Plans & pricing
            </Link>
            .
          </p>
        ) : (
          <div className="space-y-4">
            <Field label="Plan" htmlFor="sub-plan">
              <Select
                id="sub-plan"
                value={planId}
                onChange={(e) => selectPlan(plans.find((p) => p.id === e.target.value))}
              >
                <option value="" disabled>
                  Select a plan
                </option>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} —{" "}
                    {p.modality === "seats"
                      ? `${usd(p.seat_price_cents)} per seat, ${credits(p.credits_per_seat)} each`
                      : `${usd(p.platform_fee_cents)} fee + ${usd(p.credit_price_cents_per_1000)} per 1,000 AI Credits`}
                  </option>
                ))}
              </Select>
            </Field>
            {selected?.modality === "seats" ? (
              <Field
                label="Seats"
                htmlFor="sub-seats"
                hint={`${seatRange(selected.min_seats, selected.max_seats)} · ${
                  usersToday ?? "—"
                } users today: each user takes a seat.`}
                error={seatsProblem}
              >
                <Input
                  id="sub-seats"
                  inputMode="numeric"
                  value={seatsText}
                  onChange={(e) => setSeatsText(e.target.value)}
                />
              </Field>
            ) : null}
            {selected && !seatsProblem ? (
              <p className="rounded-lg bg-surface-alt px-3.5 py-2.5 text-xs leading-relaxed text-muted">
                {selected.modality === "seats"
                  ? `${seatsN} seats × ${usd(selected.seat_price_cents)} = ${usd(
                      (selected.seat_price_cents ?? 0) * (seatsN ?? 0),
                    )} a month · ${credits((selected.credits_per_seat ?? 0) * (seatsN ?? 0))} included.`
                  : `${usd(selected.platform_fee_cents)} a month + ${usd(
                      selected.credit_price_cents_per_1000,
                    )} per 1,000 AI Credits consumed. The client assigns its credits with budgets.`}
              </p>
            ) : null}
            {saveError ? (
              <p role="alert" className="rounded-lg bg-danger-soft px-3.5 py-2.5 text-xs text-danger">
                {saveError}
              </p>
            ) : null}
          </div>
        )}
      </Dialog>

      <ConfirmDialog
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        onConfirm={() => void cancelSubscription()}
        loading={canceling}
        title="Cancel subscription"
        message="The client goes back to usage billed at its margin: no seat cap and no AI Credits included per user. The provider audit keeps the record."
        confirmLabel="Cancel subscription"
      />
    </Card>
  );
}
