/**
 * Model Providers (spec 036 → 048 → 049): the platform's AI APIs.
 *
 * The provider registers each API once. Spec 049 (D-049-01/02): the catalog
 * the Add-provider dialog offers comes from the API (`presets`): every
 * provider Hermes Agent integrates with (its registry, `hermes_catalog`) plus
 * Huawei Cloud MaaS. Its models feed the platform catalog of every
 * organization — each one approves the models it wants — and stay in sync
 * automatically, priced from what each vendor publishes (D-048-11 → D-049-03:
 * Huawei's billing page, models.dev, LiteLLM's catalog), cache read/write and
 * time-of-day schedules included (D-049-04/05). Server component: real
 * GET /api/admin/model-providers (+ the BYOK gating per client, spec 043).
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ApiError, api } from "@/lib/control-plane";
import { getProviderToken } from "@/lib/provider-session";
import type {
  ByokPolicyEntry,
  HermesCatalog,
  ModelProviderListResponse,
  PriceSourceStatus,
  ProviderPreset,
} from "@/lib/types";
import { ProvidersClient } from "./providers-client";

export const metadata: Metadata = {
  title: "Model Providers — Trust Agent Provider Console",
};

export default async function ModelProvidersPage() {
  const token = await getProviderToken();
  if (!token) redirect("/login");

  let providers: ModelProviderListResponse["providers"] = [];
  let byokPolicy: ByokPolicyEntry[] = [];
  let priceSources: PriceSourceStatus[] = [];
  let presets: ProviderPreset[] = [];
  let hermesCatalog: HermesCatalog | null = null;
  let creditsPerUsd: number | null = null;
  let error: { status: number; reason: string; message: string } | null = null;
  try {
    const [list, byokRes] = await Promise.all([
      api<ModelProviderListResponse>("/api/admin/model-providers", {
        bearer: token,
      }),
      api<{ tenants: ByokPolicyEntry[] }>(
        "/api/admin/model-providers/byok-policy",
        { bearer: token },
      ).catch(() => ({ tenants: [] as ByokPolicyEntry[] })),
    ]);
    providers = list.providers;
    priceSources = list.price_sources ?? [];
    // Spec 049: the provider catalog (an API older than 049 sends none).
    presets = list.presets ?? [];
    hermesCatalog = list.hermes_catalog ?? null;
    byokPolicy = byokRes.tenants;
    // Spec 047: AI Credits rate, to show every price in both units.
    creditsPerUsd = list.ai_credits?.credits_per_usd ?? null;
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 401) redirect("/login");
    error =
      cause instanceof ApiError
        ? {
            status: cause.status,
            reason: cause.reason,
            message: cause.message,
          }
        : {
            status: 503,
            reason: "unreachable",
            message: "The control plane is unreachable.",
          };
  }

  return (
    <ProvidersClient
      initialProviders={providers}
      initialPriceSources={priceSources}
      initialPresets={presets}
      initialHermesCatalog={hermesCatalog}
      byokPolicy={byokPolicy}
      creditsPerUsd={creditsPerUsd}
      error={error}
    />
  );
}
