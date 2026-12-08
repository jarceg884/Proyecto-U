/**
 * Pie de las páginas públicas (spec 046): enlaces, licencia (MIT, tal cual,
 * sin garantía — D-046-07) y el crédito a Hermes Agent.
 */
import Link from "next/link";
import { DOC_PAGES } from "@/components/docs/nav";
import type { SiteLocale } from "@/lib/site-locale";
import { BrandMark } from "./brand-mark";
import { siteCopy } from "./copy";

const FOOTER_DOCS = ["/docs", "/docs/getting-started", "/docs/desktop", "/docs/self-hosting"];

export function SiteFooter({ locale }: { locale: SiteLocale }) {
  const copy = siteCopy(locale);
  const t = copy.footer;
  const columns: { title: string; links: { href: string; label: string }[] }[] = [
    {
      title: t.product,
      links: [
        { href: "/#how-it-works", label: copy.header.nav.how },
        { href: "/#capabilities", label: copy.header.nav.capabilities },
        { href: "/#security", label: copy.header.nav.security },
      ],
    },
    {
      title: t.documentation,
      links: DOC_PAGES.filter((page) => FOOTER_DOCS.includes(page.href)).map(
        (page) => ({ href: page.href, label: page.title[locale] }),
      ),
    },
    {
      title: t.access,
      links: [
        { href: "/login", label: copy.header.signIn },
        { href: "/signup", label: copy.header.createOrg },
      ],
    },
  ];
  const external =
    "font-medium text-foreground underline decoration-border-subtle underline-offset-4 transition-colors duration-150 hover:decoration-foreground";

  return (
    <footer className="border-t border-border-subtle bg-surface">
      <div className="mx-auto grid max-w-6xl gap-10 px-6 py-12 sm:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr_1fr]">
        <div className="sm:col-span-2 lg:col-span-1">
          <BrandMark label={copy.header.home} />
          <p className="mt-4 max-w-xs text-sm leading-relaxed text-muted">
            {t.tagline}
          </p>
        </div>
        {columns.map((column) => (
          <div key={column.title}>
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-faint">
              {column.title}
            </p>
            <ul className="mt-4 space-y-2.5">
              {column.links.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    className="text-sm text-muted transition-colors duration-150 hover:text-foreground"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-border-subtle">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-6 py-6 text-xs leading-relaxed text-muted md:flex-row md:items-center md:justify-between">
          <p>
            {t.legalPrefix}{" "}
            <a
              href="https://opensource.org/license/mit"
              target="_blank"
              rel="noreferrer"
              className={external}
            >
              {t.legalLicense}
            </a>{" "}
            {t.legalSuffix}
          </p>
          <p>
            {t.builtPrefix}{" "}
            <a
              href="https://github.com/NousResearch/hermes-agent"
              target="_blank"
              rel="noreferrer"
              className={external}
            >
              Hermes Agent
            </a>{" "}
            {t.builtSuffix}
          </p>
        </div>
      </div>
    </footer>
  );
}
