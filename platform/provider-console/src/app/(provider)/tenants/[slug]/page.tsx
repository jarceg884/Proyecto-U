/**
 * Detalle de tenant (spec 014 REQ-PC-013/014/017): estado canónico, counts,
 * presupuesto/gasto, healthcheck en vivo, suspend/reactivate con confirmación,
 * link a la Admin Console del tenant (D-PC-07). Sin download link —
 * corrección Miller t_360a752e (vive en el Admin Console del cliente).
 */
import { ApiError, api } from "@/lib/control-plane";
import { adminConsoleLoginUrl } from "@/lib/config";
import { getProviderToken } from "@/lib/provider-session";
import type {
  TenantListItem,
  TenantListResponse,
  TenantUsageResponse,
} from "@/lib/types";
import type { LoadError, TenantSubscriptionResponse } from "@/lib/economy-types";
import { ErrorState, PageHeader } from "@/components/ui";
import { TenantDetail } from "./tenant-detail";

export default async function TenantDetailPage({
  params,
}: PageProps<"/tenants/[slug]">) {
  const { slug } = await params;
  const token = await getProviderToken();

  let tenant: TenantListItem | null = null;
  let creditsPerUsd: number | null = null;
  let error: { status: number; reason: string; message: string } | null = null;
  try {
    const payload = await api<TenantListResponse>("/api/admin/tenants", {
      bearer: token,
    });
    tenant = payload.tenants.find((t) => t.slug === slug) ?? null;
    creditsPerUsd = payload.ai_credits?.credits_per_usd ?? null;
    if (!tenant) {
      error = {
        status: 404,
        reason: "not_found",
        message: `Tenant "${slug}" not found.`,
      };
    }
  } catch (cause) {
    if (cause instanceof ApiError) {
      error = {
        status: cause.status,
        reason: cause.reason,
        message: cause.message,
      };
    } else {
      error = {
        status: 500,
        reason: "unknown",
        message: "Unexpected error loading the tenant.",
      };
    }
  }

  if (error || !tenant) {
    return (
      <>
        <PageHeader title="Tenant" description={slug} />
        <ErrorState
          error={error ?? { status: 404, reason: "not_found", message: "Not found." }}
          context="GET /api/admin/tenants"
        />
      </>
    );
  }

  // Spec 048 (D-048-08): consumption per model (tokens + USD + AI Credits),
  // provider-only. A failure here does not hide the rest of the page.
  let usage: TenantUsageResponse | null = null;
  let usageError: { status: number; reason: string; message: string } | null = null;
  try {
    usage = await api<TenantUsageResponse>(
      `/api/admin/tenants/${encodeURIComponent(slug)}/usage?period=month`,
      { bearer: token },
    );
  } catch (cause) {
    usageError =
      cause instanceof ApiError
        ? { status: cause.status, reason: cause.reason, message: cause.message }
        : { status: 500, reason: "unknown", message: "Usage could not be loaded." };
  }

  // Spec 050: plan + billing preview of the month (provider only). A failure
  // here does not hide the rest of the page either.
  let subscription: TenantSubscriptionResponse | null = null;
  let subscriptionError: LoadError | null = null;
  try {
    subscription = await api<TenantSubscriptionResponse>(
      `/api/admin/tenants/${encodeURIComponent(slug)}/subscription`,
      { bearer: token },
    );
  } catch (cause) {
    subscriptionError =
      cause instanceof ApiError
        ? { status: cause.status, reason: cause.reason, message: cause.message }
        : { status: 500, reason: "unknown", message: "The plan could not be loaded." };
  }

  return (
    <TenantDetail
      tenant={tenant}
      creditsPerUsd={creditsPerUsd}
      usage={usage}
      usageError={usageError}
      subscription={subscription}
      subscriptionError={subscriptionError}
      // Server-side: TRUST_ADMIN_CONSOLE_URL is a runtime env of the server;
      // computed in the browser it fell back to 127.0.0.1 (React #418).
      adminUrl={adminConsoleLoginUrl(tenant.slug)}
    />
  );
}
