import type { Metadata } from "next";
import { docPage, docTitle } from "@/components/docs/nav";
import { B, Callout, DocArticle, DocTable, H2, P, UL } from "@/components/docs/prose";
import { getSiteLocale } from "@/lib/site-locale.server";

const HREF = "/docs/models-and-budgets";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getSiteLocale();
  return { title: docTitle(HREF, locale), description: docPage(HREF).description[locale] };
}

export default async function ModelsAndBudgets() {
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
      <H2 id="models">Models</H2>
      <P>
        Your provider offers a catalog of models — for example, through its central MaaS. In{" "}
        <B>Models</B>, you approve the ones your organization can use, for the whole
        organization, a department or a person.
      </P>
      <UL>
        <li>
          Each person gets a <B>virtual key</B> at the model gateway that only works with their
          approved models and within their budget.
        </li>
        <li>
          The provider&apos;s own model keys stay on the server; they are never sent to devices.
        </li>
        <li>
          If your provider allows it, you can also add your own AI provider (bring your own key)
          from the same page.
        </li>
      </UL>

      <H2 id="ai-credits">AI Credits</H2>
      <P>
        Everything your organization uses is measured in <B>AI Credits</B>. Budgets, usage,
        exports and model prices are all in credits — the console and the desktop app never show
        a currency. <B>Models</B> shows what each model costs in credits per million tokens, and
        your provider decides what a credit costs.
      </P>
      <UL>
        <li>A request is charged in credits for the tokens it reads and writes.</li>
        <li>
          If you add your own AI provider, you declare its prices in credits per million tokens,
          so your own models count against the same budgets.
        </li>
      </UL>

      <H2 id="budgets">Budgets</H2>
      <P>
        Budgets are set in whole AI Credits in <B>Budgets</B>, at three levels that nest inside
        each other:
      </P>
      <DocTable
        head={["Level", "Rule"]}
        rows={[
          ["Organization", "The ceiling for everything else. The provider sets the initial amount when activating the organization."],
          ["Department", "All department budgets together can't exceed the organization budget."],
          ["Person", "The people in a department together can't exceed the department budget."],
        ]}
      />
      <UL>
        <li>Each budget can be daily, weekly or monthly. Periods follow UTC.</li>
        <li>
          Lowering a budget below what has already been spent in the current period needs an
          explicit confirmation and is recorded in the audit log.
        </li>
        <li>
          <B>Usage</B> shows spending, and <B>Budget history</B> shows closed periods.
        </li>
      </UL>

      <H2 id="cutoff">When a budget runs out</H2>
      <P>
        A background worker records spending from the gateway and checks budgets every 15
        seconds. When a budget runs out, the affected model keys are blocked at the gateway and
        the desktop app shows <B>AI budget used up</B>. Access resumes on its own when an
        administrator raises the budget or the next period starts.
      </P>
      <Callout>
        Because the cut happens at the gateway, it applies to every device and every agent of the
        affected people — not just to what the app shows.
      </Callout>
    </>
  );
}

function Es() {
  return (
    <>
      <H2 id="models">Modelos</H2>
      <P>
        Tu proveedor ofrece un catálogo de modelos, por ejemplo a través de su MaaS central. En{" "}
        <B>Models</B> apruebas los que tu organización puede usar, para toda la organización, un
        departamento o una persona.
      </P>
      <UL>
        <li>
          Cada persona recibe una <B>clave virtual</B> en el gateway de modelos que solo funciona
          con sus modelos aprobados y dentro de su presupuesto.
        </li>
        <li>
          Las claves de modelos del proveedor se quedan en el servidor: nunca se envían a los
          equipos.
        </li>
        <li>
          Si tu proveedor lo permite, también puedes agregar tu propio proveedor de IA (tu propia
          clave) desde la misma página.
        </li>
      </UL>

      <H2 id="ai-credits">AI Credits</H2>
      <P>
        Todo lo que usa tu organización se mide en <B>AI Credits</B>. Presupuestos, uso,
        exportaciones y precios de los modelos están en créditos: la consola y la app de escritorio
        nunca muestran una moneda. En <B>Models</B> ves cuánto cuesta cada modelo en créditos por
        millón de tokens, y tu proveedor decide cuánto cuesta un crédito.
      </P>
      <UL>
        <li>Cada solicitud se cobra en créditos según los tokens que lee y escribe.</li>
        <li>
          Si agregas tu propio proveedor de IA, declaras sus precios en créditos por millón de
          tokens, y tus modelos cuentan contra los mismos presupuestos.
        </li>
      </UL>

      <H2 id="budgets">Presupuestos</H2>
      <P>
        Los presupuestos se fijan en AI Credits enteros en <B>Budgets</B>, en tres niveles que se
        anidan:
      </P>
      <DocTable
        head={["Nivel", "Regla"]}
        rows={[
          ["Organización", "El techo de todo lo demás. El proveedor fija el monto inicial al activar la organización."],
          ["Departamento", "La suma de los presupuestos de departamento no puede superar el de la organización."],
          ["Persona", "La suma de las personas de un departamento no puede superar el del departamento."],
        ]}
      />
      <UL>
        <li>Cada presupuesto puede ser diario, semanal o mensual. Los periodos van en UTC.</li>
        <li>
          Bajar un presupuesto por debajo de lo ya gastado en el periodo actual requiere una
          confirmación explícita y queda en la auditoría.
        </li>
        <li>
          <B>Usage</B> muestra el gasto y <B>Budget history</B> los periodos cerrados.
        </li>
      </UL>

      <H2 id="cutoff">Cuando se agota un presupuesto</H2>
      <P>
        Un proceso en segundo plano registra el gasto del gateway y revisa los presupuestos cada
        15 segundos. Cuando uno se agota, las claves de modelo afectadas se bloquean en el gateway
        y la app de escritorio muestra <B>Presupuesto de IA agotado</B>. El acceso vuelve solo
        cuando un administrador aumenta el presupuesto o empieza el siguiente periodo.
      </P>
      <Callout>
        Como el corte ocurre en el gateway, aplica a todos los equipos y agentes de las personas
        afectadas, no solo a lo que muestra la app.
      </Callout>
    </>
  );
}
