"use client";

/**
 * Model Providers (spec 048): the platform's AI APIs.
 *
 * - Add a provider with a preset (Huawei Cloud MaaS, OpenAI, DeepSeek or any
 *   OpenAI-compatible endpoint), test the connection BEFORE saving, save: the
 *   key is stored encrypted and the models are fetched at once.
 * - Its models are available to EVERY organization (each approves the ones it
 *   wants) and sync automatically every hour; "Sync now" forces it.
 * - Edit (display name, endpoint, key rotation, default prices), suspend /
 *   reactivate, delete (typed confirmation).
 * - Every price in USD and AI Credits (D-047-09), at cost: each organization
 *   pays its margin on top. Prices are pulled automatically from what each
 *   vendor publishes (D-048-11): Huawei's MaaS billing page, the LiteLLM
 *   price catalog for OpenAI / DeepSeek; "Refresh prices" forces it.
 * - BYOK gating per client (spec 043) stays below.
 *
 * Every mutation goes through the BFF proxy (the operator token lives
 * server-side, D-PC-02). The API key is never displayed again.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api-client";
import type {
  ByokPolicyEntry,
  ModelProviderDetail,
  ModelProviderItem,
  ModelProviderListResponse,
  ModelProviderSyncResult,
  PriceRefreshResult,
  PriceSourceStatus,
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
  Select,
  Table,
  Td,
  Th,
  useToast,
} from "@/components/ui";
import { IconAlert, IconModels, IconPlus, IconRefresh } from "@/components/icons";
import { centsToCredits, credits } from "@/lib/format";
import { TimeAgo } from "@/components/local-time";

// --- presets -------------------------------------------------------------------

interface Preset {
  key: string;
  label: string;
  name: string;
  baseUrl: string;
  hint: string;
}

const PRESETS: Preset[] = [
  {
    key: "huawei-maas",
    label: "Huawei Cloud MaaS",
    name: "huawei-cloud-maas",
    baseUrl: "https://api-ap-southeast-1.modelarts-maas.com/openai/v1",
    hint: "ModelArts Studio (MaaS) endpoint of your region. Only the models your MaaS account can call are listed; prices come from Huawei's official MaaS billing page.",
  },
  {
    key: "openai",
    label: "OpenAI",
    name: "openai",
    baseUrl: "https://api.openai.com/v1",
    hint: "Chat models only (embeddings, images and audio are not published). Prices come from the LiteLLM price catalog.",
  },
  {
    key: "deepseek",
    label: "DeepSeek",
    name: "deepseek",
    baseUrl: "https://api.deepseek.com/v1",
    hint: "DeepSeek's OpenAI-compatible API. Prices come from the LiteLLM price catalog.",
  },
  {
    key: "openai-compatible",
    label: "Other (OpenAI-compatible)",
    name: "",
    baseUrl: "",
    hint: "Any endpoint that serves GET /models and /chat/completions like OpenAI. OpenAI models are priced from the LiteLLM price catalog; set fallback prices for the rest.",
  },
];

const PRESET_LABEL: Record<string, string> = Object.fromEntries(
  PRESETS.map((p) => [p.key, p.label]),
);

/** Where a catalog price came from (D-048-11). */
const PRICE_SOURCE_LABEL: Record<string, string> = {
  huawei: "Huawei billing page",
  litellm: "LiteLLM price catalog",
  default: "Provider fallback",
  catalog: "Last known price",
};

const SOURCE_NAME: Record<string, string> = {
  huawei: "Huawei Cloud MaaS billing page",
  litellm: "LiteLLM price catalog",
};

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
        description="Model prices are pulled automatically from what each vendor publishes — nobody types them. Huawei Cloud MaaS: its official billing page (Huawei has no pricing API). OpenAI, DeepSeek and others: the LiteLLM price catalog. Checked every 24 hours; when a vendor changes a price, the catalog and the gateway are re-priced."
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
                        : `Not available: ${s.error}. Bundled prices are in use.`}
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

