"use client";

/**
 * Spec 050 (D-050-06) — usage as a percentage, Claude-style.
 *
 * One row per window the user is bound by (the monthly AI Credits of their
 * seat, their budget, their department, their organization): label and reset
 * time on the left; a long thin bar filled to the % used with a tick at the
 * time already elapsed in the period ("Now: day 11 of 31") in the middle; the
 * percentage on the right. Never tokens, never USD — AI Credits only.
 *
 * The data is fetched in the browser (useApi), so the local reset times are
 * computed only on the client: nothing server-rendered to mismatch (#418).
 */
import { Badge, Card, CardBody, CardHeader, ErrorState, Skeleton } from "@/components/ui";
import { credits } from "@/lib/format";
import type { UsageStatus, UsageView, UsageWindow } from "@/lib/economy-types";
import type { ApiError } from "@/lib/api-client";

const RESET_FORMAT = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const CALENDAR_DAY = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** Reset moment in the viewer's time zone: "Fri, Jan 1, 6:00 PM". */
export function resetLabel(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : RESET_FORMAT.format(d);
}

/** A calendar day from the API ("2026-12-24") → "Dec 24". */
export function calendarDay(ymd: string | null | undefined): string {
  if (!ymd) return "—";
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return ymd;
  return CALENDAR_DAY.format(new Date(Date.UTC(y, m - 1, d)));
}

type Tone = "accent" | "warning" | "danger";

export function usageTone(pct: number | null, status: UsageStatus): Tone {
  if (status === "limit_reached" || (pct ?? 0) >= 100) return "danger";
  if ((pct ?? 0) >= 80 || status === "ahead") return "warning";
  return "accent";
}

const FILL: Record<Tone, string> = {
  accent: "bg-accent",
  warning: "bg-warning",
  danger: "bg-danger",
};

export const STATUS_BADGE: Record<
  UsageStatus,
  { label: string; tone: "success" | "warning" | "danger" | "neutral" }
> = {
  on_track: { label: "On track", tone: "success" },
  ahead: { label: "Ahead of pace", tone: "warning" },
  limit_reached: { label: "Limit reached", tone: "danger" },
  no_limit: { label: "No limit", tone: "neutral" },
};

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** One Claude-style row. */
export function UsageMeter({ window: w }: { window: UsageWindow }) {
  const pct = w.used_pct;
  const fill = clamp(pct ?? 0, 0, 100);
  const elapsed = clamp(w.elapsed_pct, 0, 100);
  const tone = usageTone(pct, w.status);

  return (
    <div className="grid grid-cols-1 gap-x-8 gap-y-2 py-5 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_4.5rem]">
      <div>
        <p className="text-sm font-medium text-foreground">{w.label}</p>
        <p className="mt-0.5 text-xs text-muted">Resets {resetLabel(w.resets_at)}</p>
      </div>

      {pct === null ? (
        <p className="pt-0.5 text-xs text-muted sm:col-span-2">
          No limit · {credits(w.used_credits)} used this period
        </p>
      ) : (
        <>
          <div className="min-w-0">
            <div className="relative py-1">
              <div
                role="progressbar"
                aria-label={`${w.label}: ${Math.round(pct)}% used, resets ${resetLabel(w.resets_at)}`}
                aria-valuenow={Math.round(fill)}
                aria-valuemin={0}
                aria-valuemax={100}
                className="h-2 w-full overflow-hidden rounded-full bg-surface-alt"
              >
                <div
                  className={`h-full rounded-full transition-[width] duration-500 ease-out ${FILL[tone]}`}
                  style={{ width: `${fill}%` }}
                />
              </div>
              {/* Tick: how far into the period we are (Claude's "Now"). */}
              <span
                aria-hidden="true"
                className="absolute top-0 h-4 w-0.5 -translate-x-1/2 rounded-full bg-foreground/70"
                style={{ left: `${elapsed}%` }}
              />
            </div>
            <div className="relative h-4 text-[11px] text-muted" aria-hidden="true">
              <span
                className="absolute -translate-x-1/2 whitespace-nowrap"
                style={{ left: `${clamp(elapsed, 10, 90)}%` }}
              >
                Now: {w.elapsed_label}
              </span>
            </div>
            <p className="mt-1 text-[11px] tabular-nums text-faint">
              {credits(w.used_credits)} of {credits(w.limit_credits)}
              {w.status === "ahead" && w.projected_limit_date
                ? ` · at this pace the limit is reached around ${calendarDay(w.projected_limit_date)}`
                : ""}
            </p>
          </div>

          <div className="flex flex-col items-start gap-1 sm:items-end">
            <p
              className={`text-sm font-semibold tabular-nums ${
                tone === "danger" ? "text-danger" : "text-foreground"
              }`}
            >
              {Math.round(pct)}%
            </p>
            {w.status === "limit_reached" || w.status === "ahead" ? (
              <Badge tone={STATUS_BADGE[w.status].tone}>{STATUS_BADGE[w.status].label}</Badge>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

/** Compact bar for tables (people list). */
export function UsageBar({
  pct,
  status,
  label,
}: {
  pct: number | null;
  status: UsageStatus;
  label: string;
}) {
  if (pct === null) return <span className="text-xs text-muted">No limit</span>;
  const tone = usageTone(pct, status);
  return (
    <div className="flex items-center gap-2.5">
      <div
        role="progressbar"
        aria-label={`${label}: ${Math.round(pct)}% used`}
        aria-valuenow={Math.round(clamp(pct, 0, 100))}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-1.5 w-28 overflow-hidden rounded-full bg-surface-alt"
      >
        <div className={`h-full rounded-full ${FILL[tone]}`} style={{ width: `${clamp(pct, 0, 100)}%` }} />
      </div>
      <span className={`w-10 text-right text-xs tabular-nums ${tone === "danger" ? "text-danger" : "text-foreground"}`}>
        {Math.round(pct)}%
      </span>
    </div>
  );
}

/** "Your usage" card: headline + one meter per window. */
export function UsageCard({
  title = "Your usage",
  view,
  loading,
  error,
  onRetry,
  planName,
}: {
  title?: string;
  view: Pick<UsageView, "windows" | "headline"> | null;
  loading: boolean;
  error: ApiError | null;
  onRetry?: () => void;
  planName?: string | null;
}) {
  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            {title}
            {planName ? <Badge tone="info">{planName}</Badge> : null}
          </span>
        }
        description="AI Credits used as a percentage of each limit, with when it resets. No tokens, no amounts per request."
      />
      {loading && !view ? (
        <CardBody className="space-y-4">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </CardBody>
      ) : error && !view ? (
        <ErrorState error={error} onRetry={onRetry} context="usage" />
      ) : view ? (
        <CardBody>
          <p className="text-base font-semibold text-foreground">{view.headline}</p>
          {view.windows.length ? (
            <div className="mt-1 divide-y divide-border-subtle">
              {view.windows.map((w) => (
                <UsageMeter key={`${w.key}-${w.period_start}`} window={w} />
              ))}
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted">No limit applies this period.</p>
          )}
        </CardBody>
      ) : null}
    </Card>
  );
}
