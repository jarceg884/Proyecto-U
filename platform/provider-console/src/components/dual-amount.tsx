/**
 * Spec 047 (D-047-09): the provider reads every amount in BOTH units — USD (what the platform
 * bills) and AI Credits (what the organization sees, its only unit). One component so every
 * provider screen shows them the same way.
 */
import type { ReactNode } from "react";
import { centsToCredits, credits, usd } from "@/lib/format";

export function DualAmount({
  cents,
  creditsValue,
  emphasis = false,
  align = "right",
}: {
  cents: number | null | undefined;
  creditsValue: number | null | undefined;
  emphasis?: boolean;
  align?: "left" | "right";
}) {
  return (
    <span
      className={`inline-flex flex-col whitespace-nowrap tabular-nums ${align === "right" ? "items-end text-right" : "items-start"}`}
    >
      <span className={emphasis ? "text-lg font-semibold text-foreground" : "text-foreground"}>
        {usd(cents)}
      </span>
      <span className="text-xs text-muted">{credits(creditsValue)}</span>
    </span>
  );
}

// Precios por millón: hasta 4 decimales en USD (un cache hit puede costar
// $0.003 / M), algo que `usd()` (2 decimales) redondearía a $0.00.
const USD_PER_MILLION = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

/**
 * Specs 047/049: a price per million tokens in both units — "$0.30 / M" over "15 AI Credits / M".
 * Without a price (`null`: nothing published) it renders `empty` (an em dash by default).
 */
export function PerMillionAmount({
  cents,
  creditsPerUsd,
  empty = "—",
}: {
  cents: number | null | undefined;
  creditsPerUsd: number | null | undefined;
  empty?: ReactNode;
}) {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) {
    return <span className="text-faint">{empty}</span>;
  }
  const creditsValue = centsToCredits(cents, creditsPerUsd);
  return (
    <span className="inline-flex flex-col whitespace-nowrap tabular-nums">
      <span className="text-foreground">{USD_PER_MILLION.format(cents / 100)} / M</span>
      {creditsValue !== null ? (
        <span className="text-[11px] text-muted">{credits(creditsValue)} / M</span>
      ) : null}
    </span>
  );
}
