/**
 * Spec 047 (D-047-09): the platform's AI Credits rate as the provider reads
 * it. Organizations only ever see credits; the provider sees both units.
 * Spec 050 (D-050-02): the provider sets the equivalence in Plans & pricing;
 * a change applies from the next billing period.
 */
import Link from "next/link";
import type { AiCreditsRate } from "@/lib/types";

const NUMBER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const MONEY = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 4,
});

export function AiCreditsCard({ rate }: { rate: AiCreditsRate | undefined }) {
  if (!rate) return null;
  const items = [
    { label: "1,000 AI Credits", value: MONEY.format(rate.usd_per_1000_credits) },
    { label: "1 USD", value: `${NUMBER.format(rate.credits_per_usd)} AI Credits` },
    { label: "1 AI Credit", value: MONEY.format(rate.usd_per_credit) },
  ];
  return (
    <section
      aria-label={rate.unit}
      className="mb-5 flex flex-col gap-4 rounded-xl border border-border-subtle bg-surface px-5 py-4 md:flex-row md:items-center md:justify-between"
    >
      <div className="max-w-xl">
        <p className="text-sm font-semibold text-foreground">{rate.unit}</p>
        <p className="mt-1 text-xs leading-relaxed text-muted">
          Organizations see budgets and usage only in AI Credits, computed on the billed amount
          (your margin included); this console shows every amount in USD and AI Credits. Set the
          equivalence in{" "}
          <Link href="/plans" className="text-accent hover:underline">
            Plans &amp; pricing
          </Link>
          ; a change applies from the next billing period.
        </p>
      </div>
      <dl className="flex shrink-0 gap-6">
        {items.map((item) => (
          <div key={item.label}>
            <dt className="text-[11px] font-medium uppercase tracking-wider text-faint">{item.label}</dt>
            <dd className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">{item.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
