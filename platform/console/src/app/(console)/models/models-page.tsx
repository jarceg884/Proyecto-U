"use client";

/**
 * Model access (spec 009 REQ-AC-015, specs 018/032/043/048): matriz del
 * catálogo con aprobaciones por nivel (GET /api/models/access), aprobar
 * (PUT /api/models/access) y revocar (POST /api/models/access/revoke).
 *
 * Spec 048: los modelos de la plataforma (filas `source = 'central'`) vienen
 * de los proveedores que el proveedor del SaaS registra en su Provider
 * Console; se sincronizan solos cada hora y sus precios salen de las tarifas
 * publicadas por cada vendor. La organización solo los APRUEBA aquí: no
 * refresca el catálogo de la plataforma ni sincroniza precios. El único
 * refresco que puede pedir es el de sus propias conexiones BYOK (botón
 * Refresh de cada conexión → POST /api/models/catalog/refresh).
 * Un modelo que su proveedor ya no ofrece (status ≠ available, hoy `stale`)
 * está RETIRADO: oculto por defecto, visible en gris con "Show retired" para
 * revisar o revocar sus aprobaciones, y nunca aprobable. El estado crudo del
 * catálogo jamás se muestra.
 * La aprobación de modelos ES policy de gobernanza (spec 018, D-018-02): el
 * bloque "Governance policy" muestra el floor approved_models_only y el
 * allowed_models vigente.
 * Spec 050 (D-050-01): BYOK está apagado salvo que el proveedor lo active
 * para la organización; sin `byok_allowed: true` del API (también mientras
 * carga) la tarjeta no menciona BYOK en ningún texto (D-043-03, AC-043-03).
 * Spec 049: cache read y cache write (D-049-04) y el desglose por franja
 * horaria / tramo de contexto de `price_schedule` (D-049-05), en AI Credits,
 * con la hora local y la franja vigente calculadas solo en el navegador
 * (price-schedule.tsx).
 */
import { Fragment, useEffect, useState } from "react";
import { useApi } from "@/hooks/use-api";
import { api, ApiError } from "@/lib/api-client";
import type {
  AccessModelRow,
  AccessOverview,
  BudgetOverview,
  CatalogRefreshSummary,
  ModelAccessPolicy,
  TestConnectionResult,
} from "@/lib/types";
import { creditsNumber } from "@/lib/format";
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
  TableSkeleton,
  Td,
  Th,
  useToast,
} from "@/components/ui";
import { IconModels, IconPlus, IconRefresh } from "@/components/icons";
import {
  PriceScheduleRow,
  PriceScheduleToggle,
  priceScheduleOf,
  useExpandedRows,
} from "./price-schedule";

// --- Helpers compartidos con models-overview.tsx -----------------------------

/** Filas centrales escritas antes de spec 048 con la clave cruda del
 *  proveedor (platform_bootstrap las re-etiqueta): la consola nunca muestra
 *  la clave, siempre la etiqueta. */
const LEGACY_PROVIDER_LABELS: Record<string, string> = {
  huawei_maas: "Huawei Cloud MaaS",
};

/** Provider label for display — never a raw internal key. */
export function providerLabel(provider: string | null | undefined): string {
  if (!provider) return "—";
  return LEGACY_PROVIDER_LABELS[provider] ?? provider;
}

/** Spec 048: any catalog status other than `available` (today `stale`)
 *  means the provider no longer offers the model — it is retired. */
export function isRetired(status: string | null | undefined): boolean {
  return status !== "available";
}

/** Distinct display labels, in first-seen order. */
export function uniqueProviderLabels(providers: (string | null | undefined)[]): string[] {
  return [...new Set(providers.map(providerLabel))].filter((label) => label !== "—");
}

/** Las dos tarjetas de /models (catálogo y Model access) leen el catálogo
 *  con fetches propios: tras un cambio (proveedor añadido, conexión
 *  refrescada) ambas se re-sincronizan con este evento de ventana — sin él,
 *  los modelos recién descubiertos no aparecían para aprobar hasta recargar. */
