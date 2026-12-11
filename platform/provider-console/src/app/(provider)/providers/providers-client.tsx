"use client";

/**
 * Model Providers (spec 048 → 049): the platform's AI APIs.
 *
 * - Add a provider from the catalog the API serves (spec 049, D-049-01/02):
 *   every provider Hermes Agent integrates with (its provider registry) plus
 *   Huawei Cloud MaaS — a searchable picker grouped by how the gateway reaches
 *   each one (OpenAI- or Anthropic-compatible API key, self-hosted); the
 *   cloud-credential and personal sign-in providers stay listed with the
 *   reason they cannot be registered. Test the connection BEFORE saving (the
 *   probe speaks the preset's protocol), save: the key is stored encrypted and
 *   the models are fetched at once.
 * - Its models are available to EVERY organization (each approves the ones it
 *   wants) and sync automatically every hour; "Sync now" forces it.
 * - Edit (display name, endpoint, key rotation, default prices), suspend /
 *   reactivate, delete (typed confirmation).
 * - Every price in USD and AI Credits (D-047-09), at cost: each organization
 *   pays its margin on top. Prices are pulled automatically from what each
 *   vendor publishes (D-048-11 → D-049-03): Huawei's MaaS billing page;
 *   models.dev (the catalog Hermes Agent prices with) and then the LiteLLM
 *   price catalog for every other vendor; "Refresh prices" forces it. Spec
 *   049 adds cache write next to cache read (D-049-04) and each model's
 *   time-of-day / context-tier schedule (D-049-05): the vendor's hours, the
 *   operator's local hours and the period in force — the last two computed
 *   in the browser only (components/price-schedule.tsx, React #418).
 * - The list re-reads itself every minute while the tab is visible and as
 *   soon as the tab becomes visible again (the jobs worker syncs every hour;
 *   an open tab used to show "Last sync 18h ago"). Only the list state
 *   changes: open dialogs and forms keep theirs.
 * - BYOK gating per client (spec 043) stays below; since spec 050
 *   (D-050-01) BYOK is off for every client unless the provider enables it.
 *
 * Every mutation goes through the BFF proxy (the operator token lives
 * server-side, D-PC-02). The API key is never displayed again.
 */
import { Fragment, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api-client";
import type {
  ByokPolicyEntry,
  HermesCatalog,
  ModelProviderDetail,
  ModelProviderItem,
  ModelProviderListResponse,
  ModelProviderSyncResult,
  PriceRefreshResult,
  PriceSourceStatus,
  ProviderPreset,
  ProviderPresetGroup,
  TestConnectionResult,
} from "@/lib/types";
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  ConfirmDialog,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Table,
  Td,
  Th,
  useToast,
} from "@/components/ui";
import {
  IconAlert,
  IconChevronRight,
  IconClock,
  IconExternal,
  IconModels,
  IconPlus,
  IconRefresh,
  IconSearch,
} from "@/components/icons";
import { centsToCredits, credits } from "@/lib/format";
import { TimeAgo } from "@/components/local-time";
import { PerMillionAmount } from "@/components/dual-amount";
import {
  PriceScheduleRow,
  PriceScheduleToggle,
  priceScheduleOf,
} from "@/components/price-schedule";

// --- provider catalog (spec 049) --------------------------------------------------

/** The agent whose provider registry the catalog is (D-049-01). */
const CATALOG_AGENT = "Hermes Agent";

/** Headings of the Add-provider picker, in this order (D-049-02). */
const PRESET_GROUPS: { key: ProviderPresetGroup; title: string }[] = [
  { key: "platform", title: "Platform" },
  { key: "openai", title: "API key — OpenAI-compatible" },
  { key: "anthropic", title: "API key — Anthropic-compatible" },
  { key: "self_hosted", title: "Self-hosted" },
  { key: "cloud", title: "Cloud credentials (not available yet)" },
  { key: "sign_in", title: "Personal sign-in (not available)" },
];

/** Only when the API sends no catalog (older than spec 049): any endpoint
 *  that speaks the OpenAI API. */
const FALLBACK_PRESET: ProviderPreset = {
  id: "openai-compatible",
  label: "Custom OpenAI-compatible endpoint",
  description: "Any endpoint that speaks the OpenAI API (vLLM, gateways, proxies).",
  group: "self_hosted",
  protocol: "openai",
  base_url: "",
  base_url_editable: true,
  models_url: "",
  docs_url: "",
  suggested_name: "",
  available: true,
  unavailable_reason: null,
  hermes: false,
  hermes_id: null,
  price_sources: ["litellm"],
  time_of_day_pricing: false,
};

/** The protocol the gateway speaks to the provider. */
const PROTOCOL_LABEL: Record<string, string> = {
  openai: "OpenAI Chat Completions",
  anthropic: "Anthropic Messages",
};

/** Where a preset's prices come from, in order of precedence (D-049-03). */
const PRESET_PRICE_SOURCE: Record<string, string> = {
  huawei: "Huawei Cloud MaaS billing page",
  models_dev: `models.dev (the catalog ${CATALOG_AGENT} prices with)`,
  litellm: "LiteLLM price catalog",
};

/** How often an open tab re-reads the provider list (only while visible). */
const LIST_REFRESH_MS = 60_000;

/** Where a catalog price came from (D-048-11, D-049-03). */
const PRICE_SOURCE_LABEL: Record<string, string> = {
  huawei: "Huawei billing page",
  models_dev: "models.dev",
  litellm: "LiteLLM price catalog",
  default: "Provider fallback",
  catalog: "Last known price",
};

/** Only http(s) links leave the console (`docs_url` comes from the catalog). */
function httpUrl(value: string | null | undefined): string | null {
  const url = (value ?? "").trim();
  return /^https?:\/\//i.test(url) ? url : null;
}

/** Search of the picker: label, id or description (case-insensitive). */
function presetMatches(preset: ProviderPreset, query: string): boolean {
  if (!query) return true;
  return [preset.label, preset.id, preset.description, preset.hermes_id ?? ""].some((value) =>
    value.toLowerCase().includes(query),
  );
}

function sourceState(s: PriceSourceStatus): {
  tone: "success" | "warning" | "danger" | "neutral";
  label: string;
} {
  if (!s.enabled) return { tone: "neutral", label: "Disabled" };
  if (s.error) {
    return s.fetched_at
      ? { tone: "warning", label: "Last fetch failed" }
      : { tone: "danger", label: "Not available" };
  }
  if (s.fetched_at) return { tone: "success", label: "Up to date" };
  return { tone: "neutral", label: "Not fetched yet" };
}

/** Published prices (D-048-11): what each vendor publishes, fetched on its
 *  own every 24 h; a change re-prices the catalog and the gateway. */
