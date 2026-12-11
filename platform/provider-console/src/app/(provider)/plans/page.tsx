/**
 * Plans & pricing (spec 050, D-050-02/03): the provider runs the AI Credits
 * economy — the equivalence USD ↔ AI Credits and the subscription plans it
 * sells (seats with credits included per user, or platform fee + credits
 * consumed), with what each plan earns. Server component: real
 * GET /api/admin/plans (plans + the equivalence status).
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ApiError, api } from "@/lib/control-plane";
import { getProviderToken } from "@/lib/provider-session";
import type { LoadError, PlansResponse } from "@/lib/economy-types";
import { PlansClient } from "./plans-client";

export const metadata: Metadata = {
  title: "Plans & pricing — Trust Agent Provider Console",
};

export default async function PlansPage() {
  const token = await getProviderToken();
  if (!token) redirect("/login");

  let data: PlansResponse | null = null;
  let error: LoadError | null = null;
  try {
    data = await api<PlansResponse>("/api/admin/plans", { bearer: token });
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

  return <PlansClient initial={data} error={error} />;
}
