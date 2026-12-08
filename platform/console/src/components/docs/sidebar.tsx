"use client";

/**
 * Barra lateral de la documentación (spec 046): resalta la página actual. En
 * móvil es un menú plegable que se cierra al navegar (se remonta por ruta).
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown } from "lucide-react";
import type { SiteLocale } from "@/lib/site-locale";
import { DOC_GROUPS, DOC_PAGES, DOCS_UI } from "./nav";

export function DocsSidebar({ locale }: { locale: SiteLocale }) {
  const pathname = usePathname();
  const ui = DOCS_UI[locale];
  const current = DOC_PAGES.find((page) => page.href === pathname);

  const list = (
    <nav aria-label={ui.docs}>
      {DOC_GROUPS.map((group) => (
        <div key={group.title.en} className="mb-7 last:mb-0">
          <p className="mb-2 px-3 text-xs font-semibold uppercase tracking-[0.14em] text-faint">
            {group.title[locale]}
          </p>
          <ul className="space-y-0.5">
            {group.pages.map((page) => {
              const active = page.href === pathname;
              return (
                <li key={page.href}>
                  <Link
                    href={page.href}
                    aria-current={active ? "page" : undefined}
                    className={`block rounded-md px-3 py-1.5 text-sm transition-colors duration-150 ${
                      active
                        ? "bg-accent-soft font-medium text-accent"
                        : "text-muted hover:bg-surface-alt hover:text-foreground"
                    }`}
                  >
                    {page.title[locale]}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );

  return (
    <>
      <details
        key={pathname}
        className="group mt-6 rounded-lg border border-border-subtle bg-surface lg:hidden"
      >
        <summary
          aria-label={ui.menu}
          className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-medium text-foreground [&::-webkit-details-marker]:hidden"
        >
          <span>{current ? current.title[locale] : ui.docs}</span>
          <ChevronDown
            size={16}
            strokeWidth={1.75}
            aria-hidden="true"
            className="text-muted transition-transform duration-150 group-open:rotate-180"
          />
        </summary>
        <div className="border-t border-border-subtle px-1 py-4">{list}</div>
      </details>
      <aside className="hidden lg:block">
        <div className="sticky top-16 max-h-[calc(100vh-4rem)] overflow-y-auto py-14 pr-2">
          {list}
        </div>
      </aside>
    </>
  );
}
