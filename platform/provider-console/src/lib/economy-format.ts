/**
 * Spec 050 — small formatting helpers of the economy screens (Plans & pricing,
 * the client's subscription card, Billing). Months and days come from the API
 * as UTC calendar values ("2026-12", "2027-01-01"): they are formatted in UTC
 * so the server render and the browser render always match (React #418).
 */
import { ApiError } from "@/lib/api-client";

const MONTH_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const DAY_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const NUMBER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/** "2026-12" → "December 2026". */
export function monthLabel(month: string): string {
  const [year, mon] = month.split("-").map(Number);
  if (!year || !mon) return month;
  return MONTH_FORMAT.format(new Date(Date.UTC(year, mon - 1, 1)));
}

/** "2027-01-01" → "Jan 1, 2027". */
export function dayLabel(day: string | null | undefined): string {
  if (!day) return "—";
  const [year, mon, date] = day.slice(0, 10).split("-").map(Number);
  if (!year || !mon || !date) return day;
  return DAY_FORMAT.format(new Date(Date.UTC(year, mon - 1, date)));
}

/** `count` months ending at `month` ("YYYY-MM"), newest first. Derived from a
 *  month the API sent — never from the browser clock — so it is stable. */
export function monthsUpTo(month: string, count: number): string[] {
  const [year, mon] = month.split("-").map(Number);
  if (!year || !mon) return [month];
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const d = new Date(Date.UTC(year, mon - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

/** 42.857 → "42.9%"; null → "—". */
export function pct(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${value.toFixed(digits)}%`;
}

export function plainNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return NUMBER.format(value);
}

/** Seat range of a seats plan: "1-5 seats", "5+ seats", "Any number of seats". */
export function seatRange(min: number | null | undefined, max: number | null | undefined): string {
  const low = Math.max(min ?? 1, 1);
  if (max === null || max === undefined) {
    return low <= 1 ? "Any number of seats" : `${low}+ seats`;
  }
  if (low === max) return `${max} ${max === 1 ? "seat" : "seats"}`;
  return `${low}-${max} seats`;
}

/** Message of a failed call, for inline errors and toasts. */
export function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError) return cause.message || fallback;
  return fallback;
}

/** Whole number from an input ("" → null; "12.5" or "abc" → NaN). */
export function parseWhole(input: string): number | null {
  const trimmed = input.trim().replace(/,/g, "");
  if (trimmed === "") return null;
  return /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}
