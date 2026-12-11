"use client";

/**
 * Models — proveedores de IA + catálogo (spec 048).
 *
 * Los modelos de la plataforma (filas `source = 'central'`) vienen de los
 * proveedores que el proveedor del SaaS registra en su Provider Console: se
 * sincronizan solos cada hora y sus precios salen de las tarifas publicadas
 * por cada vendor. La organización no refresca ese catálogo ni sincroniza
 * precios — solo aprueba modelos (Model access, en esta misma página) y, si
 * su plan lo permite, añade proveedores propios (BYOK, endpoints
 * OpenAI-compatible). El único refresco que puede pedir es el de esas
 * conexiones: POST /api/models/catalog/refresh (spec 048 D-048-05).
 * Los modelos retirados (status ≠ available) se ocultan por defecto y se
 * muestran en gris con "Show retired"; el estado crudo nunca se muestra.
 * Todo precio va en AI Credits por millón de tokens (spec 047).
 * Spec 049: cache read y cache write (D-049-04) y, si el vendor cobra por
 * franja horaria o por tramo de contexto, el desglose de `price_schedule`
 * (D-049-05) con la hora del vendor, la hora local y la franja vigente —
 * calculadas solo en el navegador (price-schedule.tsx).
 */
import { Fragment, useState } from "react";
import { api, ApiError } from "@/lib/api-client";
import { creditsNumber } from "@/lib/format";
import type { ModelPricingExtras } from "@/lib/types";
import { useApi } from "@/hooks/use-api";
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Select,
  Skeleton,
  Table,
  TableSkeleton,
  Td,
  Th,
  useToast,
} from "@/components/ui";
import { IconClock, IconModels, IconPlus, IconRefresh } from "@/components/icons";
import {
  isRetired,
  notifyModelsChanged,
  providerLabel,
  uniqueProviderLabels,
  useModelsChanged,
} from "./models-page";
import {
  PriceScheduleRow,
  PriceScheduleToggle,
  priceScheduleOf,
  useExpandedRows,
} from "./price-schedule";

/** GET /api/models row. Spec 049 adds cache write + the price schedule
 *  (optional: an older API omits them). */
interface ModelRow extends ModelPricingExtras {
  model_name: string;
  display_name: string;
  provider: string;
  context_tokens: number | null;
  max_output_tokens: number | null;
  input_price_credits_per_m: number | null;
  output_price_credits_per_m: number | null;
  cache_read_price_credits_per_m: number | null;
  status: string;
  source: string;
}

interface ModelList { models: ModelRow[] }
interface ConnectionRow {
  id: string;
  name: string;
  kind: string;
  metadata: Record<string, unknown>;
  status: string;
}
interface ConnectionList { connections: ConnectionRow[] }

/** POST /api/models/catalog/refresh with a connection_id
 *  (discovery.refresh_connection). `stale` = models newly retired. */
interface ConnectionRefresh {
  discovered?: number;
  stale?: number;
  models?: string[];
  error?: string;
}

/** POST /api/models/catalog/refresh without connection_id
 *  (discovery.refresh_tenant): the organization's own connections, plus the
 *  read-only status of the platform catalog, which syncs by itself. */
interface ConnectionsRefresh {
  central?: {
    scope: "platform";
    available: number;
    last_synced_at: string | null;
    automatic: boolean;
  };
  connections?: Record<string, ConnectionRefresh>;
}

const PROVIDER_PRESETS = [
  { key: "openai", label: "OpenAI", base_url: "https://api.openai.com/v1" },
  { key: "anthropic", label: "Anthropic", base_url: "https://api.anthropic.com/v1" },
  { key: "huawei_maas", label: "Huawei Cloud MaaS", base_url: "https://api.modelarts-maas.com/v1" },
  { key: "openrouter", label: "OpenRouter", base_url: "https://openrouter.ai/api/v1" },
  { key: "groq", label: "Groq", base_url: "https://api.groq.com/openai/v1" },
  { key: "deepseek", label: "DeepSeek", base_url: "https://api.deepseek.com/v1" },
  { key: "custom", label: "Other (OpenAI-compatible)", base_url: "" },
];

