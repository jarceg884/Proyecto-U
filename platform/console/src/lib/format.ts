/**
 * Formateo (spec 009 D-AC-08) — UI copy en inglés (constitution VI).
 *
 * Spec 047: una organización solo ve AI Credits. El API le entrega montos ya
 * en créditos (`*_credits`) y recibe créditos enteros; los dólares no existen
 * en esta consola.
 */

/** Product name of the unit (labels, headings). */
export const CREDITS_UNIT = "AI Credits";

const CREDIT_FORMAT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const SMALL_CREDIT_FORMAT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });

/** Number of credits without the unit: "10,000", "61.73", "0.0042". */
export function creditsNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  // A single request can cost a fraction of a credit: keep 4 decimals below 1.
  const format = value !== 0 && Math.abs(value) < 1 ? SMALL_CREDIT_FORMAT : CREDIT_FORMAT;
  return format.format(value);
}

/** Credits with the unit: "10,000 credits", "1 credit". */
export function credits(value: number | null | undefined): string {
  const number = creditsNumber(value);
  if (number === "—") return number;
  return `${number} ${value === 1 ? "credit" : "credits"}`;
}

/** Price per million tokens: "70 credits / M". */
export function creditsPerMillion(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return `${credits(value)} / M`;
}

/** Input → whole credits (budgets are set in whole AI Credits), or null. */
export function parseCredits(input: string): number | null {
  const trimmed = input.trim().replace(/,/g, "");
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(value) ? value : null;
}

/** Credits → value for a form input ("10000"). */
export function creditsToInput(value: number | null | undefined): string {
  if (value === null || value === undefined) return "";
  return String(Math.round(value));
}

/** ISO → fecha/hora local corta. */
export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(d);
}

/** ISO → hora local "14:03:25" (timeline de audit, spec 021). */
export function timeOnly(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(d);
}

/** ISO → "3m ago" / "2h ago" / "5d ago". */
export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const s = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return dateTime(iso);
}

/** UUID → "a1b2c3…9f" para columnas compactas. */
export function shortId(id: string | null | undefined): string {
  if (!id) return "—";
  return id.length <= 12 ? id : `${id.slice(0, 8)}…`;
}

/** Porcentaje usado de un presupuesto (0–100, cap 100). */
export function usagePct(spent: number, budget: number | null | undefined): number {
  if (!budget) return 0;
  return Math.min(100, Math.round((spent / budget) * 100));
}
