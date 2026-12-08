import type { Metadata } from "next";
import { docPage, docTitle } from "@/components/docs/nav";
import { B, Callout, DocArticle, DocTable, Faq, H2, P, Steps, UL } from "@/components/docs/prose";
import { getSiteLocale } from "@/lib/site-locale.server";

const HREF = "/docs/desktop";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getSiteLocale();
  return { title: docTitle(HREF, locale), description: docPage(HREF).description[locale] };
}

export default async function DesktopApp() {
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
        The desktop app is Hermes Agent configured and governed by your organization. It runs on
        Windows 10 and 11 (64-bit); macOS and Linux are coming soon. Your administrator sends you
        everything you need: the download link and a one-time activation token.
      </P>

      <H2 id="install">Install</H2>
      <Steps
        items={[
          {
            title: "Open the download link from your administrator",
            body: "The page shows your organization and the Windows installer (.msix). The download is large — about 1.8 GB — because it includes the complete agent.",
          },
          {
            title: "Install the certificate, if the page offers one",
            body: (
              <>
                When the page shows <B>Download certificate (.cer)</B>, install it before the app:
                open the file, choose <B>Install Certificate</B>, then <B>Local Machine</B>, and
                place it in the <B>Trusted People</B> store. Windows needs it to trust an app
                signed with your provider&apos;s own certificate.
              </>
            ),
          },
          {
            title: "Open the .msix file and choose Install",
            body: "Windows installs the app and adds it to the Start menu.",
          },
        ]}
      />

      <H2 id="activate">Activate</H2>
      <P>
        The first time it opens, the app asks you to <B>Activate your organization</B>:
      </P>
      <DocTable
        head={["Field", "What to enter"]}
        rows={[
          ["Portal URL", "The address of your organization's console, as your administrator gave it to you."],
          ["Organization", "Your organization code."],
          ["Organization token", "The one-time token from your administrator. It activates a single device."],
        ]}
      />
      <P>
        Choose <B>Activate and install</B>. The app checks your organization, applies its name,
        logo and colors, and downloads its policy. From then on you work as usual: the policy
        decides which models, tools and connections are available.
      </P>

      <H2 id="daily">Day to day</H2>
      <UL>
        <li>
          <B>Settings → Governance</B> shows your organization, the policy version, approved
          models, allowed tools and connectors, your remaining budget, the offline grace period
          and the last sync.
        </li>
        <li>
          Policy changes arrive on their own every few minutes. <B>Sync policy</B> fetches the
          latest one right away.
        </li>
        <li>
          If a budget runs out, the app shows <B>AI budget used up</B> and pauses model requests
          until an administrator raises the budget or the next period starts.
        </li>
        <li>
          Without a connection, the app keeps working with the last valid policy for the offline
          grace period your organization sets. After that — or if the device is revoked — it
          switches to <B>Restricted</B> mode.
        </li>
      </UL>

      <H2 id="help">Troubleshooting</H2>
      <div className="mt-4">
        <Faq question="The token is rejected">
          <p>
            Each token works once and only for the person it was issued to. Ask your administrator
            for a new one.
          </p>
        </Faq>
        <Faq question="Windows refuses to install the package">
          <p>
            Check that the certificate from the download page is in <B>Local Machine → Trusted
            People</B>, then open the .msix again.
          </p>
        </Faq>
        <Faq question="The app says Restricted">
          <p>
            Open <B>Settings → Governance</B> and choose <B>Sync policy</B>. If it stays
            restricted, contact your administrator — the device may have been revoked or may have
            been offline for longer than the grace period.
          </p>
        </Faq>
      </div>

      <Callout>
        Administrators: the download link is in <B>Desktop Download</B> and tokens are issued in{" "}
        <B>Devices → Enrol device</B>.
      </Callout>
    </>
  );
}

