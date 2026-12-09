import type { Metadata } from "next";
import { docPage, docTitle } from "@/components/docs/nav";
import { A, Callout, Code, CodeBlock, DocArticle, DocTable, H2, P, UL } from "@/components/docs/prose";
import type { SiteLocale } from "@/lib/site-locale";
import { getSiteLocale } from "@/lib/site-locale.server";

const HREF = "/docs/self-hosting";
const REPO = "https://github.com/jarceg884/Proyecto-U";

const INSTALL = `git clone ${REPO}.git trust-agent
cd trust-agent

# Local development (everything on 127.0.0.1)
scripts/setup.sh

# Server with your own IP or domain
TRUST_PUBLIC_BASE_URL=http://YOUR-IP-OR-DOMAIN scripts/setup.sh`;

const MODELS = `# In .env: your model provider's endpoint and key
#   TRUST_MAAS_ENDPOINT=https://your-endpoint/v1
#   TRUST_MAAS_API_KEY=<your key>
#   TRUST_LITELLM_BASE_URL=http://127.0.0.1:4000
#   TRUST_LITELLM_MASTER_KEY=<LITELLM_MASTER_KEY from your .env>
docker compose --profile litellm up -d
docker compose up -d api jobs-worker spend-worker attestation-worker
curl -s http://127.0.0.1:4000/health/liveliness`;

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getSiteLocale();
  return { title: docTitle(HREF, locale), description: docPage(HREF).description[locale] };
}

export default async function SelfHosting() {
  const locale = await getSiteLocale();
  return (
    <DocArticle href={HREF} locale={locale}>
      {locale === "es" ? <Es locale={locale} /> : <En locale={locale} />}
    </DocArticle>
  );
}

function En({ locale }: { locale: SiteLocale }) {
  return (
    <>
      <P>
        The whole platform — Provider Console, Admin Console, control plane, identity provider,
        workers and model gateway — runs with Docker Compose on one Linux host. The source code
        is public: <A href={REPO}>github.com/jarceg884/Proyecto-U</A>.
      </P>
      <Callout tone="warning" title="Bring your own everything">
        The repository includes no credentials, signing certificates, model keys or access to
        anyone&apos;s servers. You generate your own, and you are responsible for your deployment.
      </Callout>

      <H2 id="requirements">Requirements</H2>
      <DocTable
        head={["Requirement", "Tested with"]}
        rows={[
          ["Linux x86_64 host", "Ubuntu 24.04 (the stack uses host networking)"],
          ["Docker Engine", "27.x"],
          ["Docker Compose v2", "2.40"],
          ["Free memory / disk", "About 4 GB / 10 GB"],
        ]}
      />

      <H2 id="install">Install</H2>
      <CodeBlock code={INSTALL} locale={locale} />
      <P>
        <Code>scripts/setup.sh</Code> creates <Code>.env</Code>, generates the missing secrets,
        builds and starts the stack, runs the migrations and a smoke test. At the end it prints
        the provider operator&apos;s one-time password: save it — it&apos;s shown once and must
        be changed at the first sign-in.
      </P>

      <H2 id="services">What runs</H2>
      <DocTable
        head={["Service", "Port", "Role"]}
        rows={[
          ["console", "3100", "Admin Console — this site"],
          ["provider-console", "3200", "Provider Console"],
          ["api", "8000", "Control plane"],
          ["idp", "8080", "Identity provider (Keycloak)"],
          ["db", "55432 (local only)", "PostgreSQL"],
          ["workers", "—", "Jobs, spend and budget cutoffs, device attestation"],
          ["litellm", "4000", "Model gateway (litellm profile)"],
        ]}
      />

      <H2 id="models">Connect real models</H2>
      <P>
        By default the stack uses a test double for the gateway. To govern real spending, start
        the real LiteLLM proxy with your provider&apos;s endpoint and key:
      </P>
      <CodeBlock code={MODELS} locale={locale} />

      <H2 id="ai-credits">AI Credits rate</H2>
      <P>
        Organizations see budgets, usage, exports and prices only in AI Credits; the Provider
        Console shows USD next to the credits. Set how many credits one billed US dollar is worth
        with <Code>TRUST_AI_CREDITS_PER_USD</Code> in your <Code>.env</Code> —{" "}
        <Code>.env.example</Code> documents the default. Your margin is part of the billed
        amount; bring-your-own-key models have none.
      </P>
      <Callout>
        Accounting stays in USD cents, so changing the rate re-expresses every organization&apos;s
        figures at once. Pick it before you open the platform to customers.
      </Callout>

      <H2 id="network">Network and TLS</H2>
      <UL>
        <li>
          Employees&apos; devices only need the console port (3100). It forwards an allowlist of
          the routes they need — download pages, device APIs and model inference — and answers
          404 to everything else.
        </li>
        <li>
          For production, put a reverse proxy with TLS (nginx, Caddy…) in front and use your own
          domains. The repository README lists the variables to set.
        </li>
      </UL>

      <H2 id="desktop">Desktop installer</H2>
      <P>
        The Windows installer (about 1.8 GB) isn&apos;t stored in git. Build it from Hermes
        Desktop, test it on a Windows machine with <Code>Add-AppxPackage -Stage</Code>, then
        publish it with <Code>scripts/publish_universal_installer.py</Code>. The same installer
        serves every active organization; branding, portal, models and policy are applied when
        each employee activates it.
      </P>
      <Callout>
        Full instructions, backups and troubleshooting are in the repository&apos;s{" "}
        <A href={`${REPO}#readme`}>README</A>.
      </Callout>
    </>
  );
}

