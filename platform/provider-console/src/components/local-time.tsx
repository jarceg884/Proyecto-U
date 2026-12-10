"use client";

/**
 * Dates in the operator's own time zone without a hydration mismatch
 * (React #418): the server renders the date in UTC — labelled — and right
 * after hydration the browser re-renders it in its local zone. Relative
 * times ("3m ago") are only computed in the browser.
 */
import { useSyncExternalStore } from "react";
import { dateTime, timeAgo } from "@/lib/format";

const noopSubscribe = () => () => {};

function useIsClient(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}

const UTC_FORMAT = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

function utcDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : `${UTC_FORMAT.format(d)} UTC`;
}

/** "Nov 5, 2026, 10:41 PM" in the browser's time zone. */
export function LocalDateTime({ iso }: { iso: string | null | undefined }) {
  const client = useIsClient();
  return <>{client ? dateTime(iso) : utcDateTime(iso)}</>;
}

/** "3m ago" (browser clock), with the full local date as a tooltip. */
export function TimeAgo({
  iso,
  prefix = "",
  fallback = "—",
}: {
  iso: string | null | undefined;
  prefix?: string;
  fallback?: string;
}) {
  const client = useIsClient();
  if (!iso) return <>{fallback}</>;
  if (!client) return <span>{`${prefix}${utcDateTime(iso)}`}</span>;
  return <span title={dateTime(iso)}>{`${prefix}${timeAgo(iso)}`}</span>;
}
