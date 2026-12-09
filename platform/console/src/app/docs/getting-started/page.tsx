import type { Metadata } from "next";
import { docPage, docTitle } from "@/components/docs/nav";
import { A, B, Callout, DocArticle, H2, P, Steps } from "@/components/docs/prose";
import { getSiteLocale } from "@/lib/site-locale.server";

const HREF = "/docs/getting-started";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getSiteLocale();
  return { title: docTitle(HREF, locale), description: docPage(HREF).description[locale] };
}

export default async function GettingStarted() {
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
        This guide is for organization administrators. It takes you from the first sign-in to
        the first governed device. The section names match the Admin Console menu.
      </P>

      <H2 id="sign-in">1. Sign in</H2>
      <P>
        Choose <A href="/login">Sign in</A> and enter your organization code, your email and your
        password. If your organization requires multi-factor authentication, you set up an
        authenticator app the first time and enter its code at each sign-in.
      </P>
      <Callout>
        New organization? <A href="/signup">Create one</A>. It stays disabled and without budget
        until your provider activates it; you can sign in and look around in the meantime.
      </Callout>

      <H2 id="setup">2. Set up your organization</H2>
      <Steps
        items={[
          {
            title: "Add departments",
            body: (
              <>
                In <B>Departments</B>, choose <B>Add department</B>. You can give each one an
                initial monthly budget.
              </>
            ),
          },
          {
            title: "Invite people",
            body: (
              <>
                In <B>Users &amp; Roles</B>, choose <B>Invite user</B> and enter their email,
                department and initial role.
              </>
            ),
          },
          {
            title: "Approve models",
            body: (
              <>
                In <B>Models</B>, the catalog shows the models your provider offers. Approve the
                ones your organization can use, for the whole organization, a department or a
                person.
              </>
            ),
          },
          {
            title: "Set budgets",
            body: (
              <>
                In <B>Budgets</B>, set the organization budget and, under it, department and
                personal limits — daily, weekly or monthly, in AI Credits.
              </>
            ),
          },
          {
            title: "Write policies",
            body: (
              <>
                In <B>Policies</B>, create a policy, turn capabilities on or off and apply it to a
                department or a person. See <A href="/docs/policies">Policies</A>.
              </>
            ),
          },
          {
            title: "Make it yours",
            body: (
              <>
                In <B>Branding</B>, set the product name, tagline, accent color and logos your
                people see in the console and on their desktops.
              </>
            ),
          },
        ]}
      />

      <H2 id="devices">3. Bring people onto the desktop app</H2>
      <Steps
        items={[
          {
            title: "Share the download link",
            body: (
              <>
                <B>Desktop Download</B> shows your organization&apos;s stable download link. Copy
                it, or send it to an employee&apos;s email from the same page.
              </>
            ),
          },
          {
            title: "Issue an activation token",
            body: (
              <>
                In <B>Devices</B>, choose <B>Enrol device</B> and pick the person — or use{" "}
                <B>Token</B> on their row in <B>Users &amp; Roles</B>. The token works once and is
                shown only once, so send it straight to the person.
              </>
            ),
          },
          {
            title: "The employee activates the app",
            body: (
              <>
                They install the app and enter the portal URL, the organization code and the
                token. See <A href="/docs/desktop">Desktop app</A>.
              </>
            ),
          },
        ]}
      />

      <H2 id="operate">4. Operate</H2>
      <P>
        <B>Overview</B> and <B>Usage</B> show activity and spending, <B>Devices</B> lists enrolled
        devices and lets you revoke one, and <B>Audit Log</B> records administrative changes.
        When you change a policy, devices pick it up on their next sync — within about five
        minutes, or right away if the person chooses <B>Sync policy</B> in the app.
      </P>
    </>
  );
}

function Es() {
  return (
    <>
      <P>
        Esta guía es para los administradores de la organización. Te lleva del primer inicio de
        sesión al primer equipo gobernado. Los nombres de las secciones son los del menú de la
        Admin Console, que está en inglés.
      </P>

      <H2 id="sign-in">1. Inicia sesión</H2>
      <P>
        Elige <A href="/login">Iniciar sesión</A> e ingresa el código de tu organización, tu
        correo y tu contraseña. Si tu organización exige autenticación multifactor, la primera vez
        configuras una app autenticadora y en cada inicio de sesión ingresas su código.
      </P>
      <Callout>
        ¿Organización nueva? <A href="/signup">Créala</A>. Queda desactivada y sin presupuesto
        hasta que tu proveedor la active; mientras tanto puedes iniciar sesión y recorrerla.
      </Callout>

      <H2 id="setup">2. Configura tu organización</H2>
      <Steps
        items={[
          {
            title: "Crea departamentos",
            body: (
              <>
                En <B>Departments</B>, elige <B>Add department</B>. A cada uno le puedes dar un
                presupuesto mensual inicial.
              </>
            ),
          },
          {
            title: "Invita a las personas",
            body: (
              <>
                En <B>Users &amp; Roles</B>, elige <B>Invite user</B> e ingresa su correo, su
                departamento y su rol inicial.
              </>
            ),
          },
          {
            title: "Aprueba modelos",
            body: (
              <>
                En <B>Models</B>, el catálogo muestra los modelos que ofrece tu proveedor. Aprueba
                los que tu organización puede usar, para toda la organización, un departamento o
                una persona.
              </>
            ),
          },
          {
            title: "Fija presupuestos",
            body: (
              <>
                En <B>Budgets</B>, fija el presupuesto de la organización y, debajo, los límites
                por departamento y por persona: diarios, semanales o mensuales, en AI Credits.
              </>
            ),
          },
          {
            title: "Escribe políticas",
            body: (
              <>
                En <B>Policies</B>, crea una política, activa o desactiva capacidades y aplícala a
                un departamento o a una persona. Ver <A href="/docs/policies">Políticas</A>.
              </>
            ),
          },
          {
            title: "Ponle tu marca",
            body: (
              <>
                En <B>Branding</B>, define el nombre del producto, el lema, el color de acento y
                los logos que tu gente ve en la consola y en su escritorio.
              </>
            ),
          },
        ]}
      />

      <H2 id="devices">3. Lleva a tu gente a la app de escritorio</H2>
      <Steps
        items={[
          {
            title: "Comparte el enlace de descarga",
            body: (
              <>
                <B>Desktop Download</B> muestra el enlace de descarga estable de tu organización.
                Cópialo o envíalo al correo de un empleado desde la misma página.
              </>
            ),
          },
          {
            title: "Emite un token de activación",
            body: (
              <>
                En <B>Devices</B>, elige <B>Enrol device</B> y selecciona a la persona, o usa{" "}
                <B>Token</B> en su fila de <B>Users &amp; Roles</B>. El token sirve una sola vez y
                se muestra una sola vez: envíaselo directamente a la persona.
              </>
            ),
          },
          {
            title: "El empleado activa la app",
            body: (
              <>
                Instala la app e ingresa la URL del portal, el código de organización y el token.
                Ver <A href="/docs/desktop">App de escritorio</A>.
              </>
            ),
          },
        ]}
      />

      <H2 id="operate">4. Opera</H2>
      <P>
        <B>Overview</B> y <B>Usage</B> muestran la actividad y el gasto, <B>Devices</B> lista los
        equipos activados y permite revocar uno, y <B>Audit Log</B> registra los cambios
        administrativos. Cuando cambias una política, los equipos la reciben en su siguiente
        sincronización: en unos cinco minutos, o al momento si la persona elige{" "}
        <B>Sync policy</B> en la app.
      </P>
    </>
  );
}
