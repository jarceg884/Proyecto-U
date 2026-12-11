"use client";

/**
 * Plans & pricing (spec 050) — the provider's AI Credits economy.
 *
 * - D-050-02: the equivalence USD ↔ AI Credits ("1,000 AI Credits = $20").
 *   The first value can apply at once; any later change is scheduled for the
 *   next billing period so the month in course is never re-priced.
 * - D-050-03: as many plans as the provider wants, in two modalities —
 *   seats (price per user per month with AI Credits included per user) and
 *   platform (monthly fee + price per 1,000 AI Credits consumed; the client
 *   assigns its credits with budgets, no plan limit). Each plan shows what the
 *   provider earns; the dialog has a live calculator served by
 *   POST /api/admin/plans/preview (the same formula as saved plans).
 *
 * Every amount is shown in USD and AI Credits (D-047-09).
 */
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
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
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  useToast,
} from "@/components/ui";
import { centsToCredits, centsToInput, credits, usd, usdToCents } from "@/lib/format";
import {
  dayLabel,
  errorMessage,
  parseWhole,
  pct,
  plainNumber,
  seatRange,
} from "@/lib/economy-format";
import type {
  LoadError,
  Plan,
  PlanEconomics,
  PlanModality,
  PlansResponse,
  PlanStatus,
  RateEffective,
  RateStatus,
} from "@/lib/economy-types";

/** USD + AI Credits, stacked (D-047-09). */
function Money({
  cents,
  perUsd,
  align = "left",
  emphasis = false,
}: {
  cents: number | null | undefined;
  perUsd: number;
  align?: "left" | "right";
  emphasis?: boolean;
}) {
  return (
    <DualAmount
      cents={cents}
      creditsValue={centsToCredits(cents, perUsd)}
      align={align}
      emphasis={emphasis}
    />
  );
}

/** "$15.00 (750 AI Credits)" for sentences. */
function moneyText(cents: number | null | undefined, perUsd: number): string {
  if (cents === null || cents === undefined) return "—";
  return `${usd(cents)} (${credits(centsToCredits(cents, perUsd))})`;
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[11px] font-medium uppercase tracking-wider text-faint">{label}</dt>
      <dd className="mt-1 text-sm text-foreground">{children}</dd>
    </div>
  );
}

// =================================================================== page