function PriceSourcesCard({
  sources,
  busy,
  onRefresh,
}: {
  sources: PriceSourceStatus[];
  busy: boolean;
  onRefresh: () => void;
}) {
  return (
    <Card>
      <CardHeader
        title="Published prices"
        description={`Model prices are pulled automatically from what each vendor publishes — nobody types them. Huawei Cloud MaaS: its official billing page (Huawei has no pricing API), time-of-day periods included. Every other provider: models.dev (the catalog ${CATALOG_AGENT} prices with), with the LiteLLM price catalog as the fallback. Cache read and cache write prices come along when the vendor publishes them. Checked every 24 hours; when a vendor changes a price, the catalog and the gateway are re-priced.`}
        actions={
          <Button variant="secondary" size="sm" loading={busy} onClick={onRefresh}>
            <IconRefresh size={13} /> Refresh prices
          </Button>
        }
      />
      <CardBody>
        <ul className="divide-y divide-border-subtle">
          {sources.map((s) => {
            const state = sourceState(s);
            return (
              <li
                key={s.source}
                className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground">{s.label}</p>
                  <p className="truncate font-mono text-[11px] text-faint" title={s.url ?? ""}>
                    {s.url ?? "—"}
                  </p>
                  {s.error ? (
                    <p className="mt-1 break-words text-xs text-danger">
                      {s.fetched_at
                        ? `Last attempt failed (${s.error}). The last good copy is still in use.`
                        : `Not available: ${s.error}. ${
                            s.source === "models_dev"
                              ? "Models fall back to the next price source."
                              : "Bundled prices are in use."
                          }`}
                    </p>
                  ) : null}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1 text-xs text-muted">
                  <Badge tone={state.tone}>{state.label}</Badge>
                  <span className="tabular-nums">
                    {s.entries !== null ? `${s.entries.toLocaleString("en-US")} models priced` : "—"}
                    {s.updated_on ? ` · published ${s.updated_on}` : ""}
                  </span>
                  <span>
                    <TimeAgo iso={s.checked_at} prefix="Checked " fallback="Never checked" />
                    {s.changed_at ? <TimeAgo iso={s.changed_at} prefix=" · last change " /> : null}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      </CardBody>
    </Card>
  );
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** Price per million in both units (D-047-09): USD on top, AI Credits below.
 *  A missing input/output price is a warning ("No price": billed at no cost);
 *  a missing cache price only means the vendor publishes none (em dash). */
function PerMillion({
  cents,
  creditsPerUsd,
  missing = "no-price",
}: {
  cents: number | null | undefined;
  creditsPerUsd: number | null;
  missing?: "no-price" | "dash";
}) {
  return (
    <PerMillionAmount
      cents={cents}
      creditsPerUsd={creditsPerUsd}
      empty={missing === "no-price" ? <Badge tone="warning">No price</Badge> : "—"}
    />
  );
}

/** USD per million typed by the operator → US cents per million (API unit). */
function usdInputToCents(value: string): number | null | "invalid" {
  const trimmed = value.trim().replace(/^\$/, "");
  if (!trimmed) return null;
  const usd = Number(trimmed);
  if (!Number.isFinite(usd) || usd < 0) return "invalid";
  return Math.round(usd * 100 * 1000) / 1000;
}

function centsToUsdInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "";
  return String(Math.round((cents / 100) * 10000) / 10000);
}

function syncMessage(label: string, sync: ModelProviderSyncResult | undefined): {
  tone: "success" | "error";
  text: string;
} {
  if (!sync) return { tone: "success", text: `${label} saved.` };
  if (!sync.ok) {
    return { tone: "error", text: `${label}: the sync failed — ${sync.error ?? "unknown error"}` };
  }
  const parts: string[] = [];
  if (sync.added?.length) parts.push(`${sync.added.length} new`);
  if (sync.restored?.length) parts.push(`${sync.restored.length} restored`);
  if (sync.adopted?.length) parts.push(`${sync.adopted.length} linked`);
  if (sync.retired?.length) parts.push(`${sync.retired.length} retired`);
  if (sync.repriced?.length) parts.push(`${sync.repriced.length} re-priced`);
  const total = sync.models?.length ?? sync.upstream_models ?? 0;
  return {
    tone: "success",
    text:
      `${label}: ${total} model${total === 1 ? "" : "s"} available to every organization` +
      (parts.length ? ` (${parts.join(", ")}).` : " — no changes."),
  };
}

// --- provider card ---------------------------------------------------------------

function ProviderCard({
  provider,
  presetLabel,
  busy,
  onModels,
  onSync,
  onEdit,
  onToggleStatus,
  onDelete,
}: {
  provider: ModelProviderItem;
  /** The preset's label in the catalog (raw id when unknown). */
  presetLabel: string | null;
  busy: string | null;
  onModels: () => void;
  onSync: () => void;
  onEdit: () => void;
  onToggleStatus: () => void;
  onDelete: () => void;
}) {
  const active = provider.status === "active";
  const syncFailed = active && provider.last_sync_status === "error";
  return (
    <div className="flex flex-col rounded-xl border border-border bg-surface shadow-sm transition-shadow duration-150 hover:shadow-md">
      <div className="flex items-start justify-between gap-3 border-b border-border-subtle px-5 py-4">
        <div className="flex min-w-0 items-center gap-3">
          <div
            className={`flex size-10 shrink-0 items-center justify-center rounded-lg ${
              active ? "bg-accent-soft text-accent" : "bg-surface-alt text-muted"
            }`}
          >
            <IconModels size={20} />
          </div>
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold">{provider.label}</h3>
            <p className="truncate font-mono text-[11px] text-muted">
              {provider.name}
              {presetLabel ? ` · ${presetLabel}` : ""}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <Badge tone={active ? "success" : "neutral"}>{active ? "Active" : "Suspended"}</Badge>
          {active && provider.last_sync_status ? (
            <Badge tone={syncFailed ? "danger" : "info"}>
              {syncFailed ? "Sync failed" : "Synced"}
            </Badge>
          ) : null}
        </div>
      </div>

      <div className="flex-1 space-y-3 px-5 py-4">
        <p className="truncate font-mono text-[11px] text-faint" title={provider.base_url}>
          {provider.base_url}
        </p>
        <dl className="grid grid-cols-4 gap-2 text-center">
          {[
            ["Available", provider.available_models],
            ["Retired", provider.retired_models],
            ["Orgs approved", provider.organizations],
            ["Upstream", provider.upstream_models ?? "—"],
          ].map(([label, value]) => (
            <div key={String(label)} className="rounded-lg bg-surface-alt/60 px-2 py-2">
              <dd className="text-sm font-semibold tabular-nums">{value}</dd>
              <dt className="text-[10px] uppercase tracking-wide text-muted">{label}</dt>
            </div>
          ))}
        </dl>
        <p className="text-xs text-muted">
          {provider.last_synced_at ? (
            <span>
              <TimeAgo iso={provider.last_synced_at} prefix="Last sync " />
              {active ? " · syncs automatically every hour" : ""}
            </span>
          ) : active ? (
            "Not synced yet."
          ) : (
            "Suspended: its models are retired for every organization."
          )}
        </p>
        {syncFailed && provider.last_sync_error ? (
          <div
            role="alert"
            className="flex gap-2 rounded-lg border border-danger/20 bg-danger-soft/50 p-3 text-xs text-danger"
          >
            <IconAlert size={14} className="mt-0.5 shrink-0" />
            <span className="break-words">{provider.last_sync_error}</span>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle px-5 py-3">
        <Button variant="primary" size="sm" disabled={busy !== null} onClick={onModels}>
          Models
        </Button>
        <Button
          variant="secondary"
          size="sm"
          loading={busy === `sync-${provider.id}`}
          disabled={busy !== null || !active}
          onClick={onSync}
        >
          <IconRefresh size={13} /> Sync now
        </Button>
        <Button variant="secondary" size="sm" disabled={busy !== null} onClick={onEdit}>
          Edit
        </Button>
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          loading={busy === `status-${provider.id}`}
          disabled={busy !== null}
          onClick={onToggleStatus}
        >
          {active ? "Suspend" : "Reactivate"}
        </Button>
        <Button variant="danger" size="sm" disabled={busy !== null} onClick={onDelete}>
          Delete
        </Button>
      </div>
    </div>
  );
}

// --- Add-provider picker (spec 049) ---------------------------------------------------

/** One catalog entry: label (+ the Hermes Agent badge) and its one-line
 *  description. Unavailable ones stay visible, disabled, with the reason. */
function PresetOption({
  preset,
  selected,
  onPick,
}: {
  preset: ProviderPreset;
  selected: boolean;
  onPick: (preset: ProviderPreset) => void;
}) {
  const unavailable = !preset.available;
  return (
    <button
      type="button"
      aria-disabled={unavailable || undefined}
      aria-current={selected ? "true" : undefined}
      onClick={() => {
        if (!unavailable) onPick(preset);
      }}
      className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors duration-150 ease-out ${
        unavailable
          ? "cursor-not-allowed border-border-subtle bg-surface-alt/50"
          : selected
            ? "border-accent-border bg-accent-soft"
            : "border-border-subtle bg-surface hover:border-accent-border hover:bg-accent-soft/60"
      }`}
    >
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className={`text-sm font-medium ${unavailable ? "text-muted" : "text-foreground"}`}>
            {preset.label}
          </span>
          {preset.hermes ? <Badge tone="neutral">{CATALOG_AGENT}</Badge> : null}
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted" title={preset.description}>
          {preset.description}
        </span>
        {unavailable ? (
          <span className="mt-1 block text-xs text-muted">
            <span className="font-medium text-foreground">Not available:</span>{" "}
            {preset.unavailable_reason ?? "it cannot be registered as a platform provider."}
          </span>
        ) : null}
      </span>
      {unavailable ? null : <IconChevronRight size={14} className="shrink-0 text-faint" />}
    </button>
  );
}

/** Step 1 of Add provider: the whole catalog, searchable, grouped by how the
 *  gateway reaches each provider (D-049-02). */
function ProviderPicker({
  presets,
  hermesCatalog,
  selectedId,
  query,
  onQuery,
  onPick,
}: {
  presets: ProviderPreset[];
  hermesCatalog: HermesCatalog | null;
  selectedId: string;
  query: string;
  onQuery: (value: string) => void;
  onPick: (preset: ProviderPreset) => void;
}) {
  const baseId = useId();
  const searchId = `${baseId}-search`;
  const countId = `${baseId}-count`;

  // El Dialog enfoca su panel al abrir (setTimeout 0): la búsqueda toma el
  // foco justo después, para teclear sin un clic extra.
  useEffect(() => {
    const timer = setTimeout(() => document.getElementById(searchId)?.focus(), 30);
    return () => clearTimeout(timer);
  }, [searchId]);

  const q = query.trim().toLowerCase();
  const matches = presets.filter((preset) => presetMatches(preset, q));
  const known = new Set<string>(PRESET_GROUPS.map((group) => group.key));
  const sections = [
    ...PRESET_GROUPS.map((group) => ({
      key: group.key as string,
      title: group.title,
      items: matches.filter((preset) => preset.group === group.key),
    })),
    { key: "other", title: "Other", items: matches.filter((preset) => !known.has(preset.group)) },
  ].filter((section) => section.items.length > 0);
  const firstAvailable = matches.find((preset) => preset.available);
  const extras = presets.filter((preset) => !preset.hermes).map((preset) => preset.label);

  return (
    <div className="space-y-3">
      {hermesCatalog ? (
        <div>
          <p className="text-sm font-medium text-foreground">
            {hermesCatalog.providers.toLocaleString("en-US")} providers integrated with{" "}
            {CATALOG_AGENT}
          </p>
          <p className="text-[11px] text-faint">
            {extras.length ? `Plus ${extras.join(", ")}. ` : ""}
            {CATALOG_AGENT} provider registry
            {hermesCatalog.hermes_commit ? ` ${hermesCatalog.hermes_commit.slice(0, 12)}` : ""}
            {hermesCatalog.generated_at ? `, exported ${hermesCatalog.generated_at}` : ""}.
          </p>
        </div>
      ) : null}
      <div className="relative">
        <IconSearch
          size={14}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint"
        />
        <Input
          id={searchId}
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            // Enter elige el primer proveedor disponible que coincide.
            if (e.key === "Enter" && q && firstAvailable) {
              e.preventDefault();
              onPick(firstAvailable);
            }
          }}
          placeholder="Search by name, id or description"
          aria-label="Search providers"
          aria-describedby={countId}
          autoComplete="off"
          spellCheck={false}
          className="pl-9"
        />
      </div>
      <p id={countId} aria-live="polite" className="text-[11px] text-muted">
        {q
          ? `${matches.length} of ${presets.length} providers match.`
          : `${presets.length} providers. Pick one to continue.`}
      </p>
      <div className="-mx-2 max-h-[50vh] overflow-y-auto px-2 pb-1">
        {sections.length === 0 ? (
          <p className="py-10 text-center text-xs text-muted">
            No provider matches “{query.trim()}”.
          </p>
        ) : (
          sections.map((section) => (
            <section
              key={section.key}
              aria-labelledby={`${baseId}-${section.key}`}
              className="mb-3 last:mb-0"
            >
              <h3
                id={`${baseId}-${section.key}`}
                className="sticky top-0 z-10 bg-surface py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted"
              >
                {section.title}{" "}
                <span className="font-normal tabular-nums text-faint">{section.items.length}</span>
              </h3>
              <ul className="space-y-1.5">
                {section.items.map((preset) => (
                  <li key={preset.id}>
                    <PresetOption
                      preset={preset}
                      selected={preset.id === selectedId}
                      onPick={onPick}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

/** The chosen provider: protocol, where its prices come from, the vendor's
 *  sign-up page and whether it prices by time of day. */
function PresetSummary({
  preset,
  onChange,
}: {
  preset: ProviderPreset;
  /** Back to the picker (create only). */
  onChange?: () => void;
}) {
  const docs = httpUrl(preset.docs_url);
  const sources = preset.price_sources.map((source) => PRESET_PRICE_SOURCE[source] ?? source);
  return (
    <div className="rounded-lg border border-border-subtle bg-surface-alt/40 p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-foreground">
            {preset.label}
            {preset.hermes ? <Badge tone="neutral">{CATALOG_AGENT}</Badge> : null}
          </p>
          <p className="mt-0.5 text-xs text-muted">{preset.description}</p>
        </div>
        {onChange ? (
          <Button variant="ghost" size="sm" onClick={onChange} className="shrink-0">
            Change provider
          </Button>
        ) : null}
      </div>
      <dl className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        <dt className="text-muted">Protocol</dt>
        <dd className="text-foreground">
          {preset.protocol ? (PROTOCOL_LABEL[preset.protocol] ?? preset.protocol) : "—"}
        </dd>
        <dt className="text-muted">Prices</dt>
        <dd className="text-foreground">
          {sources.length
            ? sources.join(", then ")
            : "No published price list — set fallback prices below."}
        </dd>
      </dl>
      {preset.time_of_day_pricing ? (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-info">
          <IconClock size={13} className="mt-0.5 shrink-0" />
          This vendor prices by time of day; the gateway bills each request at the rate in force.
        </p>
      ) : null}
      {docs ? (
        <a
          href={docs}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 inline-flex items-center gap-1 rounded text-xs font-medium text-accent transition-colors duration-150 ease-out hover:text-accent-hover hover:underline"
        >
          Get an API key
          <IconExternal size={12} className="shrink-0" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      ) : null}
    </div>
  );
}

// --- page ----------------------------------------------------------------------

interface FormState {
  preset: string;
  displayName: string;
  name: string;
  nameTouched: boolean;
  baseUrl: string;
  apiKey: string;
  inputUsd: string;
  outputUsd: string;
}

/** The Add-provider form prefilled from a catalog entry (D-049-02): display
 *  name = label, name = suggested slug, base URL = the published endpoint. */
function formFor(preset: ProviderPreset | null): FormState {
  return {
    preset: preset?.id ?? "",
    displayName: preset?.label ?? "",
    name: preset ? preset.suggested_name || slugify(preset.label) : "",
    nameTouched: false,
    baseUrl: preset?.base_url ?? "",
    apiKey: "",
    inputUsd: "",
    outputUsd: "",
  };
}

const EMPTY_FORM: FormState = formFor(null);

export function ProvidersClient({
  initialProviders,
  initialPriceSources,
  initialPresets,
  initialHermesCatalog,
  byokPolicy: initialByokPolicy,
  creditsPerUsd,
  error,
}: {
  initialProviders: ModelProviderItem[];
  /** Spec 048 (D-048-11): status of the native price sources. */
  initialPriceSources: PriceSourceStatus[];
  /** Spec 049 (D-049-01/02): the provider catalog ([] from an API older than 049). */
  initialPresets: ProviderPreset[];
  /** Spec 049: the Hermes Agent registry export behind the catalog. */
  initialHermesCatalog: HermesCatalog | null;
  byokPolicy: ByokPolicyEntry[];
  /** Spec 047: platform AI Credits rate (every price in USD and AI Credits). */
  creditsPerUsd: number | null;
  error: { status: number; reason: string; message: string } | null;
}) {
  const router = useRouter();
  const { push } = useToast();
  const [providers, setProviders] = useState(initialProviders);
  const [priceSources, setPriceSources] = useState(initialPriceSources);
  const [presets, setPresets] = useState(initialPresets);
  const [hermesCatalog, setHermesCatalog] = useState(initialHermesCatalog);
  const [pricesBusy, setPricesBusy] = useState(false);
  const [byokPolicy, setByokPolicy] = useState(initialByokPolicy);
  const [busy, setBusy] = useState<string | null>(null);
  const [byokBusy, setByokBusy] = useState<string | null>(null);

  // add / edit
  const [formOpen, setFormOpen] = useState<"create" | "edit" | null>(null);
  // Add provider: step 1 picks from the catalog, step 2 is the form (spec 049).
  const [step, setStep] = useState<"pick" | "form">("pick");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<ModelProviderItem | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  // detail / confirmations
  const [detail, setDetail] = useState<ModelProviderDetail | null>(null);
  const [statusFor, setStatusFor] = useState<ModelProviderItem | null>(null);
  const [deleteFor, setDeleteFor] = useState<ModelProviderItem | null>(null);
  // Models dialog: rows whose price schedule is expanded (spec 049).
  const [openSchedules, setOpenSchedules] = useState<ReadonlySet<string>>(() => new Set());
  const scheduleIdBase = useId();

  // Spec 049: the catalog comes from the API; a single custom endpoint only
  // when an older API sends none.
  const catalog = presets.length > 0 ? presets : [FALLBACK_PRESET];
  const presetById = new Map(catalog.map((p) => [p.id, p] as const));
  const selected = presetById.get(form.preset) ?? null;
  const presetLabel = (id: string | null) => (id ? (presetById.get(id)?.label ?? id) : null);
  const picking = formOpen === "create" && step === "pick";
  // Base URL: read-only when the catalog publishes a fixed endpoint; required
  // when it publishes none (self-hosted, Azure Foundry…).
  const urlEditable =
    formOpen === "edit" || !selected || selected.base_url_editable || !selected.base_url;
  const anthropic = selected?.protocol === "anthropic";
  const nameTaken = formOpen === "create" && providers.some((p) => p.name === form.name);
  const canTest =
    formOpen === "edit"
      ? Boolean(form.baseUrl.trim())
      : Boolean(
          selected?.available && form.apiKey.trim() && (form.baseUrl.trim() || selected.base_url),
        );

  // Cada lectura de la lista lleva un número: solo aplica la última iniciada
  // (un refresco de fondo lento no pisa la lista que dejó una acción).
  const reloadSeq = useRef(0);

  async function reload(options: { silent?: boolean } = {}) {
    const seq = ++reloadSeq.current;
    try {
      const list = await api<ModelProviderListResponse>("/api/admin/model-providers");
      if (seq !== reloadSeq.current) return;
      setProviders(list.providers);
      setPriceSources(list.price_sources ?? []);
      // Spec 049: the catalog follows the API (a new export, a new provider).
      if (list.presets?.length) setPresets(list.presets);
      if (list.hermes_catalog !== undefined) setHermesCatalog(list.hermes_catalog ?? null);
    } catch (cause) {
      // A background refresh keeps the last good list without a toast.
      if (options.silent) return;
      push("error", cause instanceof ApiError ? cause.message : "Reload failed.");
    }
  }

  // The list goes stale on an open tab (the jobs worker syncs every hour):
  // re-read it every minute while the tab is visible and right away when it
  // becomes visible again. Only the list state changes — open dialogs, forms
  // and the models dialog keep theirs.
  const refreshInBackground = useEffectEvent(() => {
    void reload({ silent: true });
  });
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer === null) timer = setInterval(() => refreshInBackground(), LIST_REFRESH_MS);
    };
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        refreshInBackground();
        start();
      } else {
        stop();
      }
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  async function reloadByok() {
    try {
      const res = await api<{ tenants: ByokPolicyEntry[] }>(
        "/api/admin/model-providers/byok-policy",
      );
      setByokPolicy(res.tenants);
    } catch {
      // non-fatal — keep the last state
    }
  }

  function openCreate() {
    setEditing(null);
    // A single registrable entry (older API: the custom endpoint) skips the picker.
    const only = catalog.length === 1 && catalog[0].available ? catalog[0] : null;
    setForm(formFor(only));
    setQuery("");
    setStep(only ? "form" : "pick");
    setFormError(null);
    setTestResult(null);
    setFormOpen("create");
  }

  function openEdit(p: ModelProviderItem) {
    setEditing(p);
    setForm({
      preset: p.preset ?? "openai-compatible",
      displayName: p.display_name ?? "",
      name: p.name,
      nameTouched: true,
      baseUrl: p.base_url,
      apiKey: "",
      inputUsd: centsToUsdInput(p.input_price_cents_per_m),
      outputUsd: centsToUsdInput(p.output_price_cents_per_m),
    });
    setStep("form");
    setFormError(null);
    setTestResult(null);
    setFormOpen("edit");
  }

  /** Picking a provider prefills the form. The API key is cleared on purpose:
   *  a key typed for one vendor is never sent to another one's endpoint. */
  function pickPreset(next: ProviderPreset) {
    if (!next.available) return;
    setForm(formFor(next));
    setStep("form");
    setFormError(null);
    setTestResult(null);
  }

  function backToPicker() {
    setStep("pick");
    setFormError(null);
    setTestResult(null);
  }

  function pricesFromForm(): { input: number | null; output: number | null } | string {
    const input = usdInputToCents(form.inputUsd);
    const output = usdInputToCents(form.outputUsd);
    if (input === "invalid" || output === "invalid") {
      return "Default prices must be numbers in USD per million tokens.";
    }
    if ((input === null) !== (output === null)) {
      return "Set both default prices (input and output) or leave both empty.";
    }
    return { input, output };
  }

  function priceHint(value: string): string | undefined {
    const cents = usdInputToCents(value);
    if (cents === null || cents === "invalid") return undefined;
    const c = centsToCredits(cents, creditsPerUsd);
    return c === null ? undefined : `= ${credits(c)} / M at cost.`;
  }

  async function testConnection() {
    setTesting(true);
    setTestResult(null);
    try {
      const result =
        formOpen === "edit" && editing && !form.apiKey.trim() && form.baseUrl.trim() === editing.base_url
          ? await api<TestConnectionResult>(
              `/api/admin/model-providers/${editing.id}/test-connection`,
              { method: "POST", body: {} },
            )
          : await api<TestConnectionResult>("/api/admin/model-providers/test", {
              method: "POST",
              // Spec 049: the probe speaks the preset's protocol (Anthropic:
              // x-api-key); an empty base URL falls back to the preset's.
              body: {
                base_url: form.baseUrl.trim() || null,
                api_key: form.apiKey.trim(),
                preset: form.preset || null,
              },
            });
      setTestResult(result);
    } catch (cause) {
      setTestResult({
        ok: false,
        latency_ms: 0,
        error: cause instanceof ApiError ? cause.message : "The test could not run.",
      });
    } finally {
      setTesting(false);
    }
  }

  async function save() {
    setFormError(null);
    const prices = pricesFromForm();
    if (typeof prices === "string") {
      setFormError(prices);
      return;
    }
    if (formOpen === "create") {
      if (!selected || !selected.available) {
        setFormError("Pick a provider from the catalog.");
        return;
      }
      if (!NAME_RE.test(form.name)) {
        setFormError("Name: lowercase letters, digits and dashes (e.g. huawei-cloud-maas).");
        return;
      }
      if (nameTaken) {
        setFormError(`A provider named ${form.name} already exists — choose another name.`);
        return;
      }
      if (!form.baseUrl.trim() && !selected.base_url) {
        setFormError("Base URL is required for this provider.");
        return;
      }
      if (!form.apiKey.trim()) {
        setFormError("API key is required.");
        return;
      }
    }
    setSaving(true);
    try {
      let result: ModelProviderItem & { sync?: ModelProviderSyncResult };
      if (formOpen === "create") {
        result = await api("/api/admin/model-providers", {
          method: "POST",
          body: {
            name: form.name,
            display_name: form.displayName.trim() || null,
            preset: form.preset,
            // Spec 049: the API falls back to the preset's published URL.
            base_url: form.baseUrl.trim() || null,
            api_key: form.apiKey.trim(),
            input_price_cents_per_m: prices.input,
            output_price_cents_per_m: prices.output,
          },
        });
      } else {
        if (!editing) return;
        const body: Record<string, unknown> = {};
        if ((form.displayName.trim() || null) !== editing.display_name) {
          body.display_name = form.displayName.trim() || null;
        }
        if (form.baseUrl.trim() && form.baseUrl.trim() !== editing.base_url) {
          body.base_url = form.baseUrl.trim();
        }
        if (form.apiKey.trim()) body.api_key = form.apiKey.trim();
        if (
          prices.input !== editing.input_price_cents_per_m ||
          prices.output !== editing.output_price_cents_per_m
        ) {
          body.input_price_cents_per_m = prices.input;
          body.output_price_cents_per_m = prices.output;
        }
        if (Object.keys(body).length === 0) {
          setFormError("Nothing changed.");
          setSaving(false);
          return;
        }
        result = await api(`/api/admin/model-providers/${editing.id}`, {
          method: "PATCH",
          body,
        });
      }
      const msg = syncMessage(result.label, result.sync);
      push(msg.tone, msg.text);
      setFormOpen(null);
      setForm(EMPTY_FORM);
      await reload();
    } catch (cause) {
      setFormError(cause instanceof ApiError ? cause.message : "Saving failed.");
    } finally {
      setSaving(false);
    }
  }

  async function openDetail(id: string) {
    if (detail?.id !== id) setOpenSchedules(new Set());
    setBusy(`detail-${id}`);
    try {
      setDetail(await api<ModelProviderDetail>(`/api/admin/model-providers/${id}`));
    } catch (cause) {
      push("error", cause instanceof ApiError ? cause.message : "Load failed.");
    } finally {
      setBusy(null);
    }
  }

  async function syncNow(p: ModelProviderItem) {
    setBusy(`sync-${p.id}`);
    try {
      const result = await api<ModelProviderSyncResult>(
        `/api/admin/model-providers/${p.id}/sync`,
        { method: "POST", body: {} },
      );
      const msg = syncMessage(p.label, result);
      push(msg.tone, msg.text);
      await reload();
      if (detail?.id === p.id) await openDetail(p.id);
    } catch (cause) {
      push("error", cause instanceof ApiError ? cause.message : "Sync failed.");
    } finally {
      setBusy(null);
    }
  }

  async function toggleStatus() {
    const p = statusFor;
    if (!p) return;
    setBusy(`status-${p.id}`);
    try {
      const result = await api<{ sync?: ModelProviderSyncResult; retired?: string[] }>(
        `/api/admin/model-providers/${p.id}/status`,
        { method: "POST", body: { status: p.status === "active" ? "disabled" : "active" } },
      );
      if (p.status === "active") {
        push(
          "success",
          `${p.label} suspended — ${result.retired?.length ?? 0} model(s) retired for every organization.`,
        );
      } else {
        const msg = syncMessage(`${p.label} reactivated`, result.sync);
        push(msg.tone, msg.text);
      }
      setStatusFor(null);
      await reload();
    } catch (cause) {
      push("error", cause instanceof ApiError ? cause.message : "Status change failed.");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    const p = deleteFor;
    if (!p) return;
    setBusy(`delete-${p.id}`);
    try {
      const result = await api<{ retired: string[] }>(
        `/api/admin/model-providers/${p.id}?confirm=${encodeURIComponent(p.name)}`,
        { method: "DELETE" },
      );
      push(
        "success",
        `${p.label} deleted — ${result.retired.length} model(s) retired. Approvals and usage history are kept.`,
      );
      setDeleteFor(null);
      if (detail?.id === p.id) setDetail(null);
      await reload();
    } catch (cause) {
      push("error", cause instanceof ApiError ? cause.message : "Delete failed.");
    } finally {
      setBusy(null);
    }
  }

  async function refreshPrices() {
    setPricesBusy(true);
    try {
      const result = await api<PriceRefreshResult>(
        "/api/admin/model-providers/prices/refresh",
        { method: "POST", body: {} },
      );
      setPriceSources(result.price_sources);
      const failed = Object.entries(result.sources).filter(([, v]) => v.ok === false);
      const repriced = result.providers.reduce((acc, p) => acc + (p.repriced?.length ?? 0), 0);
      if (failed.length) {
        push(
          "error",
          failed
            .map(
              ([key, v]) =>
                `${
                  result.price_sources.find((s) => s.source === key)?.label ??
                  PRESET_PRICE_SOURCE[key] ??
                  key
                }: ${v.error ?? "failed"}`,
            )
            .join("; ") + ". The last good copy is still in use.",
        );
      } else if (result.changed) {
        push(
          "success",
          `New published prices applied — ${repriced} model${repriced === 1 ? "" : "s"} re-priced.`,
        );
      } else {
        push("success", "Prices are up to date — the vendors published no changes.");
      }
      await reload();
    } catch (cause) {
      push("error", cause instanceof ApiError ? cause.message : "Price refresh failed.");
    } finally {
      setPricesBusy(false);
    }
  }

  async function toggleByok(tenantId: string, currentAllowed: boolean) {
    setByokBusy(tenantId);
    try {
      const result = await api<{ byok_allowed: boolean; slug: string }>(
        `/api/admin/model-providers/byok-policy/${tenantId}`,
        { method: "PUT", body: { byok_allowed: !currentAllowed } },
      );
      push(
        "success",
        `BYOK ${result.byok_allowed ? "enabled" : "disabled"} for '${result.slug}'.` +
          (result.byok_allowed
            ? " The BYOK option now appears in their Admin Console."
            : " The BYOK option is now HIDDEN from their Admin Console."),
      );
      await reloadByok();
    } catch (cause) {
      push("error", cause instanceof ApiError ? cause.message : "BYOK policy update failed.");
    } finally {
      setByokBusy(null);
    }
  }

  if (error) {
    return (
      <Card>
        <CardHeader
          title="Model Providers"
          description="Your AI APIs: their models are available to every organization."
        />
        <ErrorState
          error={error}
          onRetry={() => router.refresh()}
          context="GET /api/admin/model-providers"
        />
      </Card>
    );
  }

  const activeCount = providers.filter((p) => p.status === "active").length;
  const availableTotal = providers.reduce((acc, p) => acc + p.available_models, 0);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Model Providers"
          description={`Register each AI API once from the ${CATALOG_AGENT} catalog — any provider ${CATALOG_AGENT} integrates with, plus Huawei Cloud MaaS. Its models are available to every organization (each one approves the models it wants) and sync automatically every hour: new models appear, retired ones disappear. Prices, cache and time-of-day rates included, are pulled from what each vendor publishes. Keys are stored encrypted and never shown again.`}
          actions={
            <Button variant="primary" size="sm" onClick={openCreate}>
              <IconPlus size={13} /> Add provider
            </Button>
          }
        />
        {providers.length === 0 ? (
          <EmptyState
            icon={<IconModels size={18} />}
            title="No providers yet"
            description="Add your first AI API. Its models are fetched at once and every organization can approve them in Model Access."
            action={
              <Button variant="primary" size="sm" onClick={openCreate}>
                <IconPlus size={13} /> Add provider
              </Button>
            }
          />
        ) : (
          <CardBody>
            <p className="mb-4 text-xs text-muted">
              {activeCount} active provider{activeCount === 1 ? "" : "s"} · {availableTotal} model
              {availableTotal === 1 ? "" : "s"} available to every organization. Prices are at
              cost; each organization pays its margin on top.
            </p>
            <div className="grid gap-4 lg:grid-cols-2">
              {providers.map((p) => (
                <ProviderCard
                  key={p.id}
                  provider={p}
                  presetLabel={presetLabel(p.preset)}
                  busy={busy}
                  onModels={() => openDetail(p.id)}
                  onSync={() => syncNow(p)}
                  onEdit={() => openEdit(p)}
                  onToggleStatus={() => setStatusFor(p)}
                  onDelete={() => setDeleteFor(p)}
                />
              ))}
            </div>
          </CardBody>
        )}
      </Card>

      {/* === Published prices (D-048-11) === */}
      {priceSources.length ? (
        <PriceSourcesCard sources={priceSources} busy={pricesBusy} onRefresh={refreshPrices} />
      ) : null}

      {/* === BYOK gating per client (spec 043; off by default since spec 050, D-050-01) === */}
      <Card>
        <CardHeader
          title="BYOK gating per client"
          description="Bring Your Own Key (BYOK) is off for every client by default: their organizations use the platform's models. Enable it only for a client that must bring its own model keys — the BYOK option then appears in its Admin Console. While it is off, the option is completely hidden — not grayed out, not locked: it does not exist."
        />
        {byokPolicy.length === 0 ? (
          <EmptyState
            title="No clients to gate"
            description="Active tenants will appear here once provisioned."
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Client</Th>
                <Th>Slug</Th>
                <Th>Status</Th>
                <Th>BYOK</Th>
                <Th className="w-32" />
              </tr>
            </thead>
            <tbody>
              {byokPolicy.map((t) => (
                <tr key={t.tenant_id} className="hover:bg-surface-alt/50">
                  <Td className="font-medium">{t.name}</Td>
                  <Td className="font-mono text-[11px] text-muted">{t.slug}</Td>
                  <Td>
                    <Badge tone={t.status === "active" ? "success" : "neutral"}>{t.status}</Badge>
                  </Td>
                  <Td>
                    <Badge tone={t.byok_allowed ? "success" : "danger"}>
                      {t.byok_allowed ? "Allowed" : "Hidden"}
                    </Badge>
                  </Td>
                  <Td>
                    <Button
                      variant={t.byok_allowed ? "danger" : "primary"}
                      size="sm"
                      loading={byokBusy === t.tenant_id}
                      disabled={byokBusy !== null}
                      onClick={() => toggleByok(t.tenant_id, t.byok_allowed)}
                    >
                      {t.byok_allowed ? "Disable BYOK" : "Enable BYOK"}
                    </Button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      {/* === Add / edit (spec 049: pick from the catalog, then the form) === */}
      <Dialog
        open={formOpen !== null}
        onClose={() => setFormOpen(null)}
        width="max-w-2xl"
        title={formOpen === "edit" ? `Edit ${editing?.label ?? ""}` : "Add provider"}
        description={
          formOpen === "edit"
            ? "Changing the endpoint or the key tests the new connection first; if it does not work, nothing is saved. Routes are rebuilt without interrupting chats."
            : picking
              ? `Choose the AI API to register: any provider ${CATALOG_AGENT} integrates with, plus Huawei Cloud MaaS.`
              : "Test the connection, then save: the models are fetched at once, priced from what the vendor publishes, and become available to every organization."
        }
        footer={
          picking ? (
            <Button variant="ghost" size="sm" onClick={() => setFormOpen(null)}>
              Cancel
            </Button>
          ) : (
            <>
              <Button
                variant="secondary"
                size="sm"
                loading={testing}
                disabled={saving || !canTest}
                onClick={testConnection}
              >
                Test connection
              </Button>
              <span className="flex-1" />
              <Button variant="ghost" size="sm" onClick={() => setFormOpen(null)}>
                Cancel
              </Button>
              <Button variant="primary" size="sm" loading={saving} onClick={save}>
                {formOpen === "edit" ? "Save changes" : "Save provider"}
              </Button>
            </>
          )
        }
      >
        {picking ? (
          <ProviderPicker
            presets={catalog}
            hermesCatalog={hermesCatalog}
            selectedId={form.preset}
            query={query}
            onQuery={setQuery}
            onPick={pickPreset}
          />
        ) : (
          <div className="-mx-2 max-h-[62vh] space-y-4 overflow-y-auto px-2 py-1">
            {selected ? (
              <PresetSummary
                preset={selected}
                onChange={formOpen === "create" && catalog.length > 1 ? backToPicker : undefined}
              />
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Display name" htmlFor="mp-display" hint="What the consoles show.">
                <Input
                  id="mp-display"
                  value={form.displayName}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      displayName: e.target.value,
                      name: f.nameTouched ? f.name : slugify(e.target.value),
                    }))
                  }
                  placeholder="Huawei Cloud MaaS"
                />
              </Field>
              <Field
                label="Name"
                htmlFor="mp-name"
                hint={
                  formOpen === "edit"
                    ? "The name cannot change."
                    : "Unique id; prefixes a model only if two providers publish the same one."
                }
                error={nameTaken ? "A provider with this name already exists — choose another one." : null}
              >
                <Input
                  id="mp-name"
                  value={form.name}
                  disabled={formOpen === "edit"}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, name: e.target.value.toLowerCase(), nameTouched: true }))
                  }
                  className="font-mono text-xs"
                  placeholder="huawei-cloud-maas"
                />
              </Field>
            </div>
            <Field
              label={formOpen === "create" && selected && !selected.base_url ? "Base URL (required)" : "Base URL"}
              htmlFor="mp-url"
              hint={
                formOpen === "create" && selected?.base_url
                  ? urlEditable
                    ? "The provider's published endpoint; change it for another region or deployment."
                    : "The provider's published endpoint (read-only)."
                  : anthropic
                    ? "Root of the Anthropic Messages API (the gateway calls /v1/messages)."
                    : "OpenAI-compatible endpoint, usually ending in /v1."
              }
            >
              <Input
                id="mp-url"
                value={form.baseUrl}
                readOnly={!urlEditable}
                aria-required={formOpen === "create" && selected !== null && !selected.base_url}
                onChange={(e) => {
                  setForm((f) => ({ ...f, baseUrl: e.target.value }));
                  setTestResult(null);
                }}
                placeholder={anthropic ? "https://host/anthropic" : "https://host/v1"}
                className="font-mono text-xs read-only:bg-surface-alt read-only:text-muted"
              />
            </Field>
            <Field
              label={formOpen === "edit" ? "New API key (optional)" : "API key"}
              htmlFor="mp-key"
              hint={
                formOpen === "edit"
                  ? "Leave empty to keep the current key. A new key is tested before it is saved."
                  : "Stored encrypted; used only by the server."
              }
            >
              <Input
                id="mp-key"
                type="password"
                value={form.apiKey}
                onChange={(e) => {
                  setForm((f) => ({ ...f, apiKey: e.target.value }));
                  setTestResult(null);
                }}
                autoComplete="new-password"
              />
            </Field>
            <div>
              <p className="mb-1.5 text-xs font-medium text-foreground">
                Fallback prices (optional, USD per million tokens)
              </p>
              <p className="mb-2 text-xs text-muted">
                Prices are pulled automatically from what the vendor publishes. These apply only
                to models nobody publishes a price for; leave them empty and those models show
                “No price” (billed at no cost) until a price is published.
              </p>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Input" htmlFor="mp-in" hint={priceHint(form.inputUsd)}>
                  <Input
                    id="mp-in"
                    value={form.inputUsd}
                    onChange={(e) => setForm((f) => ({ ...f, inputUsd: e.target.value }))}
                    inputMode="decimal"
                    placeholder="0.30"
                  />
                </Field>
                <Field label="Output" htmlFor="mp-out" hint={priceHint(form.outputUsd)}>
                  <Input
                    id="mp-out"
                    value={form.outputUsd}
                    onChange={(e) => setForm((f) => ({ ...f, outputUsd: e.target.value }))}
                    inputMode="decimal"
                    placeholder="1.20"
                  />
                </Field>
              </div>
            </div>

            {testResult ? (
              <div
                role="status"
                className={`rounded-lg border p-3 text-xs ${
                  testResult.ok
                    ? "border-success/20 bg-success-soft/50"
                    : "border-danger/20 bg-danger-soft/50"
                }`}
              >
                {testResult.ok ? (
                  <div className="space-y-1">
                    <p className="font-medium text-success">
                      Connected — {testResult.count} model{testResult.count === 1 ? "" : "s"} found (
                      {testResult.latency_ms} ms)
                    </p>
                    {testResult.models?.length ? (
                      <p className="max-h-24 overflow-y-auto break-words font-mono text-[10px] text-muted">
                        {testResult.models.slice(0, 20).join(", ")}
                        {testResult.models.length > 20
                          ? ` … +${testResult.models.length - 20} more`
                          : ""}
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <p className="font-medium text-danger">
                    {testResult.error}
                    {testResult.latency_ms ? ` (${testResult.latency_ms} ms)` : ""}
                  </p>
                )}
              </div>
            ) : null}
            {formError ? (
              <p role="alert" className="text-xs text-danger">
                {formError}
              </p>
            ) : null}
          </div>
        )}
      </Dialog>

      {/* === Models of a provider === */}
      <Dialog
        open={detail !== null}
        onClose={() => setDetail(null)}
        width="max-w-6xl"
        title={`${detail?.label ?? ""} — models`}
        description={
          detail
            ? `${detail.base_url} · prices per 1M tokens at cost; each organization pays its margin on top.`
            : ""
        }
        footer={
          <>
            {detail && detail.status === "active" ? (
              <Button
                variant="secondary"
                size="sm"
                loading={busy === `sync-${detail.id}`}
                disabled={busy !== null}
                onClick={() => {
                  const p = providers.find((x) => x.id === detail.id);
                  if (p) void syncNow(p);
                }}
              >
                <IconRefresh size={13} /> Sync now
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" onClick={() => setDetail(null)}>
              Close
            </Button>
          </>
        }
      >
        {detail?.models.length ? (
          <div className="max-h-[65vh] overflow-y-auto">
            <Table>
              <thead>
                <tr>
                  <Th>Model</Th>
                  <Th>Status</Th>
                  <Th>Input</Th>
                  <Th>Output</Th>
                  <Th>Cache read</Th>
                  <Th>Cache write</Th>
                  <Th>Pricing</Th>
                  <Th>Orgs</Th>
                  <Th>Last seen</Th>
                </tr>
              </thead>
              <tbody>
                {detail.models.map((m, index) => {
                  // Spec 049 (D-049-05): time-of-day / context-tier schedule.
                  const schedule = priceScheduleOf(m.price_schedule);
                  const rowId = `${scheduleIdBase}-schedule-${index}`;
                  const scheduleOpen = openSchedules.has(m.model_name);
                  return (
                    <Fragment key={m.model_name}>
                      <tr className="hover:bg-surface-alt/50">
                        <Td>
                          <p className="font-mono text-xs font-medium">{m.model_name}</p>
                          {m.upstream_model_id !== m.model_name ? (
                            <p className="font-mono text-[10px] text-muted">
                              upstream: {m.upstream_model_id}
                            </p>
                          ) : null}
                        </Td>
                        <Td>
                          <Badge tone={m.status === "available" ? "success" : "neutral"}>
                            {m.status === "available" ? "Available" : "Retired"}
                          </Badge>
                        </Td>
                        <Td className="text-xs">
                          <PerMillion cents={m.input_price_cents_per_m} creditsPerUsd={creditsPerUsd} />
                        </Td>
                        <Td className="text-xs">
                          <PerMillion cents={m.output_price_cents_per_m} creditsPerUsd={creditsPerUsd} />
                        </Td>
                        <Td className="text-xs">
                          <PerMillion
                            cents={m.cache_read_price_cents_per_m}
                            creditsPerUsd={creditsPerUsd}
                            missing="dash"
                          />
                        </Td>
                        <Td className="text-xs">
                          <PerMillion
                            cents={m.cache_write_price_cents_per_m ?? null}
                            creditsPerUsd={creditsPerUsd}
                            missing="dash"
                          />
                        </Td>
                        <Td className="text-xs">
                          <div className="flex flex-col items-start gap-1">
                            <span className="text-muted">
                              {m.price_source
                                ? (PRICE_SOURCE_LABEL[m.price_source] ?? m.price_source)
                                : "—"}
                            </span>
                            {schedule ? (
                              <PriceScheduleToggle
                                schedule={schedule}
                                modelLabel={m.model_name}
                                open={scheduleOpen}
                                controls={rowId}
                                onToggle={() =>
                                  setOpenSchedules((previous) => {
                                    const next = new Set(previous);
                                    if (next.has(m.model_name)) next.delete(m.model_name);
                                    else next.add(m.model_name);
                                    return next;
                                  })
                                }
                              />
                            ) : null}
                          </div>
                        </Td>
                        <Td className="text-xs tabular-nums">{m.organizations}</Td>
                        <Td className="text-xs text-muted">
                          <TimeAgo iso={m.last_seen_at} />
                        </Td>
                      </tr>
                      {schedule ? (
                        <PriceScheduleRow
                          id={rowId}
                          colSpan={9}
                          schedule={schedule}
                          modelLabel={m.model_name}
                          open={scheduleOpen}
                          creditsPerUsd={creditsPerUsd}
                        />
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </Table>
          </div>
        ) : (
          <EmptyState
            icon={<IconModels size={18} />}
            title="No models yet"
            description={
              detail?.last_sync_error
                ? `The last sync failed: ${detail.last_sync_error}`
                : "Run Sync now to fetch the models this API serves."
            }
          />
        )}
      </Dialog>

      {/* === Suspend / reactivate === */}
      <ConfirmDialog
        open={statusFor !== null}
        onClose={() => setStatusFor(null)}
        onConfirm={toggleStatus}
        loading={busy === `status-${statusFor?.id}`}
        danger={statusFor?.status === "active"}
        title={
          statusFor?.status === "active"
            ? `Suspend ${statusFor?.label ?? ""}?`
            : `Reactivate ${statusFor?.label ?? ""}?`
        }
        message={
          statusFor?.status === "active"
            ? "Its models stop working for every organization right away and its gateway routes are removed. Approvals are kept: reactivating restores them."
            : "Its models are fetched again and come back for the organizations that approved them."
        }
        confirmLabel={statusFor?.status === "active" ? "Suspend" : "Reactivate"}
      />

      {/* === Delete === */}
      <ConfirmDialog
        open={deleteFor !== null}
        onClose={() => setDeleteFor(null)}
        onConfirm={remove}
        loading={busy === `delete-${deleteFor?.id}`}
        title={`Delete ${deleteFor?.label ?? ""}?`}
        message="Its models are retired for every organization and its encrypted key is deleted. Approvals and usage history are kept; adding the same API again restores them."
        confirmLabel="Delete provider"
        requireText={deleteFor?.name}
        requireLabel={`Type ${deleteFor?.name ?? ""} to confirm`}
      />
    </div>
  );
}
