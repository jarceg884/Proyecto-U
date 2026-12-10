/**
 * Spec 047 (D-047-09): the provider reads every amount in BOTH units — USD (what the platform
 * bills) and AI Credits (what the organization sees, its only unit). One component so every
 * provider screen shows them the same way.
 */
import { credits, usd } from "@/lib/format";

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
