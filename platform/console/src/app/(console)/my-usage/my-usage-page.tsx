"use client";

/**
 * My usage (spec 050, D-050-06) — every user, admin or not: their AI Credits
 * as a percentage of each limit they have (the monthly credits of their seat,
 * their budget, their department, their organization), with reset times and
 * pace, Claude-style. GET /api/me/usage. Never tokens, never USD.
 */
import { useApi } from "@/hooks/use-api";
import { PlanCard } from "@/components/plan-card";
import { UsageCard } from "@/components/usage-meter";
import type { UsageView } from "@/lib/economy-types";

export function MyUsagePage() {
  const me = useApi<UsageView>("/api/me/usage");
  return (
    <div className="space-y-6">
      <UsageCard
        view={me.data}
        loading={me.loading}
        error={me.error}
        onRetry={me.refetch}
        planName={me.data?.plan?.name ?? null}
      />
      <PlanCard />
      <p className="text-xs leading-relaxed text-muted">
        The desktop app shows the same with the <code className="font-mono">/credits</code> command.
      </p>
    </div>
  );
}
