/**
 * Piezas de contenido de la documentación (spec 046): cabecera, títulos,
 * párrafos, listas, pasos, avisos, código, tablas, preguntas y paginador.
 * Tipografía de lectura (15 px / 28 px) con los tokens de la consola.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Info, TriangleAlert } from "lucide-react";
import type { SiteLocale } from "@/lib/site-locale";
import { CopyCode } from "./copy-code";
import { DOC_GROUPS, DOCS_UI, docNeighbors, docPage } from "./nav";

const COPY_LABELS: Record<SiteLocale, { copy: string; copied: string }> = {
  en: { copy: "Copy", copied: "Copied" },
  es: { copy: "Copiar", copied: "Copiado" },
};

/** Página de docs completa: cabecera, contenido y anterior/siguiente. */
export function DocArticle({
  href,
  locale,
  children,
}: {
  href: string;
  locale: SiteLocale;
  children: ReactNode;
}) {
  const page = docPage(href);
  const group = DOC_GROUPS.find((g) => g.pages.includes(page));
  return (
    <article className="ta-fade-in">
      <header className="max-w-3xl border-b border-border-subtle pb-8">
        {group ? (
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">
            {group.title[locale]}
          </p>
        ) : null}
        <h1 className="mt-3 text-3xl font-semibold tracking-tight text-foreground [text-wrap:balance] sm:text-4xl">
          {page.title[locale]}
        </h1>
        <p className="mt-3 text-lg leading-relaxed text-muted [text-wrap:pretty]">
          {page.description[locale]}
        </p>
      </header>
      <div className="max-w-3xl">{children}</div>
      <DocPager href={href} locale={locale} />
    </article>
  );
}

export function H2({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2
      id={id}
      className="mt-12 scroll-mt-24 text-xl font-semibold tracking-tight text-foreground"
    >
      {children}
    </h2>
  );
}

export function H3({ children }: { children: ReactNode }) {
  return <h3 className="mt-8 text-base font-semibold text-foreground">{children}</h3>;
}

export function P({ children }: { children: ReactNode }) {
  return (
    <p className="mt-4 text-[15px] leading-7 text-muted [text-wrap:pretty]">{children}</p>
  );
}

/** Énfasis de lectura: nombres de la UI o conceptos clave. */
export function B({ children }: { children: ReactNode }) {
  return <strong className="font-semibold text-foreground">{children}</strong>;
}

export function UL({ children }: { children: ReactNode }) {
  return (
    <ul className="mt-4 list-disc space-y-2 pl-5 text-[15px] leading-7 text-muted marker:text-faint">
      {children}
    </ul>
  );
}

export function Code({ children }: { children: ReactNode }) {
  return (
    <code className="rounded-md border border-border-subtle bg-surface-alt px-1.5 py-0.5 font-mono text-[13px] text-foreground">
      {children}
    </code>
  );
}

export function A({ href, children }: { href: string; children: ReactNode }) {
  const className =
    "font-medium text-accent underline decoration-accent/30 underline-offset-4 transition-colors duration-150 hover:decoration-accent";
  if (href.startsWith("/")) {
    return (
      <Link href={href} className={className}>
        {children}
      </Link>
    );
  }
  return (
    <a href={href} target="_blank" rel="noreferrer" className={className}>
      {children}
    </a>
  );
}

