/**
 * Textos de la landing, el header y el pie (spec 046), en inglés y español.
 * Cada afirmación describe lo que el producto hace hoy; si una capacidad
 * cambia, se cambia aquí también. Los nombres de la UI de la consola (Users &
 * Roles, Devices…) van como aparecen en ella.
 */
import type { SiteLocale } from "@/lib/site-locale";

type Term = { term: string; body: string };

export type SiteCopy = {
  header: {
    home: string;
    mainNav: string;
    nav: { how: string; capabilities: string; security: string; docs: string };
    signIn: string;
    createOrg: string;
    openConsole: string;
    language: string;
  };
  footer: {
    tagline: string;
    product: string;
    documentation: string;
    access: string;
    legalPrefix: string;
    legalLicense: string;
    legalSuffix: string;
    builtPrefix: string;
    builtSuffix: string;
  };
  landing: {
    metaTitle: string;
    metaDescription: string;
    hero: {
      eyebrow: string;
      title: string;
      lead: string;
      docs: string;
      newOrgPrefix: string;
      newOrgLink: string;
      newOrgSuffix: string;
    };
    policy: {
      title: string;
      subtitle: string;
      badge: string;
      models: string;
      defaultAgent: string;
      defaultAgentValue: string;
      webAccess: string;
      terminal: string;
      browser: string;
      budget: string;
      budgetValue: string;
      allowed: string;
      blocked: string;
      caption: string;
    };
    how: {
      eyebrow: string;
      title: string;
      lead: string;
      layers: { title: string; where: string; body: string }[];
    };
    capabilities: {
      eyebrow: string;
      title: string;
      lead: string;
      link: string;
      items: Term[];
    };
    security: {
      eyebrow: string;
      title: string;
      lead: string;
      link: string;
      items: Term[];
    };
    start: {
      title: string;
      lead: string;
      admins: { title: string; body: string };
      newOrgs: { title: string; body: string };
      employees: { title: string; body: string; action: string };
    };
  };
};

const EN: SiteCopy = {
  header: {
    home: "Trust Agent home",
    mainNav: "Main",
    nav: {
      how: "How it works",
      capabilities: "Capabilities",
      security: "Security",
      docs: "Docs",
    },
    signIn: "Sign in",
    createOrg: "Create organization",
    openConsole: "Open console",
    language: "Language",
  },
  footer: {
    tagline:
      "AI governance for Hermes Agent: models, budgets, policies and devices from one console.",
    product: "Product",
    documentation: "Documentation",
    access: "Access",
    legalPrefix: "© 2026 Jose David Arce González. Released under the",
    legalLicense: "MIT License",
    legalSuffix: "and provided as is, without warranty.",
    builtPrefix: "Built on",
    builtSuffix: "by Nous Research.",
  },
  landing: {
    metaTitle: "Trust Agent — AI governance for Hermes Agent",
    metaDescription:
      "Decide which models your people use, what their AI agents can do and how much they can spend — and enforce it on every device.",
    hero: {
      eyebrow: "AI governance for Hermes Agent",
      title: "Every AI agent in your organization, under one policy.",
      lead: "Trust Agent is the control plane for your organization's AI. Your admins decide which models people use, what their agents can do and how much they can spend — and the Windows desktop app enforces it on every device.",
      docs: "Read the docs",
      newOrgPrefix: "New organization?",
      newOrgLink: "Create one",
      newOrgSuffix: "— it starts disabled until your provider activates it.",
    },
    policy: {
      title: "Sales department",
      subtitle: "Policy delivered to every Sales device",
      badge: "Signed · RS256",
      models: "Models",
      defaultAgent: "Default agent",
      defaultAgentValue: "Analyst",
      webAccess: "Web access",
      terminal: "Terminal",
      browser: "Browser",
      budget: "Budget",
      budgetValue: "10,000 AI Credits / month",
      allowed: "Allowed",
      blocked: "Blocked",
      caption:
        "Example. The desktop verifies the signature before applying the policy, and changes reach devices without reinstalling.",
    },
    how: {
      eyebrow: "How it works",
      title: "Three layers, one chain of control",
      lead: "Each layer does one job. The provider manages organizations, not your people or policies — and a device only does what your organization's signed policy allows.",
      layers: [
        {
          title: "Provider",
          where: "Provider Console",
          body: "Runs the platform and the model gateway, and creates organizations. It doesn't manage your people or your policies.",
        },
        {
          title: "Your organization",
          where: "Admin Console",
          body: "Your admins set up departments and people, approve models, set budgets, write policies and issue a one-time activation token per person.",
        },
        {
          title: "Every device",
          where: "Desktop app",
          body: "Employees install the Windows app and activate it with the portal URL, the organization code and their token. From then on it follows your signed policy.",
        },
      ],
    },
    capabilities: {
      eyebrow: "Admin Console",
      title: "Everything your admins need to govern AI",
      lead: "One console per organization. Nothing reaches a device unless a policy allows it.",
      link: "Read the admin guide",
      items: [
        {
          term: "Approved models",
          body: "Choose the models each department and person can use. Everyone gets a virtual key limited to them.",
        },
        {
          term: "Budgets",
          body: "Daily, weekly or monthly limits in AI Credits for the organization, departments and people. When one runs out, access is cut automatically.",
        },
        {
          term: "Policies",
          body: "Turn capabilities on or off: terminal, browser, web access, voice, scheduled tasks and more. Agents only get the tools you allow.",
        },
        {
          term: "Agent profiles",
          body: "Import Hermes agent profiles into a marketplace, assign them by policy and choose the one people start with.",
        },
        {
          term: "Devices",
          body: "Issue one-time activation tokens, see which devices are connected and revoke one when needed.",
        },
        {
          term: "Vault",
          body: "Keep API keys and database credentials encrypted, and decide who can use each connection.",
        },
        {
          term: "Audit log",
          body: "Administrative actions are recorded in an audit log whose entries are chained with hashes.",
        },
        {
          term: "Branding",
          body: "Your organization's name, logo and colors in the console and on every desktop.",
        },
      ],
    },
    security: {
      eyebrow: "Security",
      title: "Policy that is enforced, not just displayed",
      lead: "Hiding a setting isn't governance. Trust Agent applies your rules on the server and on the device.",
      link: "Read the security overview",
      items: [
        {
          term: "Signed on the server, verified on the device",
          body: "Policies travel as a signed bundle (RS256). The desktop checks the signature before applying anything, and without a valid policy it blocks the agent's tools.",
        },
        {
          term: "Keys stay in the gateway",
          body: "Your provider's model keys live only on the server. Each person gets a virtual key limited to their approved models and budget.",
        },
        {
          term: "Deny by default",
          body: "Agents only use the tools a policy allows, and turning a capability off blocks it everywhere — even if another rule allowed it.",
        },
        {
          term: "Revocation that cuts access",
          body: "Revoking a device or removing a person blocks their model keys at the gateway, not just in the interface.",
        },
        {
          term: "MFA for administrators",
          body: "Admins confirm their sign-in with an authenticator app (TOTP), and organizations can require it for all administrative access.",
        },
        {
          term: "Isolated and audited",
          body: "Each organization's data is isolated with database row-level security, and administrative actions are recorded in a hash-chained audit log.",
        },
      ],
    },
    start: {
      title: "Get started",
      lead: "Choose your path.",
      admins: {
        title: "Administrators",
        body: "Sign in with your organization code, email and password.",
      },
      newOrgs: {
        title: "New organizations",
        body: "Create your organization. It starts disabled and without budget until your provider activates it.",
      },
      employees: {
        title: "Employees",
        body: "Your administrator sends you the download link and a one-time activation token. Windows only for now; macOS and Linux are coming soon.",
        action: "Desktop app guide",
      },
    },
  },
};

