import type { Metadata } from "next";
import { docPage, docTitle } from "@/components/docs/nav";
import { A, B, DocArticle, Faq } from "@/components/docs/prose";
import { getSiteLocale } from "@/lib/site-locale.server";

const HREF = "/docs/faq";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getSiteLocale();
  return { title: docTitle(HREF, locale), description: docPage(HREF).description[locale] };
}

export default async function FrequentQuestions() {
  const locale = await getSiteLocale();
  return (
    <DocArticle href={HREF} locale={locale}>
      <div className="mt-6">{locale === "es" ? <Es /> : <En />}</div>
    </DocArticle>
  );
}

function En() {
  return (
    <>
      <Faq question="Which operating systems does the desktop app support?">
        <p>Windows 10 and 11 (64-bit). macOS and Linux are coming soon.</p>
      </Faq>
      <Faq question="Where do employees get the app?">
        <p>
          From their administrator, who sends the organization&apos;s download link and a
          one-time activation token. There is no public download.
        </p>
      </Faq>
      <Faq question="Does the provider manage our people or policies?">
        <p>
          No. The provider creates and activates organizations and runs the platform. Your
          administrators manage people, departments, models, budgets, policies and devices.
        </p>
      </Faq>
      <Faq question="How quickly do policy changes reach devices?">
        <p>
          Within about five minutes, or right away when someone chooses <B>Sync policy</B> in the
          app.
        </p>
      </Faq>
      <Faq question="What happens when a budget runs out?">
        <p>
          Model requests for the affected people pause, at the gateway, until an administrator
          raises the budget or the next period starts. See{" "}
          <A href="/docs/models-and-budgets">Models and budgets</A>.
        </p>
      </Faq>
      <Faq question="Can people work offline?">
        <p>
          Yes, with the last valid policy, for the offline grace period your organization sets.
          After that the app switches to restricted mode until it can sync again.
        </p>
      </Faq>
      <Faq question="What if a laptop is lost?">
        <p>
          Revoke it in <B>Devices</B>. Its model keys are blocked at the gateway at once, and the
          app switches to restricted mode the next time it connects.
        </p>
      </Faq>
      <Faq question="Can we use our own model provider?">
        <p>
          If your provider allows it, add your own AI provider in <B>Models</B> (bring your own
          key).
        </p>
      </Faq>
      <Faq question="Can the agent turn off its own governance?">
        <p>
          No. The agent can&apos;t modify or remove its runtime or governance plugin, and no
          policy can grant that.
        </p>
      </Faq>
      <Faq question="Is Trust Agent open source?">
        <p>
          Yes. It&apos;s an example project under the MIT License, built on{" "}
          <A href="https://github.com/NousResearch/hermes-agent">Hermes Agent</A> by Nous Research,
          and provided as is, without warranty or support.
        </p>
      </Faq>
    </>
  );
}

function Es() {
  return (
    <>
      <Faq question="¿Qué sistemas operativos soporta la app de escritorio?">
        <p>Windows 10 y 11 (64 bits). macOS y Linux llegarán pronto.</p>
      </Faq>
      <Faq question="¿Dónde consiguen la app los empleados?">
        <p>
          Se la da su administrador, que envía el enlace de descarga de la organización y un token
          de activación de un solo uso. No hay descarga pública.
        </p>
      </Faq>
      <Faq question="¿El proveedor gestiona a nuestra gente o nuestras políticas?">
        <p>
          No. El proveedor crea y activa organizaciones y opera la plataforma. Tus administradores
          gestionan personas, departamentos, modelos, presupuestos, políticas y equipos.
        </p>
      </Faq>
      <Faq question="¿Cuánto tardan los cambios de política en llegar a los equipos?">
        <p>
          Unos cinco minutos, o al momento si alguien elige <B>Sincronizar política</B> en la app.
        </p>
      </Faq>
      <Faq question="¿Qué pasa cuando se agota un presupuesto?">
        <p>
          Las solicitudes a los modelos de las personas afectadas se pausan, en el gateway, hasta
          que un administrador aumente el presupuesto o empiece el siguiente periodo. Ver{" "}
          <A href="/docs/models-and-budgets">Modelos y presupuestos</A>.
        </p>
      </Faq>
      <Faq question="¿Se puede trabajar sin conexión?">
        <p>
          Sí, con la última política válida, durante la gracia sin conexión que fija tu
          organización. Después la app pasa a modo restringido hasta que pueda sincronizar.
        </p>
      </Faq>
      <Faq question="¿Y si se pierde una laptop?">
        <p>
          Revócala en <B>Devices</B>. Sus claves de modelo se bloquean en el gateway de inmediato y
          la app pasa a modo restringido la próxima vez que se conecte.
        </p>
      </Faq>
      <Faq question="¿Podemos usar nuestro propio proveedor de modelos?">
        <p>
          Si tu proveedor lo permite, agrega tu propio proveedor de IA en <B>Models</B> (tu propia
          clave).
        </p>
      </Faq>
      <Faq question="¿El agente puede desactivar su propia gobernanza?">
        <p>
          No. El agente no puede modificar ni eliminar su entorno ni el plugin de gobernanza, y
          ninguna política puede concederlo.
        </p>
      </Faq>
      <Faq question="¿Trust Agent es de código abierto?">
        <p>
          Sí. Es un proyecto de ejemplo bajo la licencia MIT, construido sobre{" "}
          <A href="https://github.com/NousResearch/hermes-agent">Hermes Agent</A> de Nous Research,
          y se entrega tal cual, sin garantía ni soporte.
        </p>
      </Faq>
    </>
  );
}
