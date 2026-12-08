/**
 * Idioma de las páginas públicas (spec 046 D-046-02): la landing y los docs se
 * sirven en inglés y español. Módulo compartido, sin APIs de servidor: lo usan
 * el selector (cliente) y la resolución del servidor (`site-locale.server.ts`).
 */
export type SiteLocale = "en" | "es";

export const SITE_LOCALES: readonly SiteLocale[] = ["en", "es"];

/** Cookie con la elección del selector (un año). */
export const SITE_LOCALE_COOKIE = "ta_site_lang";

export function isSiteLocale(value: unknown): value is SiteLocale {
  return value === "en" || value === "es";
}
