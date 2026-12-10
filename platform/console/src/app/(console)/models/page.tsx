import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
import { ModelsOverviewPage } from "./models-overview";
import { ModelsPage } from "./models-page";

export const metadata: Metadata = {
  title: "Models",
};

// Spec 048: el catálogo de la plataforma lo mantiene la plataforma; la
// organización solo aprueba modelos (Model access, que Policies enlaza como
// "Models → Model Access") y, si su plan lo permite, añade proveedores propios.
export default function Page() {
  return (
    <>
      <PageHeader
        title="Models"
        description="Platform models stay up to date automatically. Approve the ones your organization can use — your policies decide who gets them."
      />
      <div className="space-y-4">
        <ModelsOverviewPage />
        <ModelsPage />
      </div>
    </>
  );
}
