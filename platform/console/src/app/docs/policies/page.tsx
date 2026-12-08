import type { Metadata } from "next";
import { docPage, docTitle } from "@/components/docs/nav";
import { A, B, Callout, DocArticle, DocTable, H2, P, Steps, UL } from "@/components/docs/prose";
import { getSiteLocale } from "@/lib/site-locale.server";

const HREF = "/docs/policies";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getSiteLocale();
  return { title: docTitle(HREF, locale), description: docPage(HREF).description[locale] };
}

export default async function Policies() {
  const locale = await getSiteLocale();
  return (
    <DocArticle href={HREF} locale={locale}>
      {locale === "es" ? <Es /> : <En />}
    </DocArticle>
  );
}

function En() {
  return (
    <>
      <P>
        A policy decides what agents can do on your organization&apos;s devices. You manage
        policies in <B>Policies</B> in the Admin Console; devices receive them as a signed
        bundle.
      </P>

      <H2 id="controls">What a policy controls</H2>
      <UL>
        <li>
          <B>Capabilities</B> — terminal, code execution, file editing, web access, the built-in
          browser, memory, subagents, skills, scheduled tasks, voice and the credential vault.
          Agents only get the tools of the capabilities that are on.
        </li>
        <li>
          <B>Models and connections</B> — which approved models and which vault connections and
          connectors an agent may use.
        </li>
        <li>
          <B>Agent profiles</B> — which profiles from your <B>Agents</B> marketplace people get,
          and which one they start with.
        </li>
        <li>
          <B>Command approval</B> — manual (approve every command), smart, or off.
        </li>
        <li>
          <B>Web domains</B> — an allowlist or blocklist of the sites agents can reach.
        </li>
        <li>
          <B>Offline grace and revocation</B> — how long a device keeps working without reaching
          the platform, and whether a revoked device locks or stays read-only.
        </li>
      </UL>

      <H2 id="create">Create and apply a policy</H2>
      <Steps
        items={[
          {
            title: "Create it",
            body: (
              <>
                In <B>Policies</B>, choose <B>New policy</B>, give it a name and a description, and
                pick a starting point.
              </>
            ),
          },
          {
            title: "Choose what it allows",
            body: "Turn capabilities on or off and adjust the details you need.",
          },
          {
            title: "Apply it",
            body: (
              <>
                Apply it to a department or to a person. Before applying, the{" "}
                <B>Effective policy diff</B> shows exactly what changes for them.
              </>
            ),
          },
        ]}
      />

      <H2 id="combine">How levels combine</H2>
      <P>
        Rules can exist for the organization, a department and a person. The effective policy
        is always the <B>most restrictive</B> combination — a denial at any level can&apos;t be
        relaxed by another level:
      </P>
      <DocTable
        head={["Type of setting", "Result"]}
        rows={[
          ["On / off switches", "On only if every level allows it."],
          ["Numbers and limits", "The lowest value wins."],
          ["Allowed lists", "Only what every level allows."],
          ["Blocked lists", "Everything any level blocks."],
          ["Command approval", "The strictest mode wins (manual, then smart, then off)."],
        ]}
      />
      <P>
        Some protections are set by the provider for every organization and can&apos;t be
        changed; the console shows them under <B>Provider protections</B>.
      </P>

      <H2 id="delivery">From the console to the device</H2>
      <P>
        When a policy changes, the platform issues a new bundle signed with RS256. Devices fetch
        it when they start, every five minutes, and whenever someone chooses <B>Sync policy</B>.
        Before applying it they check the signature, the expiry and that it isn&apos;t a
        replay. Without a valid policy the agent&apos;s tools are blocked.
      </P>
      <Callout>
        The agent can&apos;t modify or remove its own runtime or governance. That rule is built
        in and no policy can lift it. See <A href="/docs/security">Security</A>.
      </Callout>
    </>
  );
}

function Es() {
  return (
    <>
      <P>
        Una política decide qué pueden hacer los agentes en los equipos de tu organización. Las
        políticas se gestionan en <B>Policies</B> de la Admin Console y los equipos las reciben
        en un paquete firmado.
      </P>

      <H2 id="controls">Qué controla una política</H2>
      <UL>
        <li>
          <B>Capacidades</B>: terminal, ejecución de código, edición de archivos, acceso web, el
          navegador integrado, memoria, subagentes, skills, tareas programadas, voz y la bóveda de
          credenciales. Los agentes solo reciben las herramientas de las capacidades activadas.
        </li>
        <li>
          <B>Modelos y conexiones</B>: qué modelos aprobados y qué conexiones de la bóveda y
          conectores puede usar un agente.
        </li>
        <li>
          <B>Perfiles de agente</B>: qué perfiles del marketplace de <B>Agents</B> recibe cada
          persona y con cuál empieza.
        </li>
        <li>
          <B>Aprobación de comandos</B>: manual (aprobar cada comando), inteligente o desactivada.
        </li>
        <li>
          <B>Dominios web</B>: una lista de sitios permitidos o bloqueados para los agentes.
        </li>
        <li>
          <B>Gracia sin conexión y revocación</B>: cuánto tiempo sigue funcionando un equipo sin
          llegar a la plataforma, y si un equipo revocado se bloquea o queda en solo lectura.
        </li>
      </UL>

      <H2 id="create">Crear y aplicar una política</H2>
      <Steps
        items={[
          {
            title: "Créala",
            body: (
              <>
                En <B>Policies</B>, elige <B>New policy</B>, ponle nombre y descripción, y elige
                un punto de partida.
              </>
            ),
          },
          {
            title: "Elige qué permite",
            body: "Activa o desactiva capacidades y ajusta los detalles que necesites.",
          },
          {
            title: "Aplícala",
            body: (
              <>
                Aplícala a un departamento o a una persona. Antes de aplicarla,{" "}
                <B>Effective policy diff</B> muestra exactamente qué cambia para ellos.
              </>
            ),
          },
        ]}
      />

      <H2 id="combine">Cómo se combinan los niveles</H2>
      <P>
        Puede haber reglas para la organización, un departamento y una persona. La política
        efectiva es siempre la combinación <B>más restrictiva</B>: una denegación en cualquier
        nivel no la puede relajar otro nivel.
      </P>
      <DocTable
        head={["Tipo de ajuste", "Resultado"]}
        rows={[
          ["Interruptores sí / no", "Activado solo si todos los niveles lo permiten."],
          ["Números y límites", "Gana el valor más bajo."],
          ["Listas permitidas", "Solo lo que permiten todos los niveles."],
          ["Listas bloqueadas", "Todo lo que bloquee cualquier nivel."],
          ["Aprobación de comandos", "Gana el modo más estricto (manual, luego inteligente, luego desactivada)."],
        ]}
      />
      <P>
        Algunas protecciones las fija el proveedor para todas las organizaciones y no se pueden
        cambiar; la consola las muestra en <B>Provider protections</B>.
      </P>

      <H2 id="delivery">De la consola al equipo</H2>
      <P>
        Cuando cambia una política, la plataforma emite un paquete nuevo firmado con RS256. Los
        equipos lo descargan al iniciar, cada cinco minutos y cada vez que alguien elige{" "}
        <B>Sincronizar política</B>. Antes de aplicarlo verifican la firma, el vencimiento y que no
        sea una repetición. Sin una política válida, las herramientas del agente quedan
        bloqueadas.
      </P>
      <Callout>
        El agente no puede modificar ni eliminar su propio entorno ni su gobernanza. Esa regla
        viene integrada y ninguna política la puede levantar. Ver{" "}
        <A href="/docs/security">Seguridad</A>.
      </Callout>
    </>
  );
}