function Es({ locale }: { locale: SiteLocale }) {
  return (
    <>
      <P>
        Toda la plataforma —Provider Console, Admin Console, plano de control, proveedor de
        identidad, workers y gateway de modelos— corre con Docker Compose en un solo servidor
        Linux. El código fuente es público: <A href={REPO}>github.com/jarceg884/Proyecto-U</A>.
      </P>
      <Callout tone="warning" title="Todo lo pones tú">
        El repositorio no incluye credenciales, certificados de firma, claves de modelos ni acceso
        a los servidores de nadie. Generas los tuyos y eres responsable de tu despliegue.
      </Callout>

      <H2 id="requirements">Requisitos</H2>
      <DocTable
        head={["Requisito", "Probado con"]}
        rows={[
          ["Servidor Linux x86_64", "Ubuntu 24.04 (el stack usa la red del host)"],
          ["Docker Engine", "27.x"],
          ["Docker Compose v2", "2.40"],
          ["Memoria / disco libres", "Unos 4 GB / 10 GB"],
        ]}
      />

      <H2 id="install">Instalación</H2>
      <CodeBlock code={INSTALL} locale={locale} />
      <P>
        <Code>scripts/setup.sh</Code> crea el <Code>.env</Code>, genera los secretos que falten,
        construye y levanta el stack, corre las migraciones y una prueba de humo. Al final imprime
        la contraseña de un solo uso del operador del proveedor: guárdala, se muestra una sola vez
        y hay que cambiarla en el primer inicio de sesión.
      </P>

      <H2 id="services">Qué se ejecuta</H2>
      <DocTable
        head={["Servicio", "Puerto", "Función"]}
        rows={[
          ["console", "3100", "Admin Console (este sitio)"],
          ["provider-console", "3200", "Provider Console"],
          ["api", "8000", "Plano de control"],
          ["idp", "8080", "Proveedor de identidad (Keycloak)"],
          ["db", "55432 (solo local)", "PostgreSQL"],
          ["workers", "—", "Tareas, gasto y cortes de presupuesto, atestación de equipos"],
          ["litellm", "4000", "Gateway de modelos (perfil litellm)"],
        ]}
      />

      <H2 id="models">Conecta modelos reales</H2>
      <P>
        Por defecto el stack usa un doble de pruebas para el gateway. Para gobernar gasto real,
        levanta el proxy LiteLLM real con el endpoint y la clave de tu proveedor:
      </P>
      <CodeBlock code={MODELS} locale={locale} />

      <H2 id="ai-credits">Tasa de AI Credits</H2>
      <P>
        Las organizaciones ven presupuestos, uso, exportaciones y precios solo en AI Credits; el
        Provider Console muestra USD junto a los créditos. Define cuántos créditos vale un dólar
        facturado con <Code>TRUST_AI_CREDITS_PER_USD</Code> en tu <Code>.env</Code>;{" "}
        <Code>.env.example</Code> documenta el valor por defecto. Tu margen forma parte del monto
        facturado; los modelos con clave propia no llevan margen.
      </P>
      <Callout>
        La contabilidad sigue en centavos de USD, así que cambiar la tasa re-expresa a la vez las
        cifras de todas las organizaciones. Elígela antes de abrir la plataforma a clientes.
      </Callout>

      <H2 id="network">Red y TLS</H2>
      <UL>
        <li>
          Los equipos de los empleados solo necesitan el puerto de la consola (3100). Reenvía una
          lista cerrada de las rutas que necesitan —páginas de descarga, APIs del equipo e
          inferencia de modelos— y responde 404 a todo lo demás.
        </li>
        <li>
          Para producción, pon delante un proxy inverso con TLS (nginx, Caddy…) y usa tus propios
          dominios. El README del repositorio lista las variables a fijar.
        </li>
      </UL>

      <H2 id="desktop">Instalador de escritorio</H2>
      <P>
        El instalador de Windows (unos 1.8 GB) no se guarda en git. Se construye a partir de
        Hermes Desktop, se prueba en un Windows con <Code>Add-AppxPackage -Stage</Code> y se
        publica con <Code>scripts/publish_universal_installer.py</Code>. El mismo instalador sirve
        a todas las organizaciones activas; la marca, el portal, los modelos y la política se
        aplican cuando cada empleado lo activa.
      </P>
      <Callout>
        Las instrucciones completas, los respaldos y la solución de problemas están en el{" "}
        <A href={`${REPO}#readme`}>README</A> del repositorio.
      </Callout>
    </>
  );
}