const ES: SiteCopy = {
  header: {
    home: "Inicio de Trust Agent",
    mainNav: "Principal",
    nav: {
      how: "Cómo funciona",
      capabilities: "Capacidades",
      security: "Seguridad",
      docs: "Docs",
    },
    signIn: "Iniciar sesión",
    createOrg: "Crear organización",
    openConsole: "Abrir consola",
    language: "Idioma",
  },
  footer: {
    tagline:
      "Gobernanza de IA para Hermes Agent: modelos, presupuestos, políticas y equipos desde una sola consola.",
    product: "Producto",
    documentation: "Documentación",
    access: "Acceso",
    legalPrefix: "© 2026 Jose David Arce González. Publicado bajo la",
    legalLicense: "licencia MIT",
    legalSuffix: "y entregado tal cual, sin garantía.",
    builtPrefix: "Construido sobre",
    builtSuffix: "de Nous Research.",
  },
  landing: {
    metaTitle: "Trust Agent — Gobernanza de IA para Hermes Agent",
    metaDescription:
      "Decide qué modelos usa tu gente, qué pueden hacer sus agentes de IA y cuánto pueden gastar, y hazlo cumplir en cada equipo.",
    hero: {
      eyebrow: "Gobernanza de IA para Hermes Agent",
      title: "Todos los agentes de IA de tu organización, bajo una sola política.",
      lead: "Trust Agent es el plano de control de la IA de tu organización. Tus administradores deciden qué modelos usa cada persona, qué pueden hacer sus agentes y cuánto pueden gastar, y la app de escritorio para Windows lo hace cumplir en cada equipo.",
      docs: "Leer la documentación",
      newOrgPrefix: "¿Organización nueva?",
      newOrgLink: "Créala",
      newOrgSuffix: "— queda desactivada hasta que tu proveedor la active.",
    },
    policy: {
      title: "Departamento de Ventas",
      subtitle: "Política que recibe cada equipo de Ventas",
      badge: "Firmada · RS256",
      models: "Modelos",
      defaultAgent: "Agente predeterminado",
      defaultAgentValue: "Analista",
      webAccess: "Acceso web",
      terminal: "Terminal",
      browser: "Navegador",
      budget: "Presupuesto",
      budgetValue: "10,000 AI Credits / mes",
      allowed: "Permitido",
      blocked: "Bloqueado",
      caption:
        "Ejemplo. La app de escritorio verifica la firma antes de aplicar la política, y los cambios llegan a los equipos sin reinstalar.",
    },
    how: {
      eyebrow: "Cómo funciona",
      title: "Tres capas, una sola cadena de control",
      lead: "Cada capa hace una sola cosa. El proveedor gestiona organizaciones, no a tu gente ni tus políticas, y un equipo solo hace lo que permite la política firmada de tu organización.",
      layers: [
        {
          title: "Proveedor",
          where: "Provider Console",
          body: "Opera la plataforma y el gateway de modelos, y crea las organizaciones. No gestiona a tu gente ni tus políticas.",
        },
        {
          title: "Tu organización",
          where: "Admin Console",
          body: "Tus administradores crean departamentos y personas, aprueban modelos, fijan presupuestos, escriben políticas y emiten un token de activación de un solo uso por persona.",
        },
        {
          title: "Cada equipo",
          where: "App de escritorio",
          body: "Cada empleado instala la app de Windows y la activa con la URL del portal, el código de organización y su token. Desde ahí sigue la política firmada de tu organización.",
        },
      ],
    },
    capabilities: {
      eyebrow: "Admin Console",
      title: "Todo lo que tus administradores necesitan para gobernar la IA",
      lead: "Una consola por organización. Nada llega a un equipo si una política no lo permite.",
      link: "Leer la guía para administradores",
      items: [
        {
          term: "Modelos aprobados",
          body: "Elige qué modelos puede usar cada departamento y cada persona. Cada uno recibe una clave virtual limitada a ellos.",
        },
        {
          term: "Presupuestos",
          body: "Límites diarios, semanales o mensuales en AI Credits para la organización, los departamentos y las personas. Cuando uno se agota, el acceso se corta automáticamente.",
        },
        {
          term: "Políticas",
          body: "Activa o desactiva capacidades: terminal, navegador, acceso web, voz, tareas programadas y más. Los agentes solo reciben las herramientas que permites.",
        },
        {
          term: "Perfiles de agente",
          body: "Importa perfiles de agente de Hermes a un marketplace, asígnalos por política y elige con cuál empieza cada persona.",
        },
        {
          term: "Dispositivos",
          body: "Emite tokens de activación de un solo uso, mira qué equipos están conectados y revoca uno cuando haga falta.",
        },
        {
          term: "Bóveda",
          body: "Guarda cifradas las claves de API y las credenciales de bases de datos, y decide quién puede usar cada conexión.",
        },
        {
          term: "Auditoría",
          body: "Las acciones administrativas quedan en un registro de auditoría cuyas entradas están encadenadas con hashes.",
        },
        {
          term: "Marca",
          body: "El nombre, el logo y los colores de tu organización en la consola y en cada escritorio.",
        },
      ],
    },
    security: {
      eyebrow: "Seguridad",
      title: "Políticas que se cumplen, no que solo se muestran",
      lead: "Ocultar un ajuste no es gobernar. Trust Agent aplica tus reglas en el servidor y en el equipo.",
      link: "Leer el resumen de seguridad",
      items: [
        {
          term: "Firmada en el servidor, verificada en el equipo",
          body: "Las políticas viajan en un paquete firmado (RS256). La app verifica la firma antes de aplicar nada y, sin una política válida, bloquea las herramientas del agente.",
        },
        {
          term: "Las claves no salen del gateway",
          body: "Las claves de modelos del proveedor viven solo en el servidor. Cada persona recibe una clave virtual limitada a sus modelos aprobados y a su presupuesto.",
        },
        {
          term: "Denegado por defecto",
          body: "Los agentes solo usan las herramientas que una política permite, y apagar una capacidad la bloquea en todas partes, aunque otra regla la permitiera.",
        },
        {
          term: "Revocar corta el acceso",
          body: "Revocar un equipo o eliminar a una persona bloquea sus claves de modelo en el gateway, no solo en la interfaz.",
        },
        {
          term: "MFA para administradores",
          body: "Los administradores confirman su inicio de sesión con una app autenticadora (TOTP), y la organización puede exigirlo para todo acceso administrativo.",
        },
        {
          term: "Aislado y auditado",
          body: "Los datos de cada organización se aíslan con seguridad a nivel de fila en la base de datos, y las acciones administrativas quedan en un registro de auditoría encadenado.",
        },
      ],
    },
    start: {
      title: "Empieza",
      lead: "Elige tu camino.",
      admins: {
        title: "Administradores",
        body: "Inicia sesión con el código de tu organización, tu correo y tu contraseña.",
      },
      newOrgs: {
        title: "Organizaciones nuevas",
        body: "Crea tu organización. Queda desactivada y sin presupuesto hasta que tu proveedor la active.",
      },
      employees: {
        title: "Empleados",
        body: "Tu administrador te envía el enlace de descarga y un token de activación de un solo uso. Por ahora solo Windows; macOS y Linux llegarán pronto.",
        action: "Guía de la app de escritorio",
      },
    },
  },
};

const COPY: Record<SiteLocale, SiteCopy> = { en: EN, es: ES };

export function siteCopy(locale: SiteLocale): SiteCopy {
  return COPY[locale];
}
