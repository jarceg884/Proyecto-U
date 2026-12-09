/**
 * Índice de la documentación pública (spec 046 D-046-06): grupos, páginas y
 * títulos en inglés y español. Lo comparten la barra lateral (cliente), el
 * paginador, el pie y los metadatos de cada página.
 */
import type { SiteLocale } from "@/lib/site-locale";

type Localized = Record<SiteLocale, string>;

export type DocPage = {
  href: string;
  title: Localized;
  description: Localized;
};

export type DocGroup = { title: Localized; pages: DocPage[] };

export const DOC_GROUPS: DocGroup[] = [
  {
    title: { en: "Overview", es: "Visión general" },
    pages: [
      {
        href: "/docs",
        title: { en: "Introduction", es: "Introducción" },
        description: {
          en: "What Trust Agent is and how control flows.",
          es: "Qué es Trust Agent y cómo fluye el control.",
        },
      },
    ],
  },
  {
    title: { en: "Guides", es: "Guías" },
    pages: [
      {
        href: "/docs/getting-started",
        title: { en: "Getting started", es: "Primeros pasos" },
        description: {
          en: "Set up your organization, from the first sign-in to the first device.",
          es: "Configura tu organización, del primer inicio de sesión al primer equipo.",
        },
      },
      {
        href: "/docs/desktop",
        title: { en: "Desktop app", es: "App de escritorio" },
        description: {
          en: "Install and activate the Windows app.",
          es: "Instala y activa la app de Windows.",
        },
      },
      {
        href: "/docs/policies",
        title: { en: "Policies", es: "Políticas" },
        description: {
          en: "What a policy controls and how changes reach devices.",
          es: "Qué controla una política y cómo llegan los cambios a los equipos.",
        },
      },
      {
        href: "/docs/models-and-budgets",
        title: { en: "Models and budgets", es: "Modelos y presupuestos" },
        description: {
          en: "Approved models, model keys, AI Credits and budgets.",
          es: "Modelos aprobados, claves de modelo, AI Credits y presupuestos.",
        },
      },
    ],
  },
  {
    title: { en: "Platform", es: "Plataforma" },
    pages: [
      {
        href: "/docs/security",
        title: { en: "Security", es: "Seguridad" },
        description: {
          en: "How the console, the gateway and devices protect your organization.",
          es: "Cómo protegen a tu organización la consola, el gateway y los equipos.",
        },
      },
      {
        href: "/docs/self-hosting",
        title: { en: "Self-hosting", es: "Instalación propia" },
        description: {
          en: "Run the platform on your own Linux host.",
          es: "Ejecuta la plataforma en tu propio servidor Linux.",
        },
      },
    ],
  },
  {
    title: { en: "Help", es: "Ayuda" },
    pages: [
      {
        href: "/docs/faq",
        title: { en: "FAQ", es: "Preguntas frecuentes" },
        description: {
          en: "Answers to common questions.",
          es: "Respuestas a las preguntas más comunes.",
        },
      },
    ],
  },
];

export const DOC_PAGES: DocPage[] = DOC_GROUPS.flatMap((group) => group.pages);

export const DOCS_UI: Record<
  SiteLocale,
  { docs: string; menu: string; previous: string; next: string; suffix: string }
> = {
  en: {
    docs: "Documentation",
    menu: "Documentation menu",
    previous: "Previous",
    next: "Next",
    suffix: "Trust Agent Docs",
  },
  es: {
    docs: "Documentación",
    menu: "Menú de la documentación",
    previous: "Anterior",
    next: "Siguiente",
    suffix: "Documentación de Trust Agent",
  },
};

export function docPage(href: string): DocPage {
  const page = DOC_PAGES.find((p) => p.href === href);
  if (!page) throw new Error(`Unknown docs page: ${href}`);
  return page;
}

export function docNeighbors(href: string): {
  prev: DocPage | null;
  next: DocPage | null;
} {
  const index = DOC_PAGES.findIndex((p) => p.href === href);
  return {
    prev: index > 0 ? DOC_PAGES[index - 1] : null,
    next: index >= 0 && index < DOC_PAGES.length - 1 ? DOC_PAGES[index + 1] : null,
  };
}

/** `<title>` de una página de docs en el idioma pedido. */
export function docTitle(href: string, locale: SiteLocale): string {
  return `${docPage(href).title[locale]} — ${DOCS_UI[locale].suffix}`;
}
