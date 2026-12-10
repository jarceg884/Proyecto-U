/**
 * Spec 047 (D-047-09): what the listed organizations have consumed this period and the budgets
 * assigned to them, in USD (what the platform bills, margin included) AND in AI Credits (what
 * each organization sees). Computed from the same GET /api/admin/tenants payload as the table.
 */
import type { TenantListItem } from "@/lib/types";
import { DualAmount } from "@/components/dual-amount";

function sum(values: (number | null | undefined)[]): number {
  return values.reduce<number>((acc, v) => acc + (typeof v === "number" && Number.isFinite(v) ? v : 0), 0);
}

export function ConsumptionSummary({ tenants }: { tenants: TenantListItem[] }) {
  if (tenants.length === 0) return null;
  const active = tenants.filter((t) => t.status === "active").length;
  const stats = [
    {
      label: "Consumption this period",
      cents: sum(tenants.map((t) => t.spent_cents_period)),
      credits: sum(tenants.map((t) => t.spent_credits_period)),
    },
    {
      label: "Budgets assigned",
      cents: sum(tenants.map((t) => t.org_budget_cents)),
      credits: sum(tenants.map((t) => t.org_budget_credits)),
    },
  ];
  return (
    <section
      aria-label="Consumption"
      className="mb-5 grid gap-4 rounded-xl border border-border-subtle bg-surface px-5 py-4 sm:grid-cols-3"
    >
      {stats.map((s) => (
        <div key={s.label}>
          <p className="text-[11px] font-medium uppercase tracking-wider text-faint">{s.label}</p>
          <div className="mt-1">
            <DualAmount cents={s.cents} creditsValue={s.credits} emphasis align="left" />
          </div>
        </div>
      ))}
      <div>
        <p className="text-[11px] font-medium uppercase tracking-wider text-faint">Organizations</p>
        <p className="mt-1 text-lg font-semibold tabular-nums text-foreground">{tenants.length}</p>
        <p className="text-xs text-muted">{active} active</p>
      </div>
    </section>
  );
}
