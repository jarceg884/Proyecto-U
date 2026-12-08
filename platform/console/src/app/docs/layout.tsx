/**
 * Layout de la documentación pública (spec 046): header del sitio, barra
 * lateral, contenido y pie. Público: no pasa por el shell autenticado.
 */
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { DocsSidebar } from "@/components/docs/sidebar";
import { SiteFooter } from "@/components/marketing/site-footer";
import { SiteHeader } from "@/components/marketing/site-header";
import { PUBLIC_ICONS } from "@/lib/public-metadata";
import { getSessionToken } from "@/lib/session";
import { getSiteLocale } from "@/lib/site-locale.server";

export const metadata: Metadata = { icons: PUBLIC_ICONS };

export default async function DocsLayout({ children }: { children: ReactNode }) {
  const locale = await getSiteLocale();
  const signedIn = Boolean(await getSessionToken());
  return (
    <div lang={locale} className="flex min-h-screen flex-col">
      <SiteHeader locale={locale} signedIn={signedIn} current="docs" />
      <div className="mx-auto w-full max-w-6xl flex-1 px-6 lg:grid lg:grid-cols-[13.5rem_minmax(0,1fr)] lg:gap-14">
        <DocsSidebar locale={locale} />
        <main className="min-w-0 pb-20 pt-10 lg:pt-14">{children}</main>
      </div>
      <SiteFooter locale={locale} />
    </div>
  );
}
