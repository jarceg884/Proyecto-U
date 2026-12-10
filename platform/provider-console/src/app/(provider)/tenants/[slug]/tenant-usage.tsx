"use client";

/**
 * Spec 048 (D-048-08): the provider's view of a client's consumption per
 * model — requests, tokens in / out (only the provider reads token counts;
 * the organization sees AI Credits only), base cost (what the platform pays
 * upstream) and the billed amount in USD + the AI Credits the organization
 * reads. Gateway rejections are not consumption (D-048-09).
 *
 * First period (this month) is loaded server-side by page.tsx; changing the
 * period goes through the BFF proxy.
 */
import { useState } from "react";
import { api, ApiError } from "@/lib/api-client";
import type { TenantUsageResponse } from "@/lib/types";
import { centsToCredits } from "@/lib/format";
import { DualAmount } from "@/components/dual-amount";
import {
  Badge,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  ErrorState,
  Select,
  Table,
  Td,
  Th,
} from "@/components/ui";

const PERIODS = [
  { key: "month", label: "This month" },
  { key: "today", label: "Today" },
  { key: "7d", label: "Last 7 days" },
  { key: "30d", label: "Last 30 days" },
] as const;

const NUM = new Intl.NumberFormat("en-US");

type LoadError = { status: number; reason: string; message: string };

export function TenantUsage({
  slug,
  initialUsage,
  initialError,
  creditsPerUsd,
  className = "",
}: {
  slug: string;
  initialUsage: TenantUsageResponse | null;
  initialError: LoadError | null;
  creditsPerUsd: number | null;
  className?: string;
}) {
  const [period, setPeriod] = useState<string>(initialUsage?.period.kind ?? "month");
  const [usage, setUsage] = useState(initialUsage);
  const [error, setError] = useState<LoadError | null>(initialError);
  const [loading, setLoading] = useState(false);

  async function load(next: string) {
    setPeriod(next);
    setLoading(true);
    try {
      const res = await api<TenantUsageResponse>(
        `/api/admin/tenants/${encodeURIComponent(slug)}/usage?period=${next}`,
      );
      setUsage(res);
      setError(null);
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? { status: cause.status, reason: cause.reason, message: cause.message }
          : { status: 503, reason: "unreachable", message: "Usage could not be loaded." },
      );
    } finally {
      setLoading(false);
    }
  }

  const rate = usage?.ai_credits?.credits_per_usd ?? creditsPerUsd;
  const totals = usage?.totals;

  return (
    <Card className={className}>
      <CardHeader
        title="Usage by model"
        description="Requests, tokens and cost per model. Tokens and USD are visible to the provider only — the organization reads AI Credits."
        actions={
          <Select
            aria-label="Period"
            value={period}
            disabled={loading}
            onChange={(e) => void load(e.target.value)}
            className="w-40"
          >
            {PERIODS.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
          </Select>
        }
      />
      {error ? (
        <ErrorState
          error={error}
          onRetry={() => void load(period)}
          context={`GET /api/admin/tenants/${slug}/usage`}
        />
      ) : !usage || usage.models.length === 0 ? (
        <EmptyState
          title="No consumption in this period"
          description="Requests appear here once the organization's devices use a model."
        />
      ) : (
        <CardBody className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
          <p className="mb-3 text-xs text-muted">
            {usage.period.from} → {usage.period.to} (UTC) · base cost = what the platform pays the
            model provider; billed = what the organization is charged (margin included).
          </p>
          <Table>
            <thead>
              <tr>
                <Th>Model</Th>
                <Th>Mode</Th>
                <Th className="text-right">Requests</Th>
                <Th className="text-right">Tokens in</Th>
                <Th className="text-right">Tokens out</Th>
                <Th className="text-right">Base cost</Th>
                <Th className="text-right">Billed</Th>
              </tr>
            </thead>
            <tbody>
              {usage.models.map((m) => (
                <tr key={`${m.model_name}-${m.mode}`} className="hover:bg-surface-alt/50">
                  <Td className="font-mono text-xs">{m.model_name}</Td>
                  <Td>
                    <Badge tone={m.mode === "byok" ? "info" : "accent"}>
                      {m.mode === "byok" ? "BYOK" : "Platform"}
                    </Badge>
                  </Td>
                  <Td className="text-right tabular-nums">{NUM.format(m.requests)}</Td>
                  <Td className="text-right tabular-nums">{NUM.format(m.tokens_in)}</Td>
                  <Td className="text-right tabular-nums">{NUM.format(m.tokens_out)}</Td>
                  <Td className="text-right">
                    <DualAmount
                      cents={m.cost_base_cents}
                      creditsValue={centsToCredits(m.cost_base_cents, rate)}
                    />
                  </Td>
                  <Td className="text-right">
                    <DualAmount cents={m.cost_billed_cents} creditsValue={m.cost_billed_credits} />
                  </Td>
                </tr>
              ))}
              {totals ? (
                <tr className="border-t border-border font-semibold">
                  <Td>Total</Td>
                  <Td />
                  <Td className="text-right tabular-nums">{NUM.format(totals.requests)}</Td>
                  <Td className="text-right tabular-nums">{NUM.format(totals.tokens_in)}</Td>
                  <Td className="text-right tabular-nums">{NUM.format(totals.tokens_out)}</Td>
                  <Td className="text-right">
                    <DualAmount
                      cents={totals.cost_base_cents}
                      creditsValue={centsToCredits(totals.cost_base_cents, rate)}
                    />
                  </Td>
                  <Td className="text-right">
                    <DualAmount
                      cents={totals.cost_billed_cents}
                      creditsValue={totals.cost_billed_credits}
                    />
                  </Td>
                </tr>
              ) : null}
            </tbody>
          </Table>
        </CardBody>
      )}
    </Card>
  );
}
