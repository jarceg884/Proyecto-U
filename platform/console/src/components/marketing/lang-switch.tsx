"use client";

/**
 * Selector de idioma de las páginas públicas (spec 046 D-046-02): guarda la
 * elección en la cookie `ta_site_lang` (un año) y vuelve a renderizar la página
 * en el servidor con el idioma nuevo.
 */
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import {
  SITE_LOCALE_COOKIE,
  SITE_LOCALES,
  type SiteLocale,
} from "@/lib/site-locale";

const NAMES: Record<SiteLocale, { short: string; name: string }> = {
  en: { short: "EN", name: "English" },
  es: { short: "ES", name: "Español" },
};

/** Recuerda la elección un año. Fuera del componente: es un efecto del clic,
 *  no del render (react-hooks/immutability). */
function rememberLocale(next: SiteLocale) {
  document.cookie = `${SITE_LOCALE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
}

export function LangSwitch({
  locale,
  label,
}: {
  locale: SiteLocale;
  label: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function choose(next: SiteLocale) {
    if (next === locale) return;
    rememberLocale(next);
    startTransition(() => router.refresh());
  }

  return (
    <div
      role="group"
      aria-label={label}
      className={`inline-flex shrink-0 items-center rounded-lg border border-border-subtle bg-surface p-0.5 transition-opacity duration-150 ${pending ? "opacity-60" : ""}`}
    >
      {SITE_LOCALES.map((code) => {
        const active = code === locale;
        return (
          <button
            key={code}
            type="button"
            lang={code}
            aria-label={NAMES[code].name}
            aria-pressed={active}
            title={NAMES[code].name}
            onClick={() => choose(code)}
            className={`rounded-md px-2 py-1 text-xs font-medium transition-colors duration-150 ${
              active
                ? "bg-surface-alt text-foreground"
                : "text-muted hover:text-foreground"
            }`}
          >
            {NAMES[code].short}
          </button>
        );
      })}
    </div>
  );
}
