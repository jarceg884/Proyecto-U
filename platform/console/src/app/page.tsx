/**
 * Landing pública (spec 046): la página por defecto de la consola. Superficie
 * Decide/Learn, un mensaje por sección: qué es, cómo fluye el control, qué
 * gobierna el admin, por qué se cumple y cómo empezar. Con la cookie de sesión
 * los CTA llevan a la consola; el shell autenticado sigue validando la sesión.
 */
import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { Badge, Card, LinkButton } from "@/components/ui";
import { siteCopy, type SiteCopy } from "@/components/marketing/copy";
import { SiteFooter } from "@/components/marketing/site-footer";
import { SiteHeader } from "@/components/marketing/site-header";
import { PUBLIC_ICONS } from "@/lib/public-metadata";
import { getSessionToken } from "@/lib/session";
import { getSiteLocale } from "@/lib/site-locale.server";

export async function generateMetadata(): Promise<Metadata> {
  const t = siteCopy(await getSiteLocale()).landing;
  return { title: t.metaTitle, description: t.metaDescription, icons: PUBLIC_ICONS };
}

const ICON = { size: 16, strokeWidth: 1.75, "aria-hidden": true } as const;
const EYEBROW = "text-xs font-semibold uppercase tracking-[0.2em] text-accent";
const TEXT_LINK =
  "mt-7 inline-flex items-center gap-1.5 text-sm font-medium text-accent transition-colors duration-150 hover:text-accent-hover";
const INLINE_LINK =
  "font-medium text-foreground underline decoration-border-subtle underline-offset-4 transition-colors duration-150 hover:decoration-foreground";

