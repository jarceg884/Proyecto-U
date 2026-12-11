"use client";

/**
 * Usage limits (spec 050, D-050-06) — top of the Usage page, for admins:
 * the organization's windows and every person as a percentage of their own
 * monthly limit (the plan's AI Credits per user or their budget, the lower
 * one), Claude-style. GET /api/usage/overview (org_admin: everyone;
 * dept_admin: their departments). Never tokens, never USD.
 */
import { useMemo, useState } from "react";
import { useApi } from "@/hooks/use-api";
import { Badge, Card, CardBody, CardHeader, ErrorState, Input, Skeleton, Table, Td, Th } from "@/components/ui";
import { PlanCard } from "@/components/plan-card";
import { STATUS_BADGE, UsageBar, UsageMeter, calendarDay } from "@/components/usage-meter";
import { credits } from "@/lib/format";
import type { UsageOverview } from "@/lib/economy-types";

export function LimitsPanel() {
  const overview = useApi<UsageOverview>("/api/usage/overview");
  const [filter, setFilter] = useState("");

  const people = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const users = overview.data?.users ?? [];
    if (!needle) return users;
    return users.filter(
      (u) =>
        (u.display_name ?? "").toLowerCase().includes(needle) ||
        u.email.toLowerCase().includes(needle) ||
        (u.department ?? "").toLowerCase().includes(needle),
    );
  }, [overview.data, filter]);

  // Not an admin of anything: the panel simply is not there.
  if (overview.error?.status === 403) return null;

  return (
    <div className="mb-6 space-y-6">
      <PlanCard />
      <Card>
        <CardHeader
          title="Usage limits"
          description="AI Credits used this month as a percentage of each limit — the organization's and every person's. The tick on a bar marks how far into the month we are."
        />
        {overview.loading && !overview.data ? (
          <CardBody className="space-y-4">
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-10 w-full" />
          </CardBody>
        ) : overview.error && !overview.data ? (
          <ErrorState error={overview.error} onRetry={overview.refetch} context="GET /api/usage/overview" />
        ) : overview.data ? (
          <>
            <CardBody>
              <p className="text-base font-semibold text-foreground">{overview.data.headline}</p>
              <div className="mt-1 divide-y divide-border-subtle">
                {overview.data.windows.map((w) => (
                  <UsageMeter key={`${w.key}-${w.period_start}`} window={w} />
                ))}
              </div>
            </CardBody>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle px-5 py-3">
              <p className="text-sm font-semibold text-foreground">People</p>
              <div className="w-64">
                <Input
                  aria-label="Filter people"
                  placeholder="Filter by name, email or department"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              </div>
            </div>
            {people.length === 0 ? (
              <p className="px-5 pb-5 text-sm text-muted">
                {filter ? "Nobody matches the filter." : "No people yet."}
              </p>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Person</Th>
                    <Th>Department</Th>
                    <Th>This month</Th>
                    <Th>Status</Th>
                    <Th>Credits</Th>
                  </tr>
                </thead>
                <tbody>
                  {people.map((u) => {
                    const badge = STATUS_BADGE[u.status];
                    return (
                      <tr key={u.user_id}>
                        <Td>
                          <p className="font-medium text-foreground">{u.display_name || u.email}</p>
                          {u.display_name ? <p className="text-xs text-muted">{u.email}</p> : null}
                        </Td>
                        <Td className="text-xs text-muted">{u.department ?? "—"}</Td>
                        <Td>
                          <UsageBar
                            pct={u.used_pct}
                            status={u.status}
                            label={u.display_name || u.email}
                          />
                          {u.status === "ahead" && u.projected_limit_date ? (
                            <p className="mt-1 text-[11px] text-warning">
                              Reaches the limit around {calendarDay(u.projected_limit_date)}
                            </p>
                          ) : null}
                        </Td>
                        <Td>
                          <Badge tone={badge.tone}>{badge.label}</Badge>
                        </Td>
                        <Td className="text-xs tabular-nums text-muted">
                          {credits(u.used_credits)}
                          {u.limit_credits !== null ? ` of ${credits(u.limit_credits)}` : ""}
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            )}
          </>
        ) : null}
      </Card>
    </div>
  );
}