/** Pasos numerados (procedimientos). */
export function Steps({
  items,
}: {
  items: { title: ReactNode; body: ReactNode }[];
}) {
  return (
    <ol className="mt-6 space-y-6">
      {items.map((item, index) => (
        <li key={index} className="flex gap-4">
          <span
            aria-hidden="true"
            className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border-subtle bg-surface font-mono text-xs font-medium text-accent"
          >
            {index + 1}
          </span>
          <div className="min-w-0 pt-0.5">
            <p className="text-[15px] font-medium text-foreground">{item.title}</p>
            <div className="mt-1 text-[15px] leading-7 text-muted">{item.body}</div>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function Callout({
  tone = "note",
  title,
  children,
}: {
  tone?: "note" | "warning";
  title?: string;
  children: ReactNode;
}) {
  const warning = tone === "warning";
  const Icon = warning ? TriangleAlert : Info;
  return (
    <div
      role="note"
      className={`mt-6 flex gap-3 rounded-lg border px-4 py-3.5 text-sm leading-relaxed ${
        warning
          ? "border-warning/30 bg-warning-soft"
          : "border-accent-border bg-accent-soft"
      }`}
    >
      <Icon
        size={16}
        strokeWidth={1.75}
        aria-hidden="true"
        className={`mt-0.5 shrink-0 ${warning ? "text-warning" : "text-accent"}`}
      />
      <div className="min-w-0 text-foreground/80">
        {title ? <p className="font-medium text-foreground">{title}</p> : null}
        <div className={title ? "mt-1" : ""}>{children}</div>
      </div>
    </div>
  );
}

export function CodeBlock({
  code,
  locale,
  label,
}: {
  code: string;
  locale: SiteLocale;
  label?: string;
}) {
  const t = COPY_LABELS[locale];
  return (
    <div className="mt-5 overflow-hidden rounded-lg border border-border-subtle bg-surface-alt/60">
      <div className="flex items-center justify-between gap-3 border-b border-border-subtle px-3 py-1.5">
        <span className="font-mono text-xs text-faint">{label ?? "bash"}</span>
        <CopyCode value={code} label={t.copy} copiedLabel={t.copied} />
      </div>
      <pre className="overflow-x-auto px-4 py-3.5 font-mono text-[13px] leading-6 text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function DocTable({
  head,
  rows,
}: {
  head: ReactNode[];
  rows: ReactNode[][];
}) {
  return (
    <div className="mt-6 overflow-x-auto rounded-lg border border-border-subtle">
      <table
        className={`w-full border-collapse text-left text-sm ${head.length > 2 ? "min-w-[560px]" : ""}`}
      >
        <thead className="bg-surface-alt/60">
          <tr>
            {head.map((cell, index) => (
              <th
                key={index}
                scope="col"
                className="border-b border-border-subtle px-4 py-2.5 text-xs font-semibold uppercase tracking-[0.08em] text-muted"
              >
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border-subtle">
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="align-top">
              {row.map((cell, cellIndex) => (
                <td
                  key={cellIndex}
                  className={`px-4 py-3 leading-6 ${cellIndex === 0 ? "font-medium text-foreground" : "text-muted"}`}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Pregunta frecuente plegable (nativa, accesible con teclado). */
export function Faq({ question, children }: { question: string; children: ReactNode }) {
  return (
    <details className="group border-b border-border-subtle py-1">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 text-[15px] font-medium text-foreground [&::-webkit-details-marker]:hidden">
        {question}
        <span
          aria-hidden="true"
          className="text-lg leading-none text-faint transition-transform duration-150 group-open:rotate-45"
        >
          +
        </span>
      </summary>
      <div className="pb-5 text-[15px] leading-7 text-muted [&>p:first-child]:mt-0">
        {children}
      </div>
    </details>
  );
}

/** Tarjetas de enlace a otras páginas de los docs. */
export function DocLinks({ hrefs, locale }: { hrefs: string[]; locale: SiteLocale }) {
  return (
    <div className="mt-6 grid gap-3 sm:grid-cols-2">
      {hrefs.map((href) => {
        const page = docPage(href);
        return (
          <Link
            key={href}
            href={href}
            className="group rounded-lg border border-border-subtle bg-surface p-4 transition-colors duration-150 hover:border-accent-border"
          >
            <span className="flex items-center justify-between gap-3 text-sm font-semibold text-foreground">
              {page.title[locale]}
              <ArrowRight
                size={14}
                strokeWidth={1.75}
                aria-hidden="true"
                className="text-faint transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-accent"
              />
            </span>
            <span className="mt-1 block text-sm leading-relaxed text-muted">
              {page.description[locale]}
            </span>
          </Link>
        );
      })}
    </div>
  );
}

function DocPager({ href, locale }: { href: string; locale: SiteLocale }) {
  const { prev, next } = docNeighbors(href);
  const ui = DOCS_UI[locale];
  if (!prev && !next) return null;
  const card =
    "group flex flex-col rounded-lg border border-border-subtle bg-surface px-4 py-3.5 transition-colors duration-150 hover:border-accent-border";
  return (
    <nav
      aria-label={`${ui.previous} / ${ui.next}`}
      className="mt-16 grid max-w-3xl gap-3 border-t border-border-subtle pt-8 sm:grid-cols-2"
    >
      {prev ? (
        <Link href={prev.href} className={card}>
          <span className="inline-flex items-center gap-1.5 text-xs text-muted">
            <ArrowLeft size={13} strokeWidth={1.75} aria-hidden="true" />
            {ui.previous}
          </span>
          <span className="mt-1 text-sm font-medium text-foreground group-hover:text-accent">
            {prev.title[locale]}
          </span>
        </Link>
      ) : (
        <span aria-hidden="true" className="hidden sm:block" />
      )}
      {next ? (
        <Link href={next.href} className={`${card} sm:items-end sm:text-right`}>
          <span className="inline-flex items-center gap-1.5 text-xs text-muted">
            {ui.next}
            <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" />
          </span>
          <span className="mt-1 text-sm font-medium text-foreground group-hover:text-accent">
            {next.title[locale]}
          </span>
        </Link>
      ) : null}
    </nav>
  );
}