export function PlansClient({
  initial,
  error,
}: {
  initial: PlansResponse | null;
  error: LoadError | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const [plans, setPlans] = useState<Plan[]>(initial?.plans ?? []);
  const [rate, setRate] = useState<RateStatus | null>(initial?.rate ?? null);
  const [editing, setEditing] = useState<Plan | "new" | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Plan | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const groups = useMemo(() => {
    const active = plans.filter((p) => p.status === "active");
    return {
      seats: active.filter((p) => p.modality === "seats"),
      platform: active.filter((p) => p.modality === "platform"),
      archived: plans.filter((p) => p.status === "archived"),
    };
  }, [plans]);

  if (error || !rate) {
    return (
      <>
        <PageHeader title="Plans & pricing" />
        <Card>
          <ErrorState
            error={
              error ?? { status: 500, reason: "unknown", message: "Plans could not be loaded." }
            }
            onRetry={() => router.refresh()}
            context="GET /api/admin/plans"
          />
        </Card>
      </>
    );
  }

  const perUsd = rate.current.credits_per_usd;

  async function reload() {
    try {
      const data = await api<PlansResponse>("/api/admin/plans");
      setPlans(data.plans);
      setRate(data.rate);
    } catch (cause) {
      toast.push("error", errorMessage(cause, "Plans could not be reloaded."));
    }
  }

  function upsert(plan: Plan) {
    setPlans((list) => {
      const exists = list.some((p) => p.id === plan.id);
      return exists ? list.map((p) => (p.id === plan.id ? plan : p)) : [...list, plan];
    });
  }

  async function setStatus(plan: Plan, status: PlanStatus) {
    setBusyId(plan.id);
    try {
      const saved = await api<Plan>(`/api/admin/plans/${plan.id}`, {
        method: "PATCH",
        body: { status },
      });
      upsert(saved);
      toast.push(
        "success",
        status === "archived"
          ? `"${plan.name}" archived: it is no longer offered; its clients keep it.`
          : `"${plan.name}" is offered again.`,
      );
    } catch (cause) {
      toast.push("error", errorMessage(cause, "The plan could not be changed."));
    } finally {
      setBusyId(null);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await api(`/api/admin/plans/${deleting.id}`, { method: "DELETE" });
      setPlans((list) => list.filter((p) => p.id !== deleting.id));
      toast.push("success", `"${deleting.name}" deleted.`);
      setDeleting(null);
    } catch (cause) {
      toast.push("error", errorMessage(cause, "The plan could not be deleted."));
    } finally {
      setDeleteBusy(false);
    }
  }

  const cardProps = (plan: Plan) => ({
    plan,
    perUsd,
    busy: busyId === plan.id,
    onEdit: () => setEditing(plan),
    onStatus: (status: PlanStatus) => setStatus(plan, status),
    onDelete: () => setDeleting(plan),
  });

  return (
    <>
      <PageHeader
        title="Plans & pricing"
        description="What AI Credits cost and the plans you sell. Organizations only ever see AI Credits; this console shows USD and AI Credits."
      />

      <div className="space-y-6">
        <RateCard
          rate={rate}
          onChange={(next) => {
            setRate(next);
            void reload();
          }}
        />

        <Card>
          <CardHeader
            title="Plans"
            description="Seats: a price per user per month with AI Credits included for each user — a user who spends them is paused until the monthly reset. Platform: a monthly fee plus a price per 1,000 AI Credits consumed — the client assigns the credits it needs with its budgets, no plan limit."
            actions={
              <Button variant="primary" size="sm" onClick={() => setEditing("new")}>
                New plan
              </Button>
            }
          />
          <CardBody className="space-y-6">
            {plans.length === 0 ? (
              <EmptyState
                title="No plans yet"
                description="Create your first plan: seats (a price per user with AI Credits included) or platform (a monthly fee plus the AI Credits consumed)."
                action={
                  <Button variant="primary" size="sm" onClick={() => setEditing("new")}>
                    New plan
                  </Button>
                }
              />
            ) : null}

            {groups.seats.length ? (
              <section aria-label="Seats plans" className="space-y-3">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-faint">
                  Seats — AI Credits included per user
                </h3>
                <div className="grid gap-4 lg:grid-cols-2">
                  {groups.seats.map((plan) => (
                    <PlanCard key={plan.id} {...cardProps(plan)} />
                  ))}
                </div>
              </section>
            ) : null}

            {groups.platform.length ? (
              <section aria-label="Platform plans" className="space-y-3">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-faint">
                  Platform — the client assigns the credits it needs
                </h3>
                <div className="grid gap-4 lg:grid-cols-2">
                  {groups.platform.map((plan) => (
                    <PlanCard key={plan.id} {...cardProps(plan)} />
                  ))}
                </div>
              </section>
            ) : null}

            {groups.archived.length ? (
              <details className="group rounded-lg border border-border-subtle">
                <summary className="cursor-pointer select-none px-4 py-3 text-sm font-medium text-muted hover:text-foreground">
                  Archived ({groups.archived.length})
                </summary>
                <div className="grid gap-4 border-t border-border-subtle p-4 lg:grid-cols-2">
                  {groups.archived.map((plan) => (
                    <PlanCard key={plan.id} {...cardProps(plan)} />
                  ))}
                </div>
              </details>
            ) : null}
          </CardBody>
        </Card>
      </div>

      {editing !== null ? (
        <PlanDialog
          key={editing === "new" ? "new" : editing.id}
          plan={editing === "new" ? null : editing}
          rate={rate}
          onClose={() => setEditing(null)}
          onSaved={(saved, created) => {
            upsert(saved);
            setEditing(null);
            toast.push("success", created ? `"${saved.name}" created.` : `"${saved.name}" saved.`);
          }}
        />
      ) : null}

      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={confirmDelete}
        loading={deleteBusy}
        title="Delete plan"
        message={
          deleting
            ? `"${deleting.name}" has no clients and will be deleted. The provider audit keeps the record.`
            : ""
        }
        confirmLabel="Delete plan"
      />
    </>
  );
}

// ============================================================ equivalence

function RateCard({
  rate,
  onChange,
}: {
  rate: RateStatus;
  onChange: (next: RateStatus) => void;
}) {
  const toast = useToast();
  const current = rate.current;
  const [usdText, setUsdText] = useState(() =>
    centsToInput(Math.round(current.usd_per_1000_credits * 100)),
  );
  const [creditsText, setCreditsText] = useState("1000");
  const [busy, setBusy] = useState<RateEffective | "cancel" | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const cents = usdToCents(usdText);
  const creditsAmount = parseWhole(creditsText);
  const valid =
    cents !== null &&
    cents > 0 &&
    creditsAmount !== null &&
    Number.isFinite(creditsAmount) &&
    creditsAmount > 0;
  const perUsd = valid ? (creditsAmount as number) / ((cents as number) / 100) : null;
  const isDefault = current.source === "default";
  const history = [...rate.history].reverse().slice(0, 6);

  async function save(effective: RateEffective) {
    if (!valid) {
      setFormError("Enter an amount in USD and its AI Credits, both above zero (e.g. $20 = 1000).");
      return;
    }
    setBusy(effective);
    setFormError(null);
    try {
      const next = await api<RateStatus>("/api/admin/economy/rate", {
        method: "PUT",
        body: { usd: (cents as number) / 100, credits: creditsAmount, effective },
      });
      onChange(next);
      toast.push(
        "success",
        effective === "now"
          ? "Equivalence applied."
          : `Equivalence scheduled for ${dayLabel(next.scheduled?.effective_from)}.`,
      );
    } catch (cause) {
      setFormError(errorMessage(cause, "The equivalence could not be saved."));
    } finally {
      setBusy(null);
    }
  }

  async function cancelScheduled() {
    setBusy("cancel");
    try {
      const next = await api<RateStatus>("/api/admin/economy/rate/scheduled", {
        method: "DELETE",
      });
      onChange(next);
      toast.push("success", "Scheduled change canceled.");
    } catch (cause) {
      toast.push("error", errorMessage(cause, "The scheduled change could not be canceled."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardHeader
        title="AI Credits equivalence"
        description="What 1,000 AI Credits cost. Budgets, usage and plan allowances are expressed in AI Credits; the platform bills in USD at this equivalence."
        actions={
          isDefault ? (
            <Badge>Default</Badge>
          ) : (
            <Badge tone="success">Set by {current.set_by ?? "an operator"}</Badge>
          )
        }
      />
      <CardBody className="space-y-5">
        <div>
          <p className="text-2xl font-semibold tabular-nums text-foreground">
            1,000 AI Credits = {usd(Math.round(current.usd_per_1000_credits * 100))}
          </p>
          <p className="mt-1 text-sm text-muted">
            {plainNumber(current.credits_per_usd)} AI Credits per USD
            {current.effective_from ? ` · in force since ${dayLabel(current.effective_from)}` : " · platform default"}
          </p>
        </div>

        {rate.scheduled ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-info/20 bg-info-soft px-4 py-3">
            <p className="text-sm text-foreground">
              From {dayLabel(rate.scheduled.effective_from)}: 1,000 AI Credits ={" "}
              {usd(Math.round(rate.scheduled.usd_per_1000_credits * 100))} (
              {plainNumber(rate.scheduled.credits_per_usd)} AI Credits per USD).
            </p>
            <Button
              variant="secondary"
              size="sm"
              loading={busy === "cancel"}
              onClick={cancelScheduled}
            >
              Cancel change
            </Button>
          </div>
        ) : null}

        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save(isDefault ? "now" : "next_period");
          }}
        >
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-40">
              <Field label="Amount in USD" htmlFor="rate-usd">
                <Input
                  id="rate-usd"
                  inputMode="decimal"
                  value={usdText}
                  onChange={(e) => setUsdText(e.target.value)}
                />
              </Field>
            </div>
            <span aria-hidden="true" className="pb-2 text-lg text-muted">
              =
            </span>
            <div className="w-40">
              <Field label="AI Credits" htmlFor="rate-credits">
                <Input
                  id="rate-credits"
                  inputMode="numeric"
                  value={creditsText}
                  onChange={(e) => setCreditsText(e.target.value)}
                />
              </Field>
            </div>
            <p className="pb-2.5 text-xs tabular-nums text-muted">
              {perUsd !== null ? `= ${plainNumber(perUsd)} AI Credits per USD` : "—"}
            </p>
          </div>
          <p className="text-xs leading-relaxed text-muted">
            A change applies from the next billing period ({dayLabel(rate.next_period_starts)}) so
            the month in course is never re-priced.
            {isDefault ? " While the platform default is in force you can also apply the first value now." : ""}
          </p>
          {formError ? (
            <p role="alert" className="text-xs text-danger">
              {formError}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {isDefault ? (
              <Button type="submit" variant="primary" size="sm" loading={busy === "now"}>
                Apply now
              </Button>
            ) : null}
            <Button
              type={isDefault ? "button" : "submit"}
              variant={isDefault ? "secondary" : "primary"}
              size="sm"
              loading={busy === "next_period"}
              onClick={isDefault ? () => void save("next_period") : undefined}
            >
              Schedule for {dayLabel(rate.next_period_starts)}
            </Button>
          </div>
        </form>

        {history.length ? (
          <details className="rounded-lg border border-border-subtle">
            <summary className="cursor-pointer select-none px-4 py-2.5 text-xs font-medium text-muted hover:text-foreground">
              History ({rate.history.length})
            </summary>
            <ul className="divide-y divide-border-subtle border-t border-border-subtle">
              {history.map((h) => (
                <li
                  key={`${h.effective_from}-${h.credits_per_usd}`}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs"
                >
                  <span className="text-foreground">From {dayLabel(h.effective_from)}</span>
                  <span className="tabular-nums text-muted">
                    1,000 AI Credits = {usd(Math.round(h.usd_per_1000_credits * 100))} ·{" "}
                    {plainNumber(h.credits_per_usd)} per USD
                    {h.set_by ? ` · ${h.set_by}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </CardBody>
    </Card>
  );
}

// ================================================================== plans

function PlanCard({
  plan,
  perUsd,
  busy,
  onEdit,
  onStatus,
  onDelete,
}: {
  plan: Plan;
  perUsd: number;
  busy: boolean;
  onEdit: () => void;
  onStatus: (status: PlanStatus) => void;
  onDelete: () => void;
}) {
  const eco = plan.economics;
  const archived = plan.status === "archived";
  const seats = plan.modality === "seats";
  const margin = seats ? eco.margin_cents_per_seat : eco.margin_cents_per_1000_credits;
  const marginPct = seats ? eco.margin_pct : eco.margin_pct_on_credits;
  const losing = (margin ?? 0) < 0;

  return (
    <article
      aria-label={plan.name}
      className={`flex flex-col rounded-xl border border-border-subtle bg-surface ${archived ? "opacity-80" : ""}`}
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle px-5 py-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-semibold text-foreground">{plan.name}</h4>
            <Badge tone={seats ? "info" : "accent"}>{seats ? "Seats" : "Platform"}</Badge>
            {archived ? <Badge>Archived</Badge> : null}
          </div>
          {plan.description ? (
            <p className="mt-1 text-xs leading-relaxed text-muted">{plan.description}</p>
          ) : null}
        </div>
        <p className="shrink-0 text-xs text-muted">
          {plan.subscribers === 1 ? "1 client" : `${plan.subscribers} clients`}
        </p>
      </header>

      <div className="flex-1 space-y-4 px-5 py-4">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
          {seats ? (
            <>
              <Stat label="Price per seat / month">
                <Money cents={plan.seat_price_cents} perUsd={perUsd} emphasis />
              </Stat>
              <Stat label="Included per seat / month">
                <span className="tabular-nums">{credits(plan.credits_per_seat)}</span>
              </Stat>
              <Stat label="Seats">{seatRange(plan.min_seats, plan.max_seats)}</Stat>
              <Stat label="Credits cost per seat">
                <Money cents={eco.cost_cents_per_seat} perUsd={perUsd} />
              </Stat>
            </>
          ) : (
            <>
              <Stat label="Platform fee / month">
                <Money cents={plan.platform_fee_cents} perUsd={perUsd} emphasis />
              </Stat>
              <Stat label="Price per 1,000 AI Credits">
                <Money cents={plan.credit_price_cents_per_1000} perUsd={perUsd} />
              </Stat>
              <Stat label="Vendor cost per 1,000 AI Credits">
                <Money cents={eco.cost_cents_per_1000_credits} perUsd={perUsd} />
              </Stat>
              <Stat label="Credit limit">No plan limit — budgets</Stat>
            </>
          )}
        </dl>

        <p
          className={`rounded-lg px-3.5 py-2.5 text-xs font-medium ${
            losing ? "bg-danger-soft text-danger" : "bg-success-soft text-success"
          }`}
        >
          {losing ? "This plan loses money: " : "Your margin: "}
          {moneyText(margin, perUsd)} {seats ? "per seat" : "per 1,000 AI Credits"} (
          {pct(marginPct)})
          {seats ? " — the minimum, when a user spends every included credit." : "."}
        </p>

        <div>
          <p className="text-[11px] font-medium uppercase tracking-wider text-faint">
            {seats
              ? `A ${eco.example_seats ?? 1}-seat subscription per month`
              : `A month with ${credits(eco.example_credits)}`}
          </p>
          <dl className="mt-2 grid grid-cols-3 gap-3">
            <Stat label="Billed">
              <Money cents={eco.revenue_cents} perUsd={perUsd} />
            </Stat>
            <Stat label={seats ? "Vendor cost, up to" : "Vendor cost"}>
              <Money cents={seats ? eco.max_cost_cents : eco.cost_cents} perUsd={perUsd} />
            </Stat>
            <Stat label={seats ? "Margin, at least" : "Margin"}>
              <Money cents={seats ? eco.min_margin_cents : eco.margin_cents} perUsd={perUsd} />
            </Stat>
          </dl>
        </div>
      </div>

      <footer className="flex flex-wrap justify-end gap-2 border-t border-border-subtle px-5 py-3">
        {plan.subscribers === 0 ? (
          <Button variant="ghost" size="sm" onClick={onDelete}>
            Delete
          </Button>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          loading={busy}
          onClick={() => onStatus(archived ? "active" : "archived")}
        >
          {archived ? "Restore" : "Archive"}
        </Button>
        <Button variant="secondary" size="sm" onClick={onEdit}>
          Edit
        </Button>
      </footer>
    </article>
  );
}

// ================================================================= dialog

const MODALITIES: { key: PlanModality; title: string; description: string }[] = [
  {
    key: "seats",
    title: "Seats",
    description: "A price per user per month with AI Credits included for each user.",
  },
  {
    key: "platform",
    title: "Platform",
    description: "A monthly fee plus the AI Credits consumed; the client assigns them, no limit.",
  },
];

interface PreviewState {
  key: string;
  modality: PlanModality;
  eco: PlanEconomics | null;
  error: string | null;
}

function PlanDialog({
  plan,
  rate,
  onClose,
  onSaved,
}: {
  plan: Plan | null;
  rate: RateStatus;
  onClose: () => void;
  onSaved: (plan: Plan, created: boolean) => void;
}) {
  const perUsd = rate.current.credits_per_usd;
  const lockModality = plan !== null && plan.subscribers > 0;

  const [name, setName] = useState(plan?.name ?? "");
  const [description, setDescription] = useState(plan?.description ?? "");
  const [modality, setModality] = useState<PlanModality>(plan?.modality ?? "seats");
  const [seatPrice, setSeatPrice] = useState(
    plan?.seat_price_cents != null ? centsToInput(plan.seat_price_cents) : "35",
  );
  const [creditsPerSeat, setCreditsPerSeat] = useState(
    plan?.credits_per_seat != null ? String(plan.credits_per_seat) : "1000",
  );
  const [minSeats, setMinSeats] = useState(plan ? String(plan.min_seats ?? 1) : "1");
  const [maxSeats, setMaxSeats] = useState(
    plan ? (plan.max_seats != null ? String(plan.max_seats) : "") : "5",
  );
  const [platformFee, setPlatformFee] = useState(
    plan?.platform_fee_cents != null ? centsToInput(plan.platform_fee_cents) : "50",
  );
  const [creditPrice, setCreditPrice] = useState(
    plan?.credit_price_cents_per_1000 != null
      ? centsToInput(plan.credit_price_cents_per_1000)
      : "25",
  );
  const [seatsSim, setSeatsSim] = useState(
    String(plan?.max_seats ?? Math.max(plan?.min_seats ?? 5, 1)),
  );
  const [creditsSim, setCreditsSim] = useState("10000");
  const [target, setTarget] = useState("");
  const [targetError, setTargetError] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);

  const seatPriceCents = usdToCents(seatPrice);
  const creditsSeat = parseWhole(creditsPerSeat);
  const minN = parseWhole(minSeats);
  const maxN = parseWhole(maxSeats);
  const feeCents = usdToCents(platformFee.trim() === "" ? "0" : platformFee);
  const priceCents = usdToCents(creditPrice);
  const seatsSimN = parseWhole(seatsSim);
  const creditsSimN = parseWhole(creditsSim);

  const problems: Record<string, string> = {};
  if (!name.trim()) problems.name = "Give the plan a name.";
  if (modality === "seats") {
    if (seatPriceCents === null) problems.seatPrice = "A price in USD, e.g. 35 or 35.50.";
    if (creditsSeat === null || !Number.isFinite(creditsSeat) || creditsSeat < 1) {
      problems.creditsPerSeat = "A whole number of AI Credits, at least 1.";
    }
    if (minN === null || !Number.isFinite(minN)) problems.minSeats = "A whole number (0 or more).";
    if (
      maxN !== null &&
      (!Number.isFinite(maxN) || maxN < Math.max(Number.isFinite(minN ?? 1) ? (minN ?? 1) : 1, 1))
    ) {
      problems.maxSeats = "Empty for no maximum, or at least the minimum.";
    }
  } else {
    if (feeCents === null) problems.platformFee = "A fee in USD (0 for none).";
    if (priceCents === null) problems.creditPrice = "A price in USD, e.g. 25.";
  }
  const economicProblems = Object.keys(problems).filter((k) => k !== "name");
  const economicsOk = economicProblems.length === 0;

  const previewBody =
    modality === "seats"
      ? {
          modality,
          seat_price_cents: seatPriceCents,
          credits_per_seat: creditsSeat,
          min_seats: minN,
          max_seats: maxN,
          seats: seatsSimN !== null && Number.isFinite(seatsSimN) && seatsSimN > 0 ? seatsSimN : null,
        }
      : {
          modality,
          platform_fee_cents: feeCents,
          credit_price_cents_per_1000: priceCents,
          expected_credits:
            creditsSimN !== null && Number.isFinite(creditsSimN) ? creditsSimN : null,
        };
  const previewKey = economicsOk ? JSON.stringify(previewBody) : null;

  // Live calculator: the API computes it (same formula as the saved plans).
  // State is only set from the async callback, never synchronously here.
  useEffect(() => {
    if (previewKey === null) return;
    const controller = new AbortController();
    const forModality = (JSON.parse(previewKey) as { modality: PlanModality }).modality;
    const timer = setTimeout(() => {
      api<PlanEconomics>("/api/admin/plans/preview", {
        method: "POST",
        body: JSON.parse(previewKey),
        signal: controller.signal,
      })
        .then((eco) => setPreview({ key: previewKey, modality: forModality, eco, error: null }))
        .catch((cause: unknown) => {
          if (cause instanceof DOMException && cause.name === "AbortError") return;
          setPreview({
            key: previewKey,
            modality: forModality,
            eco: null,
            error: errorMessage(cause, "The calculator is unavailable right now."),
          });
        });
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [previewKey]);

  const shown = economicsOk && preview && preview.modality === modality ? preview : null;
  const updating = previewKey !== null && preview?.key !== previewKey;
  const costPer1000 = shown?.eco?.cost_cents_per_1000_credits ?? 100000 / perUsd;

  function applyTarget() {
    const targetCents = usdToCents(target);
    if (targetCents === null) {
      setTargetError("A margin in USD, e.g. 15.");
      return;
    }
    setTargetError(null);
    if (modality === "seats") {
      if (creditsSeat === null || !Number.isFinite(creditsSeat) || creditsSeat < 1) {
        setTargetError("Set the AI Credits per seat first.");
        return;
      }
      setSeatPrice(centsToInput(Math.ceil((creditsSeat / 1000) * costPer1000 + targetCents)));
    } else {
      setCreditPrice(centsToInput(Math.ceil(costPer1000 + targetCents)));
    }
  }

  async function save() {
    if (Object.keys(problems).length) {
      setShowErrors(true);
      return;
    }
    setSaving(true);
    setSaveError(null);
    const body =
      modality === "seats"
        ? {
            name: name.trim(),
            description: description.trim(),
            modality,
            seat_price_cents: seatPriceCents,
            credits_per_seat: creditsSeat,
            min_seats: minN,
            max_seats: maxN,
          }
        : {
            name: name.trim(),
            description: description.trim(),
            modality,
            platform_fee_cents: feeCents,
            credit_price_cents_per_1000: priceCents,
          };
    try {
      const saved = plan
        ? await api<Plan>(`/api/admin/plans/${plan.id}`, { method: "PATCH", body })
        : await api<Plan>("/api/admin/plans", { method: "POST", body });
      onSaved(saved, plan === null);
    } catch (cause) {
      setSaveError(errorMessage(cause, "The plan could not be saved."));
    } finally {
      setSaving(false);
    }
  }

  const err = (key: string) => (showErrors ? (problems[key] ?? null) : null);
  const eco = shown?.eco ?? null;
  const margin = modality === "seats" ? eco?.margin_cents_per_seat : eco?.margin_cents_per_1000_credits;
  const marginPct = modality === "seats" ? eco?.margin_pct : eco?.margin_pct_on_credits;
  const losing = margin !== undefined && margin !== null && margin < 0;

  return (
    <Dialog
      open
      onClose={onClose}
      title={plan ? `Edit plan · ${plan.name}` : "New plan"}
      description="Prices in USD; organizations see their plan in AI Credits, never its price."
      width="max-w-3xl"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" loading={saving} onClick={() => void save()}>
            {plan ? "Save plan" : "Create plan"}
          </Button>
        </>
      }
    >
      <div className="grid gap-6 md:grid-cols-[1fr_0.9fr]">
        <div className="space-y-4">
          <Field label="Name" htmlFor="plan-name" error={err("name")}>
            <Input
              id="plan-name"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              placeholder="Team"
            />
          </Field>
          <Field label="Description (optional)" htmlFor="plan-description">
            <Input
              id="plan-description"
              value={description}
              maxLength={500}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="For small teams"
            />
          </Field>

          <div>
            <p className="mb-1.5 text-xs font-medium text-foreground">Modality</p>
            <div role="radiogroup" aria-label="Modality" className="grid gap-2 sm:grid-cols-2">
              {MODALITIES.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  role="radio"
                  aria-checked={modality === m.key}
                  disabled={lockModality && modality !== m.key}
                  onClick={() => setModality(m.key)}
                  className={`rounded-lg border px-3.5 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    modality === m.key
                      ? "border-accent bg-accent-soft"
                      : "border-border-subtle hover:bg-surface-alt"
                  }`}
                >
                  <span className="block text-sm font-medium text-foreground">{m.title}</span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-muted">
                    {m.description}
                  </span>
                </button>
              ))}
            </div>
            {lockModality ? (
              <p className="mt-1.5 text-xs text-muted">
                Clients are subscribed to this plan: its modality is fixed. Create a new plan to
                offer the other one.
              </p>
            ) : null}
          </div>

          {modality === "seats" ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Price per seat (USD / month)" htmlFor="plan-seat-price" error={err("seatPrice")}>
                <Input
                  id="plan-seat-price"
                  inputMode="decimal"
                  value={seatPrice}
                  onChange={(e) => setSeatPrice(e.target.value)}
                />
              </Field>
              <Field
                label="AI Credits per seat / month"
                htmlFor="plan-credits-per-seat"
                error={err("creditsPerSeat")}
              >
                <Input
                  id="plan-credits-per-seat"
                  inputMode="numeric"
                  value={creditsPerSeat}
                  onChange={(e) => setCreditsPerSeat(e.target.value)}
                />
              </Field>
              <Field label="Minimum seats" htmlFor="plan-min-seats" error={err("minSeats")}>
                <Input
                  id="plan-min-seats"
                  inputMode="numeric"
                  value={minSeats}
                  onChange={(e) => setMinSeats(e.target.value)}
                />
              </Field>
              <Field
                label="Maximum seats"
                htmlFor="plan-max-seats"
                hint="Empty = no maximum."
                error={err("maxSeats")}
              >
                <Input
                  id="plan-max-seats"
                  inputMode="numeric"
                  value={maxSeats}
                  onChange={(e) => setMaxSeats(e.target.value)}
                />
              </Field>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <Field
                label="Platform fee (USD / month)"
                htmlFor="plan-platform-fee"
                hint="0 for none."
                error={err("platformFee")}
              >
                <Input
                  id="plan-platform-fee"
                  inputMode="decimal"
                  value={platformFee}
                  onChange={(e) => setPlatformFee(e.target.value)}
                />
              </Field>
              <Field
                label="Price per 1,000 AI Credits (USD)"
                htmlFor="plan-credit-price"
                error={err("creditPrice")}
              >
                <Input
                  id="plan-credit-price"
                  inputMode="decimal"
                  value={creditPrice}
                  onChange={(e) => setCreditPrice(e.target.value)}
                />
              </Field>
            </div>
          )}
          {saveError ? (
            <p role="alert" className="rounded-lg bg-danger-soft px-3.5 py-2.5 text-xs text-danger">
              {saveError}
            </p>
          ) : null}
        </div>

        <section
          aria-label="What you earn"
          aria-live="polite"
          className="space-y-4 rounded-xl border border-border-subtle bg-surface-alt/50 p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">What you earn</h3>
            {updating && economicsOk ? <span className="text-[11px] text-faint">Updating…</span> : null}
          </div>

          {!economicsOk ? (
            <p className="text-xs text-muted">Complete the prices to see what this plan earns.</p>
          ) : shown?.error ? (
            <p className="text-xs text-danger">{shown.error}</p>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-3">
                {modality === "seats" ? (
                  <>
                    <Stat label="Credits cost per seat">
                      <Money cents={eco?.cost_cents_per_seat} perUsd={perUsd} />
                    </Stat>
                    <Stat label="Margin per seat">
                      <Money cents={eco?.margin_cents_per_seat} perUsd={perUsd} />
                    </Stat>
                  </>
                ) : (
                  <>
                    <Stat label="Vendor cost per 1,000">
                      <Money cents={eco?.cost_cents_per_1000_credits} perUsd={perUsd} />
                    </Stat>
                    <Stat label="Margin per 1,000">
                      <Money cents={eco?.margin_cents_per_1000_credits} perUsd={perUsd} />
                    </Stat>
                  </>
                )}
              </dl>
              <p
                className={`rounded-lg px-3 py-2 text-xs font-medium ${
                  losing ? "bg-danger-soft text-danger" : "bg-success-soft text-success"
                }`}
              >
                {losing ? "This plan loses money" : "Margin"}: {pct(marginPct)}
                {modality === "seats" ? " of the seat price" : " of the credits price"}
              </p>

              <div className="space-y-2 border-t border-border-subtle pt-3">
                {modality === "seats" ? (
                  <Field label="Seats to simulate" htmlFor="plan-sim-seats">
                    <Input
                      id="plan-sim-seats"
                      inputMode="numeric"
                      value={seatsSim}
                      onChange={(e) => setSeatsSim(e.target.value)}
                    />
                  </Field>
                ) : (
                  <Field label="AI Credits a month to simulate" htmlFor="plan-sim-credits">
                    <Input
                      id="plan-sim-credits"
                      inputMode="numeric"
                      value={creditsSim}
                      onChange={(e) => setCreditsSim(e.target.value)}
                    />
                  </Field>
                )}
                <dl className="grid grid-cols-3 gap-2">
                  <Stat label="Billed">
                    <Money cents={eco?.revenue_cents} perUsd={perUsd} />
                  </Stat>
                  <Stat label={modality === "seats" ? "Cost, up to" : "Cost"}>
                    <Money
                      cents={modality === "seats" ? eco?.max_cost_cents : eco?.cost_cents}
                      perUsd={perUsd}
                    />
                  </Stat>
                  <Stat label={modality === "seats" ? "Margin, at least" : "Margin"}>
                    <Money
                      cents={modality === "seats" ? eco?.min_margin_cents : eco?.margin_cents}
                      perUsd={perUsd}
                    />
                  </Stat>
                </dl>
              </div>
            </>
          )}

          <div className="space-y-2 border-t border-border-subtle pt-3">
            <Field
              label={
                modality === "seats"
                  ? "Target margin per seat (USD)"
                  : "Target margin per 1,000 AI Credits (USD)"
              }
              htmlFor="plan-target"
              error={targetError}
            >
              <div className="flex gap-2">
                <Input
                  id="plan-target"
                  inputMode="decimal"
                  value={target}
                  placeholder={modality === "seats" ? "15" : "5"}
                  onChange={(e) => setTarget(e.target.value)}
                />
                <Button variant="secondary" size="sm" onClick={applyTarget}>
                  Set price
                </Button>
              </div>
            </Field>
            <p className="text-[11px] leading-relaxed text-muted">
              Cost basis: the vendors&apos; list price of the credits at the current equivalence (
              {usd(costPer1000)} per 1,000 AI Credits).
              {modality === "seats"
                ? " A seat costs its included credits only if the user spends them all, so the margin per seat is your minimum profit."
                : " The platform fee is on top of the margin on the credits."}
            </p>
          </div>
        </section>
      </div>
    </Dialog>
  );
}