/** Context window (model capacity, not consumption) → "128K" / "1M". */
function fmtContext(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${Math.round(n / 1_000_000)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

function plural(n: number, word: string): string {
  return `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
}

function capitalize(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

export function ModelsOverviewPage() {
  const models = useApi<ModelList>("/api/models");
  const access = useApi<{ byok_allowed: boolean }>("/api/models/access");
  const connections = useApi<ConnectionList>("/api/vault/connections");
  const { push } = useToast();
  // Spec 050 (D-050-01): BYOK is off unless the API says otherwise — also
  // while loading; a BYOK-off organization sees no BYOK control or wording
  // (D-043-03).
  const byokAllowed = access.data?.byok_allowed === true;
  const [providerOpen, setProviderOpen] = useState(false);
  const [providerKind, setProviderKind] = useState("openai");
  const [providerName, setProviderName] = useState("");
  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  // Refresco BYOK en curso: "all" (todas las conexiones) o el id de una.
  const [refreshing, setRefreshing] = useState<string | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  // Spec 049: filas con el desglose de precios abierto.
  const schedules = useExpandedRows();

  // Model access (models-page) avisa al refrescar una conexión, y esta
  // tarjeta a ella al añadir o refrescar: las dos se re-sincronizan.
  useModelsChanged(models.refetch);
  useModelsChanged(connections.refetch);

  const allModels = models.data?.models ?? [];
  const availableModels = allModels.filter((m) => !isRetired(m.status));
  const retiredModels = allModels.filter((m) => isRetired(m.status));
  // Disponibles primero; los retirados al final y solo si se piden.
  const visibleModels = showRetired ? [...availableModels, ...retiredModels] : availableModels;

  // Spec 048: modelos de la plataforma = filas source='central'. La tarjeta
  // nombra sus proveedores con la etiqueta de las filas ("Huawei Cloud
  // MaaS"), nunca una clave interna.
  const platformRows = allModels.filter((m) => m.source === "central");
  const platformAvailable = platformRows.filter((m) => !isRetired(m.status));
  const platformLabels = uniqueProviderLabels(
    (platformAvailable.length > 0 ? platformAvailable : platformRows).map((m) => m.provider),
  );

  // The API already drops them when BYOK is off (D-043-03); the flag is checked too.
  const llmConnections = byokAllowed
    ? (connections.data?.connections ?? []).filter((c) => c.kind === "llm")
    : [];
  const activeConnections = llmConnections.filter((c) => c.status === "active");

  async function addProvider() {
    if (!providerName.trim() || !baseUrl.trim() || !apiKey.trim()) {
      push("error", "Name, base URL and API key are required.");
      return;
    }
    setSaving(true);
    try {
      const created = await api<{ id: string }>("/api/vault/connections", {
        method: "POST",
        body: {
          name: providerName,
          kind: "llm",
          metadata: {
            base_url: baseUrl,
            input_price_credits_per_m: 0,
            output_price_credits_per_m: 0,
          },
          secret_value: apiKey,
        },
      });
      try {
        const refreshed = await api<ConnectionRefresh>("/api/models/catalog/refresh", {
          method: "POST",
          body: { connection_id: created.id },
        });
        const count = refreshed.discovered ?? refreshed.models?.length ?? 0;
        push("success", count > 0
          ? `Provider added — ${plural(count, "model")} found and added to the catalog.`
          : "Provider added, but it returned no models yet. Check the base URL and the API key.");
      } catch (refreshErr) {
        push("error", refreshErr instanceof ApiError
          ? `Provider saved, but fetching its models failed: ${refreshErr.message}`
          : "Provider saved, but its models could not be fetched right now.");
      }
      setProviderOpen(false);
      setProviderName("");
      setApiKey("");
      notifyModelsChanged();
    } catch (cause) {
      push("error", cause instanceof ApiError ? cause.message : "Could not add the provider.");
    } finally {
      setSaving(false);
    }
  }

  /** Refresh one of the organization's own connections (real GET /models). */
  async function refreshConnection(connectionId: string, name: string) {
    setRefreshing(connectionId);
    try {
      const refreshed = await api<ConnectionRefresh>("/api/models/catalog/refresh", {
        method: "POST",
        body: { connection_id: connectionId },
      });
      const count = refreshed.discovered ?? refreshed.models?.length ?? 0;
      const retired = refreshed.stale ?? 0;
      push(
        "success",
        `${name}: ${plural(count, "model")} found` +
          (retired > 0 ? `, ${retired.toLocaleString("en-US")} retired.` : "."),
      );
      notifyModelsChanged();
    } catch (cause) {
      push("error", cause instanceof ApiError ? cause.message : `Could not refresh ${name}.`);
    } finally {
      setRefreshing(null);
    }
  }

  /** Refresh every active connection of the organization (spec 048
   *  D-048-05). The platform catalog is not refreshed from here — the API
   *  only reports its status (`central`): it syncs by itself every hour. */
  async function refreshConnections() {
    setRefreshing("all");
    try {
      const r = await api<ConnectionsRefresh>("/api/models/catalog/refresh", {
        method: "POST",
        body: {},
      });
      const results = Object.values(r.connections ?? {});
      const ok = results.filter((c) => c.error === undefined);
      const unreachable = results.length - ok.length;
      const found = ok.reduce((acc, c) => acc + (c.discovered ?? 0), 0);
      const retired = ok.reduce((acc, c) => acc + (c.stale ?? 0), 0);
      const platform = r.central
        ? ` ${plural(r.central.available, "platform model")} available — platform models sync automatically.`
        : "";
      if (results.length === 0) {
        push("success", `You have no active connections to refresh.${platform}`);
      } else {
        push(
          ok.length === 0 ? "error" : "success",
          `Refreshed ${plural(ok.length, "connection")}: ${plural(found, "model")} found` +
            (retired > 0 ? `, ${retired.toLocaleString("en-US")} retired` : "") +
            (unreachable > 0 ? `; ${unreachable.toLocaleString("en-US")} unreachable` : "") +
            `.${platform}`,
        );
      }
      notifyModelsChanged();
    } catch (cause) {
      push("error", cause instanceof ApiError ? cause.message : "Could not refresh your connections.");
    } finally {
      setRefreshing(null);
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="AI providers"
          description={
            byokAllowed
              ? "Platform models are managed by your platform provider. You can also add your own OpenAI-compatible providers."
              : "Platform models are managed by your platform provider."
          }
          actions={
            byokAllowed ? (
              <Button variant="primary" size="sm" onClick={() => setProviderOpen(true)}>
                <IconPlus size={13} /> Add provider
              </Button>
            ) : undefined
          }
        />
        <CardBody>
          <div className="grid gap-3 md:grid-cols-2">
            {models.loading ? (
              <Skeleton className="h-24 rounded-lg" />
            ) : (
              <div className="rounded-lg border border-border-subtle p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold">Platform models</p>
                  <Badge tone="success">Included in your plan</Badge>
                </div>
                {platformLabels.length > 0 ? (
                  <p className="mt-1 text-xs font-medium text-foreground">
                    {platformLabels.join(" · ")}
                  </p>
                ) : null}
                <p className="mt-1 flex items-center gap-1.5 text-xs text-muted">
                  <IconClock size={13} className="shrink-0" />
                  {platformRows.length > 0
                    ? `${plural(platformAvailable.length, "model")} available · synced automatically every hour.`
                    : "They appear here automatically once your platform provider publishes them."}
                </p>
              </div>
            )}
            {llmConnections.map((connection) => (
              <div key={connection.id} className="rounded-lg border border-border-subtle p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold">{connection.name}</p>
                  <Badge tone={connection.status === "active" ? "success" : "neutral"}>
                    {capitalize(connection.status)}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-muted">Your own provider (BYOK)</p>
                <p className="mt-0.5 break-all text-xs text-muted">
                  {String(connection.metadata.base_url ?? "OpenAI-compatible")}
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  className="mt-2"
                  loading={refreshing === connection.id}
                  disabled={refreshing !== null || connection.status !== "active"}
                  onClick={() => void refreshConnection(connection.id, connection.name)}
                >
                  <IconRefresh size={13} /> Refresh models
                </Button>
              </div>
            ))}
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Model catalog"
          description="Models available to your organization, with prices in AI Credits per million tokens. Who can use each one is set in Model access and in your policies."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex items-center gap-1.5 text-xs text-muted">
                <IconClock size={13} className="shrink-0" />
                Platform models sync automatically every hour.
              </span>
              {retiredModels.length > 0 ? (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-pressed={showRetired}
                  onClick={() => setShowRetired((shown) => !shown)}
                >
                  {showRetired ? "Hide retired" : `Show retired (${retiredModels.length})`}
                </Button>
              ) : null}
              {activeConnections.length > 0 ? (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={refreshing === "all"}
                  disabled={refreshing !== null}
                  onClick={() => void refreshConnections()}
                >
                  <IconRefresh size={13} /> Refresh my connections
                </Button>
              ) : null}
            </div>
          }
        />
        {models.loading ? (
          <TableSkeleton rows={6} cols={8} />
        ) : models.error ? (
          <ErrorState error={models.error} onRetry={models.refetch} context="GET /api/models" />
        ) : allModels.length === 0 ? (
          <EmptyState
            icon={<IconModels size={18} />}
            title="No models yet"
            description={
              byokAllowed
                ? "Platform models appear here automatically once your platform provider publishes them. You can also add your own provider."
                : "Platform models appear here automatically once your platform provider publishes them."
            }
          />
        ) : visibleModels.length === 0 ? (
          <EmptyState
            icon={<IconModels size={18} />}
            title="No models available right now"
            description={`Retired models are hidden (${retiredModels.length}). Use “Show retired” to see them.`}
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Model</Th>
                <Th>Provider</Th>
                <Th>Context</Th>
                <Th>Input (credits / M)</Th>
                <Th>Output (credits / M)</Th>
                <Th>Cache read (credits / M)</Th>
                <Th>Cache write (credits / M)</Th>
                <Th>Status</Th>
              </tr>
            </thead>
            <tbody>
              {visibleModels.map((model) => {
                const retired = isRetired(model.status);
                const rowKey = `${model.provider}-${model.model_name}`;
                const label = model.display_name || model.model_name;
                // Spec 049 (D-049-05): time-of-day / context-tier schedule.
                const schedule = priceScheduleOf(model);
                const open = schedules.isOpen(rowKey);
                return (
                  <Fragment key={rowKey}>
                    <tr className={`hover:bg-surface-alt/50 ${retired ? "opacity-60" : ""}`}>
                      <Td>
                        <p className="text-sm font-medium">{label}</p>
                        <p className="font-mono text-[11px] text-muted">{model.model_name}</p>
                        {schedule ? (
                          <PriceScheduleToggle
                            schedule={schedule}
                            modelLabel={label}
                            open={open}
                            controls={schedules.detailId(rowKey)}
                            onToggle={() => schedules.toggle(rowKey)}
                          />
                        ) : null}
                      </Td>
                      <Td className="text-xs">{providerLabel(model.provider)}</Td>
                      <Td className="text-xs">{fmtContext(model.context_tokens)}</Td>
                      <Td className="text-xs">{creditsNumber(model.input_price_credits_per_m)}</Td>
                      <Td className="text-xs">{creditsNumber(model.output_price_credits_per_m)}</Td>
                      <Td className="text-xs">{creditsNumber(model.cache_read_price_credits_per_m)}</Td>
                      <Td className="text-xs">
                        {creditsNumber(model.cache_write_price_credits_per_m ?? null)}
                      </Td>
                      <Td>
                        {retired ? (
                          <span title="Its provider no longer offers this model, so it can't be used.">
                            <Badge tone="neutral">Retired</Badge>
                          </span>
                        ) : (
                          <Badge tone="success">Available</Badge>
                        )}
                      </Td>
                    </tr>
                    {schedule ? (
                      <PriceScheduleRow
                        id={schedules.detailId(rowKey)}
                        colSpan={8}
                        schedule={schedule}
                        modelLabel={label}
                        open={open}
                        muted={retired}
                      />
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>

      <Dialog
        open={providerOpen}
        onClose={() => setProviderOpen(false)}
        title="Add AI provider"
        description="OpenAI-compatible endpoint. The API key is stored encrypted in the vault."
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setProviderOpen(false)}>Cancel</Button>
            <Button variant="primary" size="sm" loading={saving} onClick={() => void addProvider()}>Save provider</Button>
          </div>
        }
      >
        <div className="space-y-4">
          <Field label="Provider" htmlFor="provider-preset">
            <Select
              id="provider-preset"
              value={providerKind}
              onChange={(e) => {
                const preset = PROVIDER_PRESETS.find((p) => p.key === e.target.value);
                setProviderKind(e.target.value);
                if (preset) {
                  setBaseUrl(preset.base_url);
                  if (!providerName.trim()) setProviderName(preset.label);
                }
              }}
            >
              {PROVIDER_PRESETS.map((preset) => (
                <option key={preset.key} value={preset.key}>{preset.label}</option>
              ))}
            </Select>
          </Field>
          <Field label="Name" htmlFor="provider-name">
            <Input id="provider-name" value={providerName} onChange={(e) => setProviderName(e.target.value)} placeholder="OpenAI" />
          </Field>
          <Field label="Base URL" htmlFor="provider-url">
            <Input id="provider-url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.openai.com/v1" />
          </Field>
          <Field label="API key" htmlFor="provider-key">
            <Input id="provider-key" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="new-password" />
          </Field>
          <p className="text-[11px] text-muted">
            When you save, the provider&apos;s <code>GET /models</code> is queried and its models appear here and in your policies.
          </p>
        </div>
      </Dialog>
    </div>
  );
}
