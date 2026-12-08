import type { Metadata } from "next";
import { docPage, docTitle } from "@/components/docs/nav";
import { B, Callout, DocArticle, DocLinks, DocTable, H2, P, Steps } from "@/components/docs/prose";
import type { SiteLocale } from "@/lib/site-locale";
import { getSiteLocale } from "@/lib/site-locale.server";

const HREF = "/docs";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getSiteLocale();
  return { title: docTitle(HREF, locale), description: docPage(HREF).description[locale] };
}

export default async function DocsIntroduction() {
  const locale = await getSiteLocale();
  return (
    <DocArticle href={HREF} locale={locale}>
      {locale === "es" ? <Es locale={locale} /> : <En locale={locale} />}
    </DocArticle>
  );
}

const NEXT = ["/docs/getting-started", "/docs/desktop", "/docs/policies", "/docs/security"];

function En({ locale }: { locale: SiteLocale }) {
  return (
    <>
      <P>
        Trust Agent lets an organization use AI agents under rules it controls. Administrators
        decide which models people use, what their agents can do and how much they can spend.
        The Windows desktop app — Hermes Agent, governed — applies those rules on every device.
      </P>

      <H2 id="parts">The three parts</H2>
      <DocTable
        head={["Part", "Who uses it", "What it does"]}
        rows={[
          [
            "Provider Console",
            "The platform operator",
            "Creates and activates organizations, sets their initial budget and runs the model gateway. It doesn't manage an organization's people or policies.",
          ],
          [
            "Admin Console",
            "Each organization's administrators",
            "People and departments, approved models, budgets, policies, agent profiles, devices, the vault, the audit log and branding.",
          ],
          [
            "Desktop app",
            "Employees",
            "Hermes Agent running under the organization's signed policy, with the organization's name, logo and colors.",
          ],
        ]}
      />

      <H2 id="control">How control flows</H2>
      <Steps
        items={[
          {
            title: "The provider activates your organization",
            body: "A new organization starts disabled and without budget until the provider activates it.",
          },
          {
            title: "Your administrators set the rules",
            body: "In the Admin Console they add people and departments, approve models, set budgets and write policies.",
          },
          {
            title: "Each employee activates the desktop app",
            body: "With the portal URL, the organization code and a one-time token issued for that person.",
          },
          {
            title: "Every device follows the signed policy",
            body: "The app downloads your organization's policy, verifies its signature, applies it and keeps it up to date.",
          },
        ]}
      />

      <H2 id="next">Where to go next</H2>
      <DocLinks hrefs={NEXT} locale={locale} />

      <Callout title="Example project">
        Trust Agent is built on <B>Hermes Agent</B> by Nous Research and released under the MIT
        License. It is provided as is, without warranty: if you deploy it, you are responsible
        for your deployment, your users and your data.
      </Callout>
    </>
  );
}

function Es({ locale }: { locale: SiteLocale }) {
  return (
    <>
      <P>
        Trust Agent permite que una organización use agentes de IA bajo reglas que ella controla.
        Los administradores deciden qué modelos usa cada persona, qué pueden hacer sus agentes y
        cuánto pueden gastar. La app de escritorio para Windows —Hermes Agent, gobernado— aplica
        esas reglas en cada equipo.
      </P>

      <H2 id="parts">Las tres partes</H2>
      <DocTable
        head={["Parte", "Quién la usa", "Qué hace"]}
        rows={[
          [
            "Provider Console",
            "El operador de la plataforma",
            "Crea y activa organizaciones, fija su presupuesto inicial y opera el gateway de modelos. No gestiona a la gente ni las políticas de una organización.",
          ],
          [
            "Admin Console",
            "Los administradores de cada organización",
            "Personas y departamentos, modelos aprobados, presupuestos, políticas, perfiles de agente, dispositivos, la bóveda, la auditoría y la marca.",
          ],
          [
            "App de escritorio",
            "Los empleados",
            "Hermes Agent funcionando bajo la política firmada de la organización, con su nombre, su logo y sus colores.",
          ],
        ]}
      />

      <H2 id="control">Cómo fluye el control</H2>
      <Steps
        items={[
          {
            title: "El proveedor activa tu organización",
            body: "Una organización nueva queda desactivada y sin presupuesto hasta que el proveedor la activa.",
          },
          {
            title: "Tus administradores fijan las reglas",
            body: "En la Admin Console crean personas y departamentos, aprueban modelos, fijan presupuestos y escriben políticas.",
          },
          {
            title: "Cada empleado activa la app de escritorio",
            body: "Con la URL del portal, el código de organización y un token de un solo uso emitido para esa persona.",
          },
          {
            title: "Cada equipo sigue la política firmada",
            body: "La app descarga la política de tu organización, verifica su firma, la aplica y la mantiene al día.",
          },
        ]}
      />

      <H2 id="next">Siguientes pasos</H2>
      <DocLinks hrefs={NEXT} locale={locale} />

      <Callout title="Proyecto de ejemplo">
        Trust Agent está construido sobre <B>Hermes Agent</B> de Nous Research y se publica bajo la
        licencia MIT. Se entrega tal cual, sin garantía: si lo despliegas, eres responsable de tu
        despliegue, de tus usuarios y de tus datos.
      </Callout>
    </>
  );
}
