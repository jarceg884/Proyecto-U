import type { Metadata } from "next";
import { docPage, docTitle } from "@/components/docs/nav";
import { B, Callout, Code, DocArticle, H2, P, UL } from "@/components/docs/prose";
import { getSiteLocale } from "@/lib/site-locale.server";

const HREF = "/docs/security";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getSiteLocale();
  return { title: docTitle(HREF, locale), description: docPage(HREF).description[locale] };
}

export default async function Security() {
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
        Trust Agent enforces your rules in three places: the control plane, the model gateway
        and the device. Hiding a setting in an interface isn&apos;t enough — each layer refuses
        what the policy doesn&apos;t allow.
      </P>

      <H2 id="console">Console access</H2>
      <UL>
        <li>
          Sign-in goes through your organization&apos;s identity provider (OpenID Connect with
          PKCE). The console keeps the session in httpOnly cookies, and every change carries a
          CSRF token.
        </li>
        <li>
          Administrators can protect their account with an authenticator app (TOTP), and the
          organization can require it for all administrative access.
        </li>
        <li>
          Repeated failed sign-ins lock sign-in temporarily: 30 seconds at first, doubling with
          each further failure up to 24 hours.
        </li>
      </UL>

      <H2 id="isolation">Organization isolation</H2>
      <P>
        All organizations share one PostgreSQL database, and row-level security keeps each
        organization&apos;s data apart. The application&apos;s database role can&apos;t bypass
        those rules.
      </P>

      <H2 id="policy">Policy integrity</H2>
      <UL>
        <li>
          Policies are delivered as a bundle signed with RS256. The private key exists only on the
          server; devices verify with the public key that ships with the governance plugin.
        </li>
        <li>
          Devices also check each bundle&apos;s expiry and reject replays. Without a valid
          bundle, the agent&apos;s tools are blocked.
        </li>
        <li>
          The agent can&apos;t modify or remove its own runtime or governance plugin — a built-in
          rule that applies in every organization and that no policy can lift.
        </li>
      </UL>

      <H2 id="models">Model access</H2>
      <UL>
        <li>
          The provider&apos;s model keys live only in the gateway&apos;s server environment.
        </li>
        <li>
          Each person uses a virtual key limited to their approved models and budget.
        </li>
        <li>
          Revoking a device or deleting a person blocks their keys at the gateway, so access stops
          everywhere — not only in the app. Disabling a person revokes their sessions and devices.
        </li>
      </UL>

      <H2 id="devices">Devices</H2>
      <UL>
        <li>
          Each device holds its own signed device token (RS256) and reports in with regular
          heartbeats.
        </li>
        <li>
          Activation tokens work once, for one person, and are shown only once in the console.
        </li>
        <li>
          A revoked device switches to restricted mode the next time it contacts the platform.
        </li>
      </UL>

      <H2 id="secrets">Secrets</H2>
      <P>
        Vault secrets use envelope encryption: each secret is encrypted with AES-256-GCM under its
        own data key, and that key is encrypted with a key-encryption key that never touches the
        database. Policies decide who can use each connection.
      </P>

      <H2 id="audit">Audit log</H2>
      <P>
        Administrative actions are written to an audit log whose entries are chained with hashes,
        so editing or removing an entry breaks the chain. Operators can check it with{" "}
        <Code>verify-audit-chain &lt;tenant_id&gt;</Code>.
      </P>

      <Callout tone="warning" title="Use TLS in production">
        A pilot running over plain HTTP sends activation tokens and model keys without
        encryption. Put a domain and TLS in front of the platform before real use — see{" "}
        <B>Self-hosting</B>.
      </Callout>
    </>
  );
}

function Es() {
  return (
    <>
      <P>
        Trust Agent hace cumplir tus reglas en tres lugares: el plano de control, el gateway de
        modelos y el equipo. Ocultar un ajuste en una interfaz no basta: cada capa rechaza lo que
        la política no permite.
      </P>

      <H2 id="console">Acceso a la consola</H2>
      <UL>
        <li>
          El inicio de sesión pasa por el proveedor de identidad de tu organización (OpenID
          Connect con PKCE). La consola guarda la sesión en cookies httpOnly y cada cambio lleva un
          token CSRF.
        </li>
        <li>
          Los administradores pueden proteger su cuenta con una app autenticadora (TOTP), y la
          organización puede exigirlo para todo acceso administrativo.
        </li>
        <li>
          Los intentos fallidos repetidos bloquean el inicio de sesión de forma temporal: 30
          segundos al principio, el doble con cada fallo adicional, hasta 24 horas.
        </li>
      </UL>

      <H2 id="isolation">Aislamiento entre organizaciones</H2>
      <P>
        Todas las organizaciones comparten una base de datos PostgreSQL, y la seguridad a nivel de
        fila mantiene separados los datos de cada una. El rol de base de datos de la aplicación no
        puede saltarse esas reglas.
      </P>

      <H2 id="policy">Integridad de las políticas</H2>
      <UL>
        <li>
          Las políticas se entregan en un paquete firmado con RS256. La clave privada existe solo
          en el servidor; los equipos verifican con la clave pública que viene con el plugin de
          gobernanza.
        </li>
        <li>
          Los equipos también verifican el vencimiento de cada paquete y rechazan repeticiones. Sin
          un paquete válido, las herramientas del agente quedan bloqueadas.
        </li>
        <li>
          El agente no puede modificar ni eliminar su propio entorno ni el plugin de gobernanza:
          es una regla integrada que aplica en todas las organizaciones y que ninguna política
          puede levantar.
        </li>
      </UL>

      <H2 id="models">Acceso a modelos</H2>
      <UL>
        <li>
          Las claves de modelos del proveedor viven solo en el entorno del servidor del gateway.
        </li>
        <li>
          Cada persona usa una clave virtual limitada a sus modelos aprobados y a su presupuesto.
        </li>
        <li>
          Revocar un equipo o eliminar a una persona bloquea sus claves en el gateway, así que el
          acceso se corta en todas partes, no solo en la app. Desactivar a una persona revoca sus
          sesiones y sus equipos.
        </li>
      </UL>

      <H2 id="devices">Equipos</H2>
      <UL>
        <li>
          Cada equipo tiene su propio token de dispositivo firmado (RS256) y se reporta con
          heartbeats periódicos.
        </li>
        <li>
          Los tokens de activación sirven una sola vez, para una persona, y la consola los muestra
          una sola vez.
        </li>
        <li>
          Un equipo revocado pasa a modo restringido la próxima vez que contacta a la plataforma.
        </li>
      </UL>

      <H2 id="secrets">Secretos</H2>
      <P>
        Los secretos de la bóveda usan cifrado de sobre: cada secreto se cifra con AES-256-GCM con
        su propia clave de datos, y esa clave se cifra con una clave maestra que nunca toca la base
        de datos. Las políticas deciden quién puede usar cada conexión.
      </P>

      <H2 id="audit">Auditoría</H2>
      <P>
        Las acciones administrativas se escriben en un registro de auditoría cuyas entradas están
        encadenadas con hashes: editar o borrar una entrada rompe la cadena. Los operadores la
        pueden verificar con <Code>verify-audit-chain &lt;tenant_id&gt;</Code>.
      </P>

      <Callout tone="warning" title="Usa TLS en producción">
        Un piloto que funciona por HTTP sin cifrar envía los tokens de activación y las claves de
        modelo sin cifrado. Pon un dominio y TLS delante de la plataforma antes de usarla de
        verdad; ver <B>Instalación propia</B>.
      </Callout>
    </>
  );
}
