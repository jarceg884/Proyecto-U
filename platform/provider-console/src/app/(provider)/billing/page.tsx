/**
 * Billing (spec 050, D-050-05): per client and month, what the platform
 * bills (from each client's plan — or its usage at its margin without one),
 * what the model vendors cost (spend ledger) and the margin. Provider only;
 * organizations never see USD. Server component: real GET /api/admin/billing.
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ApiError, api } from "@/lib/control-plane";
import { getProviderToken } from "@/lib/provider-session";
import type { BillingSummary, LoadError } from "@/lib/economy-types";
import { BillingClient } from "./billing-client";

export const metadata: Metadata = {
  title: "Billing — Trust Agent Provider Console",
};

export default async function BillingPage() {
  const token = await getProviderToken();
  if (!token) redirect("/login");

  let data: BillingSummary | null = null;
  let error: LoadError | null = null;
  try {
    data = await api<BillingSummary>("/api/admin/billing", { bearer: token });
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 401) redirect("/login");
    error =
      cause instanceof ApiError
        ? { status: cause.status, reason: cause.reason, message: cause.message }
        : {
            status: 503,
            reason: "unreachable",
            message: "The control plane is unreachable.",
          };
  }

  return <BillingClient initial={data} error={error} />;
}
