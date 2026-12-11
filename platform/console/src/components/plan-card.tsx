"use client";

/**
 * Spec 050 (D-050-04) — the organization's plan as the organization sees it:
 * its name and, on a seats plan, the seats in use and the AI Credits each
 * user gets every month. Never a price (the organization only sees AI
 * Credits). Renders nothing without a plan.
 */
import Link from "next/link";
import { useApi } from "@/hooks/use-api";
import { Badge, Card, CardBody, Progress } from "@/components/ui";
import { credits } from "@/lib/format";
import type { OrgSubscription, SubscriptionResponse } from "@/lib/economy-types";

export function seatsFull(sub: OrgSubscription | null | undefined): boolean {
  return (
    !!sub && sub.modality === "seats" && sub.seats !== null && sub.seats_used >= sub.seats
  );
}

export function PlanCard() {
  const { data } = useApi<SubscriptionResponse>("/api/subscription");
  const sub = data?.subscription ?? null;
  if (!sub) return null;
  const seats = sub.modality === "seats";
  const full = seatsFull(sub);
  const pct = seats && sub.seats ? Math.min(100, Math.round((sub.seats_used / sub.seats) * 100)) : 0;

  return (
    <Card>
      <CardBody className="flex flex-wrap items-start justify-between gap-6">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold text-foreground">Plan {sub.plan_name}</p>
            <Badge tone={seats ? "info" : "accent"}>{seats ? "Seats" : "Platform"}</Badge>
          </div>
          {sub.plan_description ? (
            <p className="mt-0.5 text-xs text-muted">{sub.plan_description}</p>
          ) : null}
          <p className="mt-1.5 text-xs leading-relaxed text-muted">
            {seats ? (
              <>
                Each user gets {credits(sub.credits_per_seat)} every month (
                {credits(sub.included_credits)} for the organization). A user who spends them is
                paused until the monthly reset.
              </>
            ) : (
              <>
                Your organization assigns AI Credits with budgets — the plan sets no limit.{" "}
                <Link href="/budgets" className="text-accent hover:underline">
                  Manage budgets
                </Link>
              </>
            )}
          </p>
        </div>
        {seats ? (
          <div className="w-full max-w-xs">
            <div className="flex items-baseline justify-between text-xs">
              <span className="text-muted">Seats in use</span>
              <span className="tabular-nums text-foreground">
                {sub.seats_used} of {sub.seats}
              </span>
            </div>
            <div className="mt-1.5">
              <Progress pct={pct} tone={full ? "warning" : "accent"} />
            </div>
            {full ? (
              <p className="mt-1.5 text-xs text-warning">
                All seats are in use — ask your provider for more seats before inviting users.
              </p>
            ) : null}
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}

/** One-line notice for the Users page when every seat is taken. */
export function SeatsNotice() {
  const { data } = useApi<SubscriptionResponse>("/api/subscription");
  const sub = data?.subscription ?? null;
  if (!seatsFull(sub)) return null;
  return (
    <p
      role="status"
      className="rounded-lg border border-warning/25 bg-warning-soft px-4 py-3 text-xs leading-relaxed text-warning"
    >
      All {sub?.seats} seats of your plan {sub?.plan_name} are in use. Invites are refused until a
      seat is free — ask your provider for more seats, or disable a user.
    </p>
  );
}
