/**
 * Header de las páginas públicas (spec 046): marca, navegación, idioma y el
 * acceso — Sign in (+ Create organization) sin sesión, Open console con ella.
 */
import Link from "next/link";
import { LinkButton } from "@/components/ui";
import type { SiteLocale } from "@/lib/site-locale";
import { BrandMark } from "./brand-mark";
import { siteCopy } from "./copy";
import { LangSwitch } from "./lang-switch";

export function SiteHeader({
  locale,
  signedIn,
  current,
}: {
  locale: SiteLocale;
  signedIn: boolean;
  current?: "docs";
}) {
  const t = siteCopy(locale).header;
  const nav = [
    { href: "/#how-it-works", label: t.nav.how },
    { href: "/#capabilities", label: t.nav.capabilities },
    { href: "/#security", label: t.nav.security },
  ];
  const docsActive = current === "docs";
  const docsClass = `rounded-md px-3 py-2 text-sm transition-colors duration-150 ${
    docsActive ? "font-medium text-foreground" : "text-muted hover:text-foreground"
  }`;

  return (
    <header className="sticky top-0 z-30 border-b border-border-subtle bg-surface">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-4 px-6 lg:gap-8">
        <BrandMark label={t.home} />
        <nav aria-label={t.mainNav} className="hidden items-center gap-1 md:flex">
          {nav.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="rounded-md px-3 py-2 text-sm text-muted transition-colors duration-150 hover:text-foreground"
            >
              {item.label}
            </Link>
          ))}
          <Link
            href="/docs"
            aria-current={docsActive ? "page" : undefined}
            className={docsClass}
          >
            {t.nav.docs}
          </Link>
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <Link
            href="/docs"
            aria-current={docsActive ? "page" : undefined}
            className={`${docsClass} max-sm:hidden md:hidden`}
          >
            {t.nav.docs}
          </Link>
          <LangSwitch locale={locale} label={t.language} />
          {signedIn ? (
            <LinkButton href="/overview" variant="primary">
              {t.openConsole}
            </LinkButton>
          ) : (
            <>
              <LinkButton
                href="/signup"
                variant="ghost"
                className="max-lg:hidden"
              >
                {t.createOrg}
              </LinkButton>
              <LinkButton href="/login" variant="primary">
                {t.signIn}
              </LinkButton>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
