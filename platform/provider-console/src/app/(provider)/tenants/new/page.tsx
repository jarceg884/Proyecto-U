/**
 * Provisioning de nuevo cliente (spec 014 REQ-PC-012): formulario que llama
 * al `POST /api/admin/tenants` REAL (flujo idiom-proof de spec 004) y muestra
 * el resultado con el panel OTA one-time (D-PC-06). Spec 047: la tasa de AI
 * Credits viaja con la lista de tenants, para mostrar el presupuesto en USD y
 * en los créditos que verá la organización.
 */
import { api } from "@/lib/control-plane";
import { getProviderToken } from "@/lib/provider-session";
import type { TenantListResponse } from "@/lib/types";
import { PageHeader } from "@/components/ui";
import { ProvisionForm } from "./provision-form";

export const metadata = {
  title: "Provision new client — Trust Agent Provider Console",
};

export default async function NewTenantPage() {
  let creditsPerUsd: number | null = null;
  try {
    const token = await getProviderToken();
    const payload = await api<TenantListResponse>("/api/admin/tenants?status=active", {
      bearer: token,
    });
    creditsPerUsd = payload.ai_credits?.credits_per_usd ?? null;
  } catch {
    // Without the rate the form still works; it only omits the AI Credits preview.
  }
  return (
    <>
      <PageHeader
        title="Provision new client"
        description="Creates a complete tenant: Keycloak realm, initial admin, seed departments, org budget, default policies and approved models."
      />
      <ProvisionForm creditsPerUsd={creditsPerUsd} />
    </>
  );
}