function Es() {
  return (
    <>
      <P>
        La app de escritorio es Hermes Agent configurado y gobernado por tu organización.
        Funciona en Windows 10 y 11 (64 bits); macOS y Linux llegarán pronto. Tu administrador te
        envía todo lo que necesitas: el enlace de descarga y un token de activación de un solo
        uso.
      </P>

      <H2 id="install">Instalación</H2>
      <Steps
        items={[
          {
            title: "Abre el enlace de descarga que te envió tu administrador",
            body: "La página muestra tu organización y el instalador de Windows (.msix). La descarga es grande —unos 1.8 GB— porque incluye el agente completo.",
          },
          {
            title: "Instala el certificado, si la página lo ofrece",
            body: (
              <>
                Si la página muestra <B>Download certificate (.cer)</B>, instálalo antes que la
                app: abre el archivo, elige <B>Instalar certificado</B>, luego{" "}
                <B>Equipo local</B>, y colócalo en el almacén <B>Personas de confianza</B>. Windows
                lo necesita para confiar en una app firmada con el certificado propio de tu
                proveedor.
              </>
            ),
          },
          {
            title: "Abre el archivo .msix y elige Instalar",
            body: "Windows instala la app y la agrega al menú Inicio.",
          },
        ]}
      />

      <H2 id="activate">Activación</H2>
      <P>
        La primera vez que se abre, la app te pide <B>Activa tu organización</B>:
      </P>
      <DocTable
        head={["Campo", "Qué ingresar"]}
        rows={[
          ["URL del portal", "La dirección de la consola de tu organización, tal como te la dio tu administrador."],
          ["Organización", "El código de tu organización."],
          ["Token de la organización", "El token de un solo uso que te dio tu administrador. Activa un único dispositivo."],
        ]}
      />
      <P>
        Elige <B>Activar e instalar</B>. La app verifica tu organización, aplica su nombre, su
        logo y sus colores, y descarga su política. Desde ahí trabajas como siempre: la política
        decide qué modelos, herramientas y conexiones tienes disponibles.
      </P>

      <H2 id="daily">En el día a día</H2>
      <UL>
        <li>
          <B>Configuración → Gobernanza</B> muestra tu organización, la versión de la política, los
          modelos aprobados, las herramientas y conectores permitidos, tu presupuesto restante, la
          gracia sin conexión y la última sincronización.
        </li>
        <li>
          Los cambios de política llegan solos cada pocos minutos. <B>Sincronizar política</B>{" "}
          trae la última al momento.
        </li>
        <li>
          Si se agota un presupuesto, la app muestra <B>Presupuesto de IA agotado</B> y pausa las
          solicitudes a los modelos hasta que un administrador lo aumente o empiece el siguiente
          periodo.
        </li>
        <li>
          Sin conexión, la app sigue funcionando con la última política válida durante la gracia
          sin conexión que fija tu organización. Después de eso —o si el equipo es revocado— pasa a
          modo <B>Restringido</B>.
        </li>
      </UL>

      <H2 id="help">Solución de problemas</H2>
      <div className="mt-4">
        <Faq question="El token es rechazado">
          <p>
            Cada token sirve una sola vez y solo para la persona a la que se emitió. Pide uno nuevo
            a tu administrador.
          </p>
        </Faq>
        <Faq question="Windows no quiere instalar el paquete">
          <p>
            Revisa que el certificado de la página de descarga esté en{" "}
            <B>Equipo local → Personas de confianza</B> y vuelve a abrir el .msix.
          </p>
        </Faq>
        <Faq question="La app dice Restringido">
          <p>
            Abre <B>Configuración → Gobernanza</B> y elige <B>Sincronizar política</B>. Si sigue
            restringida, contacta a tu administrador: el equipo pudo ser revocado o haber estado
            sin conexión más tiempo que la gracia permitida.
          </p>
        </Faq>
      </div>

      <Callout>
        Administradores: el enlace de descarga está en <B>Desktop Download</B> y los tokens se
        emiten en <B>Devices → Enrol device</B>.
      </Callout>
    </>
  );
}
