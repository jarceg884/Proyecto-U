"use client";

/**
 * Billing (spec 050, D-050-05) — revenue, vendors' cost and margin per client
 * for a month. Seats clients bill their seats; platform clients their fee +
 * the AI Credits consumed; clients without a plan their usage at their
 * margin. Every amount in USD and AI Credits (D-047-09) at the equivalence of
 * that month. Months come from the API (UTC calendar), never from the
 * browser clock.
 */
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { DualAmount } from "@/components/dual-amount";
import {
  Badge,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  Input,
  PageHeader,
  Select,
  Table,
  Td,
  Th,
} from "@/components/ui";
import { centsToCredits, credits } from "@/lib/format";
import { errorMessage, monthLabel, monthsUpTo, pct } from "@/lib/economy-format";
import type { BillingRow, BillingSummary, LoadError } from "@/lib/economy-types";

const MODEL: Record<BillingRow["billing_model"], { label: string; tone: "info" | "accent" | "neutral" }> = {
  seats: { label: "Seats", tone: "info" },
  platform: { label: "Platform", tone: "accent" },
  usage: { label: "Usage", tone: "neutral" },
};

export function BillingClient({
  initial,
  error: initialError,
}: {
  initial: BillingSummary | null;
  error: LoadError | null;
}) {
  const router = useRouter();
  const [data, setData] = useState<BillingSummary | null>(initial);
  const [error, setError] = useState<LoadError | null>(initialError);
  const [anchorMonth] = useState<string | null>(initial?.month ?? null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");

  const rows = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return [...(data?.tenants ?? [])]
      .filter(
        (r) =>
          !needle ||
          r.name.toLowerCase().includes(needle) ||
          r.slug.toLowerCase().includes(needle) ||
          (r.plan_name ?? "").toLowerCase().includes(needle),
      )
      .sort((a, b) => b.revenue_cents - a.revenue_cents || a.name.localeCompare(b.name));
  }, [data, filter]);

  async function loadMonth(month: string) {
    setLoading(true);
    try {
      setData(await api<BillingSummary>(`/api/admin/billing?month=${month}`));
      setError(null);
    } catch (cause) {
      setError({
        status: 500,
        reason: "unknown",
        message: errorMessage(cause, "Billing could not be loaded."),
      });
    } finally {
      setLoading(false);
    }
  }

  if (!data) {
    return (
      <>
        <PageHeader title="Billing" />
        <Card>
          <ErrorState
            error={error ?? { status: 500, reason: "unknown", message: "Billing could not be loaded." }}
            onRetry={() => router.refresh()}
            context="GET /api/admin/billing"
          />
        </Card>
      </>
    );
  }

  // Equivalence in force at the start of the month (every row carries it).
  const perUsd = data.tenants[0]?.credits_per_usd ?? null;
  const totals = data.totals;
  const marginPct = totals.revenue_cents
    ? (totals.margin_cents / totals.revenue_cents) * 100
    : null;
  const money = (cents: number, emphasis = false, align: "left" | "right" = "right") => (
    <DualAmount
      cents={cents}
      creditsValue={centsToCredits(cents, perUsd)}
      emphasis={emphasis}
      align={align}
    />
  );

  return (
    <>
      <PageHeader
        title="Billing"
        description="What each client is billed, what the model vendors cost and your margin. Organizations never see these amounts."
        actions={
          anchorMonth ? (
            <label className="flex items-center gap-2 text-xs text-muted">
              <span>Month</span>
              <span className="w-48">
                <Select
                  aria-label="Billing month"
                  value={data.month}
                  disabled={loading}
                  onChange={(e) => void loadMonth(e.target.value)}
                >
                  {monthsUpTo(anchorMonth, 12).map((m) => (
                    <option key={m} value={m}>
                      {monthLabel(m)}
                    </option>
                  ))}
                </Select>
              </span>
            </label>
          ) : null
        }
      />

      {error ? (
        <p role="alert" className="mb-4 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">
          {error.message}
        </p>
      ) : null}

      <div className="mb-6 grid gap-4 md:grid-cols-3" aria-busy={loading}>
        <Card className="px-5 py-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-faint">Revenue</p>
          <div className="mt-2">{money(totals.revenue_cents, true, "left")}</div>
          <p className="mt-1 text-xs text-muted">{monthLabel(data.month)}</p>
        </Card>
        <Card className="px-5 py-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-faint">
            Vendors&apos; cost
          </p>
          <div className="mt-2">{money(totals.base_cost_cents, true, "left")}</div>
          <p className="mt-1 text-xs text-muted">What the model vendors charge the platform.</p>
        </Card>
        <Card className="px-5 py-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-faint">Margin</p>
          <div className={`mt-2 ${totals.margin_cents < 0 ? "text-danger" : ""}`}>
            {money(totals.margin_cents, true, "left")}
          </div>
          <p className="mt-1 text-xs text-muted">{pct(marginPct)} of revenue</p>
        </Card>
      </div>

      <Card>
        <CardHeader
          title={`Clients · ${monthLabel(data.month)}`}
          description="Seats clients are billed their seats; platform clients their fee plus the AI Credits consumed; clients without a plan, their usage at their margin."
          actions={
            <span className="w-56">
              <Input
                aria-label="Filter clients"
                placeholder="Filter by client or plan"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </span>
          }
        />
        {rows.length === 0 ? (
          <EmptyState
            title={filter ? "No client matches the filter" : "No clients yet"}
            description={filter ? "Try another name, slug or plan." : undefined}
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Client</Th>
                <Th>Plan</Th>
                <Th className="text-right">AI Credits used</Th>
                <Th className="text-right">Revenue</Th>
                <Th className="text-right">Vendors&apos; cost</Th>
                <Th className="text-right">Margin</Th>
                <Th className="text-right">Margin %</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.tenant_id} className="hover:bg-surface-alt/50">
                  <Td>
                    <Link
                      href={`/tenants/${encodeURIComponent(r.slug)}`}
                      className="font-medium text-foreground hover:text-accent"
                    >
                      {r.name}
                    </Link>
                    <p className="font-mono text-[11px] text-faint">{r.slug}</p>
                  </Td>
                  <Td>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone={MODEL[r.billing_model].tone}>{MODEL[r.billing_model].label}</Badge>
                      <span className="text-xs text-muted">{r.plan_name ?? "No plan"}</span>
                    </div>
                  </Td>
                  <Td className="text-right tabular-nums text-xs">
                    {credits(r.credits_used)}
                    {r.included_credits !== null ? (
                      <span className="block text-faint">of {credits(r.included_credits)}</span>
                    ) : null}
                  </Td>
                  <Td className="text-right">{money(r.revenue_cents)}</Td>
                  <Td className="text-right">{money(r.base_cost_cents)}</Td>
                  <Td className="text-right">{money(r.margin_cents)}</Td>
                  <Td
                    className={`text-right tabular-nums text-xs ${
                      r.margin_cents < 0 ? "text-danger" : "text-muted"
                    }`}
                  >
                    {pct(r.margin_pct)}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