const MODELS_CHANGED_EVENT = "trust-agent:models-changed";

export function notifyModelsChanged(): void {
  window.dispatchEvent(new Event(MODELS_CHANGED_EVENT));
}

/** Subscribes `onChange` (must be stable, e.g. a useApi refetch). */
export function useModelsChanged(onChange: () => void): void {
  useEffect(() => {
    window.addEventListener(MODELS_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(MODELS_CHANGED_EVENT, onChange);
  }, [onChange]);
}

function plural(n: number, word: string): string {
  return `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
}

function capitalize(value: string | null | undefined): string {
  if (!value) return "Unknown";
  return value.charAt(0).toUpperCase() + value.slice(1);
}

// --- Componentes ---------------------------------------------------------------

function ApprovalBadges({ row, byokAllowed }: { row: AccessModelRow; byokAllowed: boolean }) {
  if (row.approvals.length === 0) {
    return <span className="text-xs text-faint">Not approved</span>;
  }
  return (
    <div className="flex flex-wrap gap-1">
      {row.approvals.map((a, i) => (
        <Badge
          key={i}
          tone={a.level === "org" ? "success" : a.level === "dept" ? "info" : "neutral"}
        >
          {a.level}
          {byokAllowed && a.mode === "byok" ? " · BYOK" : ""}
        </Badge>
      ))}
    </div>
  );
}

/** Spec 048: a retired model can't be used; its approvals stay as history
 *  so they can be reviewed or revoked. */
function RetiredBadge() {
  return (
    <span title="Its provider no longer offers this model, so it can't be used. Existing approvals are kept as history.">
      <Badge tone="neutral">Retired</Badge>
    </span>
  );
}

/** Token count → "1M" / "198K" / "—" (MaaS Model List notation: K=1,000, M=1,000,000). */
function formatTokens(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toLocaleString("en-US")}M`;
  if (n >= 1_000) return `${(n / 1_000).toLocaleString("en-US")}K`;
  return n.toLocaleString("en-US");
}

/** Governance policy block (spec 018, D-018-02): the approval matrix is
 *  part of the governance policy — show the invariable floor and the live
 *  org-level allowed_models with the deny-overrides intersection. */
function GovernancePolicyBlock({
  policy,
  byokAllowed,
}: {
  policy: ModelAccessPolicy;
  byokAllowed: boolean;
}) {
  const restricted = policy.allowed_models != null && policy.allowed_models.length > 0;
  return (
    <div className="mb-4 rounded-lg border border-border bg-surface-alt/40 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-medium">Governance policy</p>
        <Badge tone={policy.approved_models_only ? "success" : "warning"}>
          {policy.approved_models_only
            ? "Approved models only — enforced"
            : "approved_models_only disabled"}
        </Badge>
      </div>
      <p className="mt-2 text-xs text-muted">
        Model approvals are part of the governance policy. The effective set for a
        user is the intersection across levels — organization ∩ department ∩ user —
        further narrowed by <span className="font-mono">allowed_models</span>{" "}
        (deny-overrides: a denial at any level wins).
        {byokAllowed
          ? " BYOK models additionally require their connection to be allowed and active."
          : null}
      </p>
      <p className="mt-2 text-xs">
        <span className="font-medium">allowed_models (org):</span>{" "}
        {restricted ? (
          <span className="font-mono">
            {policy.allowed_models!.join(", ")}
          </span>
        ) : (
          <span className="text-faint">
            No additional restriction — every approved model is eligible.
          </span>
        )}
      </p>
    </div>
  );
}

/** One source group (platform models or one BYOK connection) with its own
 *  table (spec 032 D-032-06). */
function ModelGroupTable({
  title,
  subtitle,
  badge,
  rows,
  byokAllowed = false,
  onApprove,
  onRevoke,
}: {
  title: string;
  subtitle?: string;
  badge?: React.ReactNode;
  rows: AccessModelRow[];
  /** Spec 050: BYOK wording only when the organization has BYOK. */
  byokAllowed?: boolean;
  onApprove: (m: AccessModelRow) => void;
  onRevoke: (m: AccessModelRow) => void;
}) {
  // Spec 049: filas con el desglose de precios abierto (ids únicos por tabla).
  const schedules = useExpandedRows();
  return (
    <section className="mb-6 last:mb-0">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {badge}
        {subtitle ? <span className="text-xs text-muted">{subtitle}</span> : null}
      </div>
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
            <Th>Approvals</Th>
            <Th className="w-44" />
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => {
            const retired = isRetired(m.catalog_status);
            // Spec 049 (D-049-05): time-of-day / context-tier schedule.
            const schedule = priceScheduleOf(m);
            const open = schedules.isOpen(m.model_name);
            return (
              <Fragment key={m.model_name}>
                <tr className={`hover:bg-surface-alt/50 ${retired ? "opacity-60" : ""}`}>
                  <Td>
                    <div className="flex items-center gap-2">
                      <div>
                        <p className="font-medium">{m.display_name}</p>
                        <p className="font-mono text-[11px] text-muted">{m.model_name}</p>
                      </div>
                      {retired ? <RetiredBadge /> : null}
                    </div>
                    {schedule ? (
                      <PriceScheduleToggle
                        schedule={schedule}
                        modelLabel={m.display_name || m.model_name}
                        open={open}
                        controls={schedules.detailId(m.model_name)}
                        onToggle={() => schedules.toggle(m.model_name)}
                      />
                    ) : null}
                  </Td>
                  <Td className="text-xs text-muted">{providerLabel(m.provider)}</Td>
                  <Td className="text-xs">
                    <span title={m.max_output_tokens != null ? `Max output: ${formatTokens(m.max_output_tokens)} tokens` : "Max output not documented"}>
                      {formatTokens(m.context_tokens)}
                    </span>
                  </Td>
                  <Td className="text-xs">{creditsNumber(m.input_price_credits_per_m)}</Td>
                  <Td className="text-xs">{creditsNumber(m.output_price_credits_per_m)}</Td>
                  <Td className="text-xs">{creditsNumber(m.cache_read_price_credits_per_m)}</Td>
                  <Td className="text-xs">{creditsNumber(m.cache_write_price_credits_per_m ?? null)}</Td>
                  <Td>
                    <ApprovalBadges row={m} byokAllowed={byokAllowed} />
                  </Td>
                  <Td>
                    <div className="flex justify-end gap-1.5">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={retired}
                        title={retired ? "Retired models can't be approved." : undefined}
                        onClick={() => onApprove(m)}
                      >
                        Approve
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        disabled={!m.approvals.some((a) => a.level === "org")}
                        onClick={() => onRevoke(m)}
                      >
                        Revoke
                      </Button>
                    </div>
                  </Td>
                </tr>
                {schedule ? (
                  <PriceScheduleRow
                    id={schedules.detailId(m.model_name)}
                    colSpan={9}
                    schedule={schedule}
                    modelLabel={m.display_name || m.model_name}
                    open={open}
                    muted={retired}
                  />
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </Table>
    </section>
  );
}

export function ModelsPage() {
  const overview = useApi<AccessOverview>("/api/models/access");
  const budgets = useApi<BudgetOverview>("/api/budgets/overview");
  const { push } = useToast();

  const [approveFor, setApproveFor] = useState<AccessModelRow | null>(null);
  const [revokeFor, setRevokeFor] = useState<AccessModelRow | null>(null);
  const [level, setLevel] = useState<"org" | "dept" | "user">("org");
  const [departmentId, setDepartmentId] = useState("");
  const [userId, setUserId] = useState("");
  const [mode, setMode] = useState("central");
  const [submitting, setSubmitting] = useState(false);
  // Spec 048: retirados ocultos por defecto.
  const [showRetired, setShowRetired] = useState(false);
  // Conexión BYOK en refresco (spec 032 D-032-03). El catálogo de la
  // plataforma no se refresca desde la organización (spec 048 D-048-05).
  const [refreshing, setRefreshing] = useState<string | null>(null);
  // Spec 043: test connection for BYOK connections.
  const [byokTestBusy, setByokTestBusy] = useState<string | null>(null);
  const [, setByokTestResults] = useState<Record<string, TestConnectionResult>>({});

  // La tarjeta del catálogo (models-overview) avisa al añadir o refrescar
  // una conexión: los modelos nuevos aparecen aquí para aprobarlos.
  useModelsChanged(overview.refetch);

  const departments = budgets.data?.departments ?? [];
  // Spec 050 (D-050-01): BYOK is off unless the API says otherwise — also
  // while loading, so a BYOK-off organization never sees a BYOK mention.
  const byokAllowed = overview.data?.byok_allowed === true;

  // Disponibles primero; los retirados solo con "Show retired", al final y
  // en gris (spec 048).
  const allModels = overview.data?.models ?? [];
  const availableModels = allModels.filter((m) => !isRetired(m.catalog_status));
  const retiredModels = allModels.filter((m) => isRetired(m.catalog_status));
  const models = showRetired ? [...availableModels, ...retiredModels] : availableModels;

  // Spec 032 (D-032-06): group the catalog by source — platform models plus
  // one section per BYOK connection (name + status + last refresh).
  // Spec 048: the platform group names its providers by label only.
  const centralModels = models.filter((m) => m.source === "central");
  const platformLabels = uniqueProviderLabels(
    availableModels.filter((m) => m.source === "central").map((m) => m.provider),
  );
  // Spec 036 (D-036-06): legacy provider-operated sources (pre-048) keep
  // their own sections — platform-included options, NOT client BYOK.
  const providerGroups = new Map<
    string,
    { name: string; status: string | null; rows: AccessModelRow[] }
  >();
  for (const m of models) {
    if (m.source !== "provider" || !m.provider_id) continue;
    let group = providerGroups.get(m.provider_id);
    if (!group) {
      group = {
        name: m.provider_display_name ?? m.provider_source_name ?? providerLabel(m.provider),
        status: m.provider_status,
        rows: [],
      };
      providerGroups.set(m.provider_id, group);
    }
    group.rows.push(m);
  }
  const byokGroups = new Map<
    string,
    { name: string; status: string | null; rows: AccessModelRow[] }
  >();
  for (const m of models) {
    if (!byokAllowed || m.source !== "byok" || !m.connection_id) continue;
    let group = byokGroups.get(m.connection_id);
    if (!group) {
      group = { name: m.connection_name ?? m.connection_id, status: m.connection_status, rows: [] };
      byokGroups.set(m.connection_id, group);
    }
    group.rows.push(m);
  }

  function openApprove(m: AccessModelRow) {
    setApproveFor(m);
    setLevel("org");
    // The access mode follows the model's source (spec 032/036): BYOK models
    // are approved as byok; provider-operated ones as provider; platform
    // models as central.
    setMode(m.source === "byok" ? "byok" : m.source === "provider" ? "provider" : "central");
  }

  /** Refresh ONE of the organization's own BYOK connections (real fetch of
   *  its /models). Platform models are synced by the platform itself. */
  async function refreshConnection(connectionId: string) {
    setRefreshing(connectionId);
    try {
      const summary = await api<CatalogRefreshSummary>(
        "/api/models/catalog/refresh",
        {
          method: "POST",
          body: { connection_id: connectionId },
        },
      );
      const found = summary.discovered ?? summary.models?.length ?? 0;
      const retired = summary.stale ?? 0;
      push(
        "success",
        `Connection refreshed — ${plural(found, "model")} found` +
          (retired > 0 ? `, ${retired.toLocaleString("en-US")} retired.` : "."),
      );
      notifyModelsChanged();
    } catch (cause) {
      push("error", cause instanceof ApiError ? cause.message : "Refresh failed.");
    } finally {
      setRefreshing(null);
    }
  }

  // Spec 043: test connection for a BYOK LLM connection.
  async function testByokConnection(connectionId: string) {
    setByokTestBusy(connectionId);
    try {
      const result = await api<TestConnectionResult>(
        `/api/vault/connections/${connectionId}/test-connection`,
        { method: "POST", body: {} },
      );
      setByokTestResults((prev) => ({ ...prev, [connectionId]: result }));
      if (result.ok) {
        push("success", `Connection OK — ${result.count} models found (${result.latency_ms}ms).`);
      } else {
        push("error", `Connection failed: ${result.error}`);
      }
    } catch (cause) {
      push("error", cause instanceof ApiError ? cause.message : "Test failed.");
    } finally {
      setByokTestBusy(null);
    }
  }

  async function approve() {
    if (!approveFor) return;
    setSubmitting(true);
    try {
      await api("/api/models/access", {
        method: "PUT",
        body: {
          model_name: approveFor.model_name,
          level,
          department_id: level === "dept" ? departmentId || null : null,
          user_id: level === "user" ? userId || null : null,
          mode,
        },
      });
      push("success", `${approveFor.display_name} approved at ${level} level.`);
      setApproveFor(null);
      overview.refetch();
    } catch (cause) {
      push("error", cause instanceof ApiError ? cause.message : "Approval failed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function revoke() {
    if (!revokeFor) return;
    setSubmitting(true);
    try {
      await api("/api/models/access/revoke", {
        method: "POST",
        body: {
          model_name: revokeFor.model_name,
          level: "org",
          department_id: null,
          user_id: null,
        },
      });
      push("success", `Org-level approval for ${revokeFor.display_name} revoked.`);
      setRevokeFor(null);
      overview.refetch();
    } catch (cause) {
      push("error", cause instanceof ApiError ? cause.message : "Revoke failed.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card>
      <CardHeader
        title="Model access"
        description={
          byokAllowed
            ? "Platform models plus the models of your own connections (BYOK). Only approved models can be used. Prices in AI Credits per million tokens. Approvals cascade: organization → department → user."
            : "Platform models available to your organization. Only approved models can be used. Prices in AI Credits per million tokens. Approvals cascade: organization → department → user."
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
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
            <Button
              variant="primary"
              size="sm"
              disabled={availableModels.length === 0}
              onClick={() => {
                const first = availableModels.find((m) => m.approvals.length === 0);
                if (first) {
                  openApprove(first);
                } else {
                  push("error", "Pick a model from the table to approve it.");
                }
              }}
            >
              <IconPlus size={13} /> Approve model
            </Button>
          </div>
        }
      />
      {overview.loading ? (
        <TableSkeleton rows={6} cols={5} />
      ) : overview.error ? (
        overview.error.status === 403 ? (
          <EmptyState
            icon={<IconModels size={18} />}
            title="Only admins view the Model Access matrix"
            description="Your role does not include permission to manage model approvals."
          />
        ) : (
          <ErrorState error={overview.error} onRetry={overview.refetch} context="GET /api/models/access" />
        )
      ) : allModels.length === 0 ? (
        <EmptyState
          icon={<IconModels size={18} />}
          title="No models yet"
          description={
            byokAllowed
              ? "Platform models appear here automatically once your platform provider publishes them. You can also add your own provider (BYOK)."
              : "Platform models appear here automatically once your platform provider publishes them."
          }
        />
      ) : (
        <CardBody>
          <GovernancePolicyBlock policy={overview.data!.policy} byokAllowed={byokAllowed} />
          {models.length === 0 ? (
            <EmptyState
              icon={<IconModels size={18} />}
              title="No models available right now"
              description={`Retired models are hidden (${retiredModels.length}). Show them to review or revoke their approvals.`}
            />
          ) : null}
          {centralModels.length > 0 ? (
            <ModelGroupTable
              title="Platform models"
              subtitle={[...platformLabels, "Synced automatically every hour"].join(" · ")}
              badge={<Badge tone="success">Included in your plan</Badge>}
              rows={centralModels}
              byokAllowed={byokAllowed}
              onApprove={openApprove}
              onRevoke={setRevokeFor}
            />
          ) : null}
          {[...providerGroups.entries()].map(([pid, group]) => (
            <ModelGroupTable
              key={pid}
              title={group.name}
              subtitle="Model provider included by your platform provider."
              badge={
                <div className="flex items-center gap-1.5">
                  <Badge tone="success">Included in your plan</Badge>
                  <Badge tone={group.status === "active" ? "success" : "danger"}>
                    {capitalize(group.status)}
                  </Badge>
                </div>
              }
              rows={group.rows}
              byokAllowed={byokAllowed}
              onApprove={openApprove}
              onRevoke={setRevokeFor}
            />
          ))}
          {[...byokGroups.entries()].map(([cid, group]) => (
            <ModelGroupTable
              key={cid}
              title={group.name}
              subtitle={
                group.rows[0]?.last_seen_at
                  ? `Last seen upstream: ${new Date(group.rows[0].last_seen_at!).toLocaleString("en-US")}`
                  : undefined
              }
              badge={
                <div className="flex items-center gap-1.5">
                  <Badge tone="info">BYOK connection</Badge>
                  <Badge tone={group.status === "active" ? "success" : "danger"}>
                    {capitalize(group.status)}
                  </Badge>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={byokTestBusy === cid}
                    disabled={byokTestBusy !== null}
                    onClick={() => testByokConnection(cid)}
                  >
                    Test connection
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={refreshing === cid}
                    disabled={refreshing !== null || group.status !== "active"}
                    onClick={() => refreshConnection(cid)}
                  >
                    <IconRefresh size={13} /> Refresh
                  </Button>
                </div>
              }
              rows={group.rows}
              byokAllowed={byokAllowed}
              onApprove={openApprove}
              onRevoke={setRevokeFor}
            />
          ))}
        </CardBody>
      )}

      {/* Aprobar */}
      <Dialog
        open={approveFor !== null}
        onClose={() => setApproveFor(null)}
        title={`Approve ${approveFor?.display_name ?? ""}`}
        description="Choose the governance level and the access mode."
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setApproveFor(null)}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" loading={submitting} onClick={approve}>
              Approve model
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Level" htmlFor="approve-level" hint="Org: everyone. Department: members of one department. User: a single user.">
            <Select id="approve-level" value={level} onChange={(e) => setLevel(e.target.value as "org" | "dept" | "user")}>
              <option value="org">Organization</option>
              <option value="dept">Department</option>
              <option value="user">User</option>
            </Select>
          </Field>
          {level === "dept" ? (
            <Field label="Department" htmlFor="approve-dept">
              <Select id="approve-dept" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
                <option value="">Select a department…</option>
                {departments.map((d) => (
                  <option key={d.department_id} value={d.department_id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {level === "user" ? (
            <Field
              label="User ID"
              htmlFor="approve-user"
              hint="Paste the user's UUID (the user directory API is pending — see Users & Roles)."
            >
              <Input
                id="approve-user"
                value={userId}
                onChange={(e) => setUserId(e.target.value)}
                placeholder="00000000-0000-0000-0000-000000000000"
                className="font-mono text-xs"
              />
            </Field>
          ) : null}
          <Field
            label="Access mode"
            htmlFor="approve-mode"
            hint={
              approveFor?.source === "byok"
                ? "BYOK: this model is served with your connection's own API key — it stays usable only while the connection is allowed and active."
                : byokAllowed
                  ? "Platform: served by your platform provider and billed in AI Credits. BYOK: served with your organization's own provider key."
                  : "Platform: served by your platform provider and billed in AI Credits."
            }
          >
            <Select id="approve-mode" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="central">Platform</option>
              {byokAllowed && (
                <option value="byok">BYOK (your own key)</option>
              )}
            </Select>
          </Field>
        </div>
      </Dialog>

      {/* Revocar */}
      <ConfirmDialog
        open={revokeFor !== null}
        onClose={() => setRevokeFor(null)}
        onConfirm={revoke}
        loading={submitting}
        title={`Revoke org approval — ${revokeFor?.display_name ?? ""}`}
        message="Users will no longer be able to use this model at the organization level (department/user approvals, if any, remain). Usage attempts will be denied and audited."
        confirmLabel="Revoke approval"
      />
    </Card>
  );
}