const USD_PRECISE = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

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

/** "$1.40" (USD per million tokens) from US cents per million. */
function usdPerM(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "—";
  return USD_PRECISE.format(cents / 100);
}

/** Price per million in both units (D-047-09): USD on top, AI Credits below. */
function PerMillion({
  cents,
  creditsPerUsd,
}: {
  cents: number | null | undefined;
  creditsPerUsd: number | null;
}) {
  if (cents === null || cents === undefined) {
    return <Badge tone="warning">No price</Badge>;
  }
  return (
    <span className="inline-flex flex-col tabular-nums">
      <span className="text-foreground">{usdPerM(cents)} / M</span>
      <span className="text-[11px] text-muted">
        {credits(centsToCredits(cents, creditsPerUsd))} / M
      </span>
    </span>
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
  busy,
  onModels,
  onSync,
  onEdit,
  onToggleStatus,
  onDelete,
}: {
  provider: ModelProviderItem;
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
              {provider.preset ? ` · ${PRESET_LABEL[provider.preset] ?? provider.preset}` : ""}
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

const EMPTY_FORM: FormState = {
  preset: "huawei-maas",
  displayName: PRESETS[0].label,
  name: PRESETS[0].name,
  nameTouched: false,
  baseUrl: PRESETS[0].baseUrl,
  apiKey: "",
  inputUsd: "",
  outputUsd: "",
};

export function ProvidersClient({
  initialProviders,
  initialPriceSources,
  byokPolicy: initialByokPolicy,
  creditsPerUsd,
  error,
}: {
  initialProviders: ModelProviderItem[];
  /** Spec 048 (D-048-11): status of the native price sources. */
  initialPriceSources: PriceSourceStatus[];
  byokPolicy: ByokPolicyEntry[];
  /** Spec 047: platform AI Credits rate (every price in USD and AI Credits). */
  creditsPerUsd: number | null;
  error: { status: number; reason: string; message: string } | null;
}) {
  const router = useRouter();
  const { push } = useToast();
  const [providers, setProviders] = useState(initialProviders);
  const [priceSources, setPriceSources] = useState(initialPriceSources);
  const [pricesBusy, setPricesBusy] = useState(false);
  const [byokPolicy, setByokPolicy] = useState(initialByokPolicy);
  const [busy, setBusy] = useState<string | null>(null);
  const [byokBusy, setByokBusy] = useState<string | null>(null);

  // add / edit
  const [formOpen, setFormOpen] = useState<"create" | "edit" | null>(null);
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

  const preset = PRESETS.find((p) => p.key === form.preset) ?? PRESETS[PRESETS.length - 1];

  async function reload() {
    try {
      const list = await api<ModelProviderListResponse>("/api/admin/model-providers");
      setProviders(list.providers);
      setPriceSources(list.price_sources ?? []);
    } catch (cause) {
      push("error", cause instanceof ApiError ? cause.message : "Reload failed.");
    }
  }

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
    setForm(EMPTY_FORM);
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
    setFormError(null);
    setTestResult(null);
    setFormOpen("edit");
  }

  function applyPreset(key: string) {
    const next = PRESETS.find((p) => p.key === key) ?? PRESETS[PRESETS.length - 1];
    setForm((f) => ({
      ...f,
      preset: next.key,
      displayName: next.key === "openai-compatible" ? f.displayName : next.label,
      name: f.nameTouched ? f.name : next.name || slugify(f.displayName),
      baseUrl: next.baseUrl || (next.key === "openai-compatible" ? "" : f.baseUrl),
    }));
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
              body: { base_url: form.baseUrl, api_key: form.apiKey },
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
      if (!NAME_RE.test(form.name)) {
        setFormError("Name: lowercase letters, digits and dashes (e.g. huawei-cloud-maas).");
        return;
      }
      if (!form.baseUrl.trim() || !form.apiKey.trim()) {
        setFormError("Base URL and API key are required.");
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
            base_url: form.baseUrl.trim(),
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
            .map(([key, v]) => `${SOURCE_NAME[key] ?? key}: ${v.error ?? "failed"}`)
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
          description="Register each AI API once — Huawei Cloud MaaS, OpenAI, DeepSeek or any OpenAI-compatible endpoint. Its models are available to every organization (each one approves the models it wants) and sync automatically every hour: new models appear, retired ones disappear. Prices are pulled from what each vendor publishes. Keys are stored encrypted and never shown again."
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

      {/* === BYOK gating per client (spec 043) === */}
      <Card>
        <CardHeader
          title="BYOK gating per client"
          description="Control which clients can use Bring Your Own Key (BYOK). When disabled for a client, the BYOK option is completely hidden from their Admin Console — not grayed out, not locked: it does not exist."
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

      {/* === Add / edit === */}
      <Dialog
        open={formOpen !== null}
        onClose={() => setFormOpen(null)}
        width="max-w-xl"
        title={formOpen === "edit" ? `Edit ${editing?.label ?? ""}` : "Add provider"}
        description={
          formOpen === "edit"
            ? "Changing the endpoint or the key tests the new connection first; if it does not work, nothing is saved. Routes are rebuilt without interrupting chats."
            : "Test the connection, then save: the models are fetched at once, priced from what the vendor publishes, and become available to every organization."
        }
        footer={
          <>
            <Button
              variant="secondary"
              size="sm"
              loading={testing}
              disabled={
                saving ||
                !form.baseUrl.trim() ||
                (formOpen === "create" && !form.apiKey.trim())
              }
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
        }
      >
        <div className="space-y-4">
          {formOpen === "create" ? (
            <Field label="Provider" htmlFor="mp-preset" hint={preset.hint}>
              <Select
                id="mp-preset"
                value={form.preset}
                onChange={(e) => applyPreset(e.target.value)}
              >
                {PRESETS.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </Field>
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
          <Field label="Base URL" htmlFor="mp-url" hint="OpenAI-compatible endpoint, usually ending in /v1.">
            <Input
              id="mp-url"
              value={form.baseUrl}
              onChange={(e) => {
                setForm((f) => ({ ...f, baseUrl: e.target.value }));
                setTestResult(null);
              }}
              placeholder="https://host/v1"
              className="font-mono text-xs"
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
      </Dialog>

      {/* === Models of a provider === */}
      <Dialog
        open={detail !== null}
        onClose={() => setDetail(null)}
        width="max-w-4xl"
        title={`${detail?.label ?? ""} — models`}
        description={
          detail
            ? `${detail.base_url} · prices at cost; each organization pays its margin on top.`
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
          <div className="max-h-[60vh] overflow-y-auto">
            <Table>
              <thead>
                <tr>
                  <Th>Model</Th>
                  <Th>Status</Th>
                  <Th>Input</Th>
                  <Th>Output</Th>
                  <Th>Cache hit</Th>
                  <Th>Price source</Th>
                  <Th>Orgs</Th>
                  <Th>Last seen</Th>
                </tr>
              </thead>
              <tbody>
                {detail.models.map((m) => (
                  <tr key={m.model_name} className="hover:bg-surface-alt/50">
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
                      {m.cache_read_price_cents_per_m !== null ? (
                        <PerMillion
                          cents={m.cache_read_price_cents_per_m}
                          creditsPerUsd={creditsPerUsd}
                        />
                      ) : (
                        <span className="text-faint">—</span>
                      )}
                    </Td>
                    <Td className="text-xs text-muted">
                      {m.price_source ? PRICE_SOURCE_LABEL[m.price_source] ?? m.price_source : "—"}
                    </Td>
                    <Td className="text-xs tabular-nums">{m.organizations}</Td>
                    <Td className="text-xs text-muted">
                      <TimeAgo iso={m.last_seen_at} />
                    </Td>
                  </tr>
                ))}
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