export default async function Home() {
  const locale = await getSiteLocale();
  const signedIn = Boolean(await getSessionToken());
  const copy = siteCopy(locale);
  const t = copy.landing;
  const access = signedIn
    ? { href: "/overview", label: copy.header.openConsole }
    : { href: "/login", label: copy.header.signIn };

  return (
    <div lang={locale} className="flex min-h-screen flex-col">
      <SiteHeader locale={locale} signedIn={signedIn} />
      <main className="flex-1">
        <section className="border-b border-border-subtle">
          <div className="mx-auto grid max-w-6xl items-center gap-14 px-6 py-16 lg:grid-cols-[1.1fr_0.9fr] lg:py-24">
            <div className="ta-rise">
              <p className={EYEBROW}>{t.hero.eyebrow}</p>
              <h1 className="mt-5 max-w-xl text-4xl font-semibold leading-[1.08] tracking-tight text-foreground [text-wrap:balance] sm:text-5xl">
                {t.hero.title}
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted [text-wrap:pretty]">
                {t.hero.lead}
              </p>
              <div className="mt-9 flex flex-wrap items-center gap-3">
                <LinkButton href={access.href} variant="primary" size="lg">
                  {access.label}
                  <ArrowRight {...ICON} />
                </LinkButton>
                <LinkButton href="/docs" size="lg">
                  {t.hero.docs}
                </LinkButton>
              </div>
              {signedIn ? null : (
                <p className="mt-6 text-sm leading-relaxed text-muted">
                  {t.hero.newOrgPrefix}{" "}
                  <Link href="/signup" className={INLINE_LINK}>
                    {t.hero.newOrgLink}
                  </Link>{" "}
                  {t.hero.newOrgSuffix}
                </p>
              )}
            </div>
            <div className="ta-rise [animation-delay:120ms]">
              <PolicyExample t={t.policy} />
            </div>
          </div>
        </section>

        <section
          id="how-it-works"
          className="scroll-mt-16 border-b border-border-subtle bg-surface"
        >
          <div className="mx-auto max-w-6xl px-6 py-20 lg:py-24">
            <SectionIntro
              eyebrow={t.how.eyebrow}
              title={t.how.title}
              lead={t.how.lead}
            />
            <ol className="mt-14 grid gap-10 md:grid-cols-3 md:gap-8">
              {t.how.layers.map((layer, index) => (
                <li key={layer.title} className="border-t border-border-subtle pt-6">
                  <p className="font-mono text-xs font-medium text-accent">
                    {String(index + 1).padStart(2, "0")}
                  </p>
                  <h3 className="mt-3 text-lg font-semibold text-foreground">
                    {layer.title}
                  </h3>
                  <p className="mt-1 text-xs font-medium uppercase tracking-[0.12em] text-faint">
                    {layer.where}
                  </p>
                  <p className="mt-4 text-sm leading-relaxed text-muted">
                    {layer.body}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section
          id="capabilities"
          className="scroll-mt-16 border-b border-border-subtle"
        >
          <div className="mx-auto grid max-w-6xl gap-12 px-6 py-20 lg:grid-cols-[0.85fr_1.15fr] lg:gap-16 lg:py-24">
            <div className="lg:sticky lg:top-28 lg:self-start">
              <SectionIntro
                eyebrow={t.capabilities.eyebrow}
                title={t.capabilities.title}
                lead={t.capabilities.lead}
              />
              <Link href="/docs/getting-started" className={TEXT_LINK}>
                {t.capabilities.link}
                <ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" />
              </Link>
            </div>
            <dl className="grid gap-x-10 sm:grid-cols-2">
              {t.capabilities.items.map((item) => (
                <div key={item.term} className="border-t border-border-subtle py-6">
                  <dt className="text-sm font-semibold text-foreground">{item.term}</dt>
                  <dd className="mt-2 text-sm leading-relaxed text-muted">{item.body}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section
          id="security"
          className="relative scroll-mt-16 overflow-hidden bg-foreground"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(760px_circle_at_top_right,rgba(79,70,229,0.24),transparent_62%)]"
          />
          <div className="relative mx-auto max-w-6xl px-6 py-20 lg:py-24">
            <SectionIntro
              tone="dark"
              eyebrow={t.security.eyebrow}
              title={t.security.title}
              lead={t.security.lead}
            />
            <dl className="mt-14 grid gap-x-10 sm:grid-cols-2 lg:grid-cols-3">
              {t.security.items.map((item) => (
                <div key={item.term} className="border-t border-white/15 py-6">
                  <dt className="text-sm font-semibold text-white">{item.term}</dt>
                  <dd className="mt-2 text-sm leading-relaxed text-white/70">
                    {item.body}
                  </dd>
                </div>
              ))}
            </dl>
            <Link
              href="/docs/security"
              className="mt-10 inline-flex items-center gap-1.5 text-sm font-medium text-white transition-colors duration-150 hover:text-white/75"
            >
              {t.security.link}
              <ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" />
            </Link>
          </div>
        </section>

        <section id="get-started" className="scroll-mt-16">
          <div className="mx-auto max-w-6xl px-6 py-20 lg:py-24">
            <h2 className="text-3xl font-semibold tracking-tight text-foreground">
              {t.start.title}
            </h2>
            <p className="mt-2 text-base text-muted">{t.start.lead}</p>
            <div className="mt-10 grid gap-5 md:grid-cols-3">
              <PathCard
                title={t.start.admins.title}
                body={t.start.admins.body}
                action={
                  <LinkButton href={access.href} variant="primary">
                    {access.label}
                  </LinkButton>
                }
              />
              <PathCard
                title={t.start.newOrgs.title}
                body={t.start.newOrgs.body}
                action={<LinkButton href="/signup">{copy.header.createOrg}</LinkButton>}
              />
              <PathCard
                title={t.start.employees.title}
                body={t.start.employees.body}
                action={
                  <LinkButton href="/docs/desktop" variant="ghost" className="-ml-3.5">
                    {t.start.employees.action}
                    <ArrowRight {...ICON} />
                  </LinkButton>
                }
              />
            </div>
          </div>
        </section>
      </main>
      <SiteFooter locale={locale} />
    </div>
  );
}

function SectionIntro({
  eyebrow,
  title,
  lead,
  tone = "light",
}: {
  eyebrow: string;
  title: string;
  lead: string;
  tone?: "light" | "dark";
}) {
  const dark = tone === "dark";
  return (
    <div className="max-w-2xl">
      <p
        className={
          dark
            ? "text-xs font-semibold uppercase tracking-[0.2em] text-white/70"
            : EYEBROW
        }
      >
        {eyebrow}
      </p>
      <h2
        className={`mt-3 text-3xl font-semibold tracking-tight [text-wrap:balance] ${dark ? "text-white" : "text-foreground"}`}
      >
        {title}
      </h2>
      <p
        className={`mt-4 text-base leading-relaxed [text-wrap:pretty] ${dark ? "text-white/75" : "text-muted"}`}
      >
        {lead}
      </p>
    </div>
  );
}

/** Imagen de producto: lo que un equipo recibe y aplica (ejemplo rotulado). */
function PolicyExample({ t }: { t: SiteCopy["landing"]["policy"] }) {
  const rows: { label: string; value: ReactNode; mono?: boolean }[] = [
    { label: t.models, value: "glm-5.1 · deepseek-v4-flash", mono: true },
    { label: t.defaultAgent, value: t.defaultAgentValue },
    { label: t.webAccess, value: <PolicyState on label={t.allowed} /> },
    { label: t.terminal, value: <PolicyState label={t.blocked} /> },
    { label: t.browser, value: <PolicyState label={t.blocked} /> },
    { label: t.budget, value: t.budgetValue, mono: true },
  ];
  return (
    <figure className="rounded-xl border border-border-subtle bg-surface shadow-[0_1px_2px_rgba(16,24,40,0.04),0_24px_48px_-28px_rgba(16,24,40,0.28)]">
      <div className="flex items-start justify-between gap-4 border-b border-border-subtle px-5 py-4">
        <div>
          <p className="text-sm font-semibold text-foreground">{t.title}</p>
          <p className="mt-0.5 text-xs text-muted">{t.subtitle}</p>
        </div>
        <span className="shrink-0 whitespace-nowrap">
          <Badge tone="success">
            <ShieldCheck size={12} strokeWidth={1.75} aria-hidden="true" />
            {t.badge}
          </Badge>
        </span>
      </div>
      <dl className="divide-y divide-border-subtle px-5">
        {rows.map((row) => (
          <div
            key={row.label}
            className="flex items-center justify-between gap-6 py-3 text-sm"
          >
            <dt className="text-muted">{row.label}</dt>
            <dd
              className={`text-right text-foreground ${row.mono ? "font-mono text-[13px]" : "text-sm"}`}
            >
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
      <figcaption className="rounded-b-xl border-t border-border-subtle bg-surface-alt/60 px-5 py-3.5 text-xs leading-relaxed text-muted">
        {t.caption}
      </figcaption>
    </figure>
  );
}

function PolicyState({ on = false, label }: { on?: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-sm ${on ? "text-success" : "text-muted"}`}
    >
      <span
        aria-hidden="true"
        className={`size-1.5 rounded-full ${on ? "bg-success" : "bg-faint"}`}
      />
      {label}
    </span>
  );
}

function PathCard({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action: ReactNode;
}) {
  return (
    <Card className="flex flex-col p-6">
      <h3 className="text-base font-semibold text-foreground">{title}</h3>
      <p className="mt-2 flex-1 text-sm leading-relaxed text-muted">{body}</p>
      <div className="mt-6">{action}</div>
    </Card>
  );
}
