/**
 * Resolución del idioma de las páginas públicas en el servidor (spec 046):
 * cookie `ta_site_lang` → `Accept-Language` (por peso q, en orden) → inglés.
 */
import { cookies, headers } from "next/headers";
import { isSiteLocale, SITE_LOCALE_COOKIE, type SiteLocale } from "./site-locale";

export async function getSiteLocale(): Promise<SiteLocale> {
  const stored = (await cookies()).get(SITE_LOCALE_COOKIE)?.value;
  if (isSiteLocale(stored)) return stored;
  return fromAcceptLanguage((await headers()).get("accept-language") ?? "");
}

/** Primer idioma soportado de un `Accept-Language`, respetando los pesos q. */
export function fromAcceptLanguage(header: string): SiteLocale {
  const ranked = header
    .split(",")
    .map((part, index) => {
      const [tag = "", ...params] = part.trim().toLowerCase().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const weight = q ? Number.parseFloat(q.slice(2)) : 1;
      return {
        base: tag.split("-")[0],
        weight: Number.isFinite(weight) ? weight : 0,
        index,
      };
    })
    .filter((entry) => entry.base && entry.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.index - b.index);
  for (const entry of ranked) {
    if (isSiteLocale(entry.base)) return entry.base;
  }
  return "en";
}
