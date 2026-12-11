"use client";

/**
 * Detalle interactivo del tenant (spec 014 REQ-PC-013/014/017):
 * - estado canónico + counts + presupuesto/gasto (datos reales),
 * - healthcheck en vivo (GET /api/admin/tenants/{slug}/healthcheck),
 * - suspend/reactivate con ConfirmDialog (transaccional + auditado),
 * - link a la Admin Console del tenant (D-PC-07),
 * - uso por modelo con tokens, costo base y facturado (spec 048, D-048-08).
 *
 * CORRECCIÓN MILLER (t_360a752e, 2026-10-26): el "Hermes download link"
 * fue REMOVIDO de aquí — el proveedor solo crea/gestiona tenants; el link
 * de descarga lo genera y envía el ADMIN DEL CLIENTE desde su Admin
 * Console (platform/console, sección "Hermes Download").
 */
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api-client";
import type {
  HealthcheckResult,
  TenantListItem,
  TenantState,
  TenantStatusResponse,
  TenantUsageResponse,
} from "@/lib/types";
import { centsToCredits, credits, usd, usdToCredits, usagePct } from "@/lib/format";
import { LocalDateTime } from "@/components/local-time";
import { DualAmount } from "@/components/dual-amount";
import { TenantUsage } from "./tenant-usage";
import { SubscriptionCard } from "./subscription-card";
import type { LoadError, TenantSubscriptionResponse } from "@/lib/economy-types";
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  ConfirmDialog,
  CopyButton,
  Progress,
  useToast,
} from "@/components/ui";
import {
  IconExternal,
  IconPulse,
} from "@/components/icons";

export function TenantDetail({
  tenant,
  creditsPerUsd,
  usage,
  usageError,
  subscription,
  subscriptionError,
  adminUrl,
}: {
  tenant: TenantListItem;
  /** Spec 050: the client's plan + the billing preview of the month. */
  subscription: TenantSubscriptionResponse | null;
  subscriptionError: LoadError | null;
  /** Spec 047: platform rate, to show what the organization sees. */
  creditsPerUsd: number | null;
  /** Spec 048: this month's consumption per model (provider-only view). */
  usage: TenantUsageResponse | null;
  usageError: { status: number; reason: string; message: string } | null;
  /** Admin Console login of the tenant, resolved on the server (runtime config). */
  adminUrl: string;
}) {
  const { push } = useToast();
  const router = useRouter();
  const [status, setStatus] = useState(tenant.status);
  const [orgBudgetCents, setOrgBudgetCents] = useState(tenant.org_budget_cents);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<
    "suspend" | "reactivate" | "activate" | "delete" | null
  >(null);
  // Spec 026: budget inicial (USD) para la activación de un tenant pending.
  const [budgetUsd, setBudgetUsd] = useState("100");
  const budgetUsdValue = Number.parseFloat(budgetUsd);
  const creditsPreview =
    Number.isFinite(budgetUsdValue) && budgetUsdValue > 0
      ? usdToCredits(budgetUsdValue, creditsPerUsd)
      : null;
  const [health, setHealth] = useState<HealthcheckResult | null>(null);
  const [healthBusy, setHealthBusy] = useState(false);
  const [healthError, setHealthError] = useState<string | null>(null);

  async function changeStatus(action: "suspend" | "reactivate") {
    setBusy(true);
    try {
      const res = await api<TenantStatusResponse>(
        `/api/admin/tenants/${tenant.slug}/${action}`,
        { method: "POST" },
      );
      setStatus(res.tenant.status);
      push(
        "success",
        action === "suspend"
          ? `Tenant "${tenant.name}" suspended — access is cut immediately.`
          : `Tenant "${tenant.name}" reactivated.`,
      );
    } catch (cause) {
      const message =
        cause instanceof ApiError
          ? `${cause.message} (${cause.reason})`
          : "The status change failed.";
      push("error", message);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  // Spec 026 (REQ-SS-003): activar un tenant pending_activation + asignar
  // budget inicial. UNA transacción en el control plane (status + budget +
  // audit tenant.activated/budget.assigned + notificación a los org_admin).
  async function activateTenant() {
    const amount = Number.parseFloat(budgetUsd);
    if (!Number.isFinite(amount) || amount <= 0) {
      push("error", "Enter a positive initial budget in USD.");
      return;
    }
    setBusy(true);
    try {
      const res = await api<
        TenantStatusResponse & {
          tenant: TenantState & { org_budget_cents?: number };
          notified_org_admins?: number;
        }
      >(`/api/admin/tenants/${tenant.slug}/activate`, {
        method: "POST",
        // AC-26-008 (t_d139d01b): `api()` ya hace JSON.stringify(body) —
        // pasar el objeto PLANO. El doble stringify mandaba un string JSON
        // y el control plane respondía 422 validation_failed.
        body: { initial_budget_usd: amount },
      });
      setStatus(res.tenant.status);
      setOrgBudgetCents(
        res.tenant.org_budget_cents ?? Math.round(amount * 100),
      );
      push(
        "success",
        `"${tenant.name}" is now active with an initial budget of ${usd(Math.round(amount * 100))}${
          creditsPreview !== null ? ` (${credits(creditsPreview)})` : ""
        }.${
          res.notified_org_admins
            ? ` ${res.notified_org_admins} admin(s) notified.`
            : ""
        }`,
      );
    } catch (cause) {
      const message =
        cause instanceof ApiError
          ? `${cause.message} (${cause.reason})`
          : "The activation failed.";
      push("error", message);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  // Deprovisioning real (t_4f4b0eb1, repro Miller): DELETE del tenant
  // completo — realm de Keycloak + todas las filas + audit tenant.deleted.
  // El botón solo se habilita tras escribir el slug EXACTO (fail-closed,
  // igual que el API: body.confirm debe ser el slug).
  async function deleteTenant() {
    setBusy(true);
    try {
      const res = await api<{
        deleted: boolean;
        slug: string;
        realm_deleted: boolean;
        warning: string | null;
        removed: Record<string, number>;
      }>(`/api/admin/tenants/${tenant.slug}`, {
        method: "DELETE",
        body: { confirm: tenant.slug },
      });
      push(
        res.warning ? "error" : "success",
        res.warning
          ? `Tenant deleted from the database, but ${res.warning}`
          : `Tenant "${tenant.name}" deleted permanently (realm + ${Object.values(res.removed).reduce((a, b) => a + b, 0)} rows removed).`,
      );
      router.push("/tenants");
      router.refresh();
    } catch (cause) {
      const message =
        cause instanceof ApiError
          ? `${cause.message} (${cause.reason})`
          : "The deletion failed.";
      push("error", message);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  async function runHealthcheck() {
    setHealthBusy(true);
    setHealthError(null);
    try {
      const res = await api<HealthcheckResult>(
        `/api/admin/tenants/${tenant.slug}/healthcheck`,
      );
      setHealth(res);
    } catch (cause) {
      setHealthError(
        cause instanceof ApiError
          ? `${cause.message} (${cause.reason})`
          : "The healthcheck failed.",
      );
    } finally {
      setHealthBusy(false);
    }
  }

  const pct = usagePct(tenant.spent_cents_period, orgBudgetCents);
  // Spec 047 (D-047-09): the provider reads budget, consumption and what is left in USD AND in the
  // AI Credits the organization sees. Over budget is shown as such (the organization reads 0).
  const remainingCents = orgBudgetCents - tenant.spent_cents_period;
  const budgetRows = [
    {
      label: "Monthly budget",
      cents: orgBudgetCents,
      creditsValue: centsToCredits(orgBudgetCents, creditsPerUsd),
    },
    {
      label: "Consumed this period",
      cents: tenant.spent_cents_period,
      creditsValue: tenant.spent_credits_period,
    },
    {
      label: remainingCents >= 0 ? "Remaining" : "Over budget by",
      cents: Math.abs(remainingCents),
      creditsValue: centsToCredits(Math.abs(remainingCents), creditsPerUsd),
    },
  ];

  return (
    <>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs text-muted">
            <Link href="/tenants" className="hover:text-foreground">
              Tenants
            </Link>{" "}
            / <span className="font-mono">{tenant.slug}</span>
          </p>
          <h1 className="mt-1 flex items-center gap-3 text-xl font-semibold tracking-tight text-foreground">
            {tenant.name}
            {status === "pending_activation" ? (
              <Badge tone="warning">Pending activation</Badge>
            ) : status === "active" ? (
              <Badge tone="success">Active</Badge>
            ) : (
              <Badge tone="danger">Suspended</Badge>
            )}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          {status === "pending_activation" ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => setConfirm("activate")}
              disabled={busy}
            >
              Activate organization
            </Button>
          ) : status === "active" ? (
            <Button
              variant="danger"
              size="sm"
              onClick={() => setConfirm("suspend")}
              disabled={busy}
            >
              Suspend tenant
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              onClick={() => setConfirm("reactivate")}
              disabled={busy}
            >
              Reactivate tenant
            </Button>
          )}
          {/* t_4f4b0eb1 (repro Miller: "no veo botón para eliminar"):
              deprovisioning permanente, siempre disponible — el dialog
              exige escribir el slug exacto antes de habilitarse. */}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setConfirm("delete")}
            disabled={busy}
          >
            Delete tenant…
          </Button>
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Estado + stats */}
        <Card className="lg:col-span-2">
          <CardHeader
            title="Organization"
            description="Canonical state from the control plane."
          />
          <CardBody>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm md:grid-cols-3">
              <div>
                <dt className="text-xs uppercase tracking-wider text-faint">Slug</dt>
                <dd className="mt-1 font-mono text-xs">{tenant.slug}</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wider text-faint">
                  Keycloak realm
                </dt>
                <dd className="mt-1 font-mono text-xs">{tenant.oidc_realm}</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wider text-faint">
                  Created
                </dt>
                <dd className="mt-1 text-xs">
                  <LocalDateTime iso={tenant.created_at} />
                </dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wider text-faint">Users</dt>
                <dd className="mt-1 tabular-nums">{tenant.counts.users}</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wider text-faint">
                  Departments
                </dt>
                <dd className="mt-1 tabular-nums">{tenant.counts.departments}</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wider text-faint">
                  OIDC issuer
                </dt>
                <dd className="mt-1 break-all font-mono text-[11px]">
                  {tenant.oidc_issuer_url}
                </dd>
              </div>
            </dl>
          </CardBody>
        </Card>

        {/* Presupuesto: USD + AI Credits (spec 047) */}
        <Card>
          <CardHeader
            title="Budget (period)"
            description="Organization level. The organization sees AI Credits only."
          />
          <CardBody className="space-y-3">
            <dl className="space-y-2.5">
              {budgetRows.map((row) => (
                <div key={row.label} className="flex items-start justify-between gap-3">
                  <dt className="pt-0.5 text-sm text-muted">{row.label}</dt>
                  <dd>
                    <DualAmount
                      cents={row.cents}
                      creditsValue={row.creditsValue}
                      emphasis={row.label === "Consumed this period"}
                    />
                  </dd>
                </div>
              ))}
            </dl>
            <Progress
              pct={pct}
              tone={pct >= 90 ? "danger" : pct >= 70 ? "warning" : "accent"}
            />
            <div className="flex items-baseline justify-between text-xs text-muted">
              <span>Used of the monthly budget</span>
              <span className="tabular-nums">{pct}%</span>
            </div>
          </CardBody>
        </Card>

        {/* Plan y facturación (spec 050): suscripción, margen y mes */}
        <SubscriptionCard
          slug={tenant.slug}
          initial={subscription}
          initialError={subscriptionError}
          className="lg:col-span-3"
        />

        {/* Uso por modelo (spec 048): tokens + USD + AI Credits, solo el proveedor */}
        <TenantUsage
          slug={tenant.slug}
          initialUsage={usage}
          initialError={usageError}
          creditsPerUsd={creditsPerUsd}
          className="lg:col-span-3"
        />

        {/* Activación (spec 026 REQ-SS-006): solo tenants pending_activation */}
        {status === "pending_activation" ? (
          <Card>
            <CardHeader
              title="Activate this organization"
              description="Self-signup customer waiting for activation. Assign an initial budget to turn everything on."
            />
            <CardBody className="space-y-4">
              <div>
                <label
                  htmlFor="initial-budget"
                  className="mb-1.5 block text-sm font-medium text-foreground"
                >
                  Initial budget (USD / month)
                </label>
                <input
                  id="initial-budget"
                  type="number"
                  min="1"
                  step="0.01"
                  value={budgetUsd}
                  onChange={(e) => setBudgetUsd(e.target.value)}
                  className="w-full rounded-lg border border-border-subtle bg-surface px-3.5 py-2.5 text-sm text-foreground tabular-nums focus:border-accent focus:outline-none"
                />
                {creditsPreview !== null ? (
                  <p className="mt-1.5 text-xs font-medium text-foreground tabular-nums">
                    = {credits(creditsPreview)} for the organization
                  </p>
                ) : null}
                <p className="mt-1.5 text-xs leading-relaxed text-muted">
                  One transaction: status → active, org budget assigned,
                  audited (tenant.activated + budget.assigned) and the
                  organization admins are notified.
                </p>
              </div>
              <Button
                variant="primary"
                size="sm"
                onClick={() => setConfirm("activate")}
                disabled={busy}
              >
                Activate with this budget
              </Button>
            </CardBody>
          </Card>
        ) : null}

        {/* Healthcheck en vivo */}
        <Card className="lg:col-span-2">
          <CardHeader
            title="Healthcheck"
            description="Live verification: database, IdP discovery/JWKS, admin user, budget, policies, departments, models, audit chain."
            actions={
              <Button
                variant="secondary"
                size="sm"
                onClick={runHealthcheck}
                loading={healthBusy}
              >
                <IconPulse size={13} /> Run healthcheck
              </Button>
            }
          />
          <CardBody>
            {healthError ? (
              <p
                role="alert"
                className="rounded-lg border border-danger/25 bg-danger-soft px-3.5 py-2.5 text-xs text-danger"
              >
                {healthError}
              </p>
            ) : health ? (
              <div className="space-y-2">
                <Badge tone={health.status === "ok" ? "success" : "warning"}>
                  status: {health.status}
                </Badge>
                <ul className="divide-y divide-border-subtle text-sm">
                  {health.checks.map((c) => (
                    <li key={c.name} className="flex items-center gap-2 py-1.5">
                      <span
                        aria-hidden="true"
                        className={`size-1.5 shrink-0 rounded-full ${
                          c.status === "ok" ? "bg-success" : "bg-warning"
                        }`}
                      />
                      <span className="font-mono text-xs">{c.name}</span>
                      <span className="ml-auto text-xs text-muted">
                        {c.status}
                        {c.detail ? ` — ${c.detail}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-xs text-muted">
                Run the healthcheck to verify this tenant end-to-end against the
                live environment.
              </p>
            )}
          </CardBody>
        </Card>

        {/* Entradas del tenant */}
        <Card>
          <CardHeader
            title="Entry points"
            description="Links that bind users to this organization."
          />
          <CardBody className="space-y-5">
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-muted">
                Admin Console
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted">
                The customer&apos;s admins sign in here (SSO + MFA of their realm).
              </p>
              <div className="mt-2 flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-lg border border-border-subtle bg-surface-alt px-3 py-2 font-mono text-[11px]">
                  {adminUrl}
                </code>
                <CopyButton value={adminUrl} label="Copy" />
              </div>
              <a href={adminUrl} target="_blank" rel="noreferrer" className="mt-2 inline-block">
                <Button variant="secondary" size="sm">
                  <IconExternal size={13} /> Open Admin Console
                </Button>
              </a>
            </div>
            {/* CORRECCIÓN MILLER (t_360a752e): sin "Hermes download link"
                aquí — el admin del cliente lo envía desde SU Admin Console
                (sección "Hermes Download"). El proveedor solo crea tenants. */}
          </CardBody>
        </Card>
      </div>

      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm === "activate") void activateTenant();
          else if (confirm === "delete") void deleteTenant();
          else if (confirm) void changeStatus(confirm);
        }}
        loading={busy}
        danger={confirm === "suspend" || confirm === "delete"}
        title={
          confirm === "activate"
            ? "Activate this organization?"
            : confirm === "delete"
              ? "Delete this tenant permanently?"
              : confirm === "suspend"
                ? "Suspend this tenant?"
                : "Reactivate this tenant?"
        }
        confirmLabel={
          confirm === "activate"
            ? "Activate"
            : confirm === "delete"
              ? "Delete permanently"
              : confirm === "suspend"
                ? "Suspend"
                : "Reactivate"
        }
        requireText={confirm === "delete" ? tenant.slug : undefined}
        requireLabel={
          confirm === "delete"
            ? `Type "${tenant.slug}" to confirm`
            : undefined
        }
        message={
          confirm === "activate"
            ? `"${tenant.name}" will become active with an initial budget of ${usd(Math.round(Number.parseFloat(budgetUsd || "0") * 100))}${creditsPreview !== null ? ` (${credits(creditsPreview)} for the organization)` : ""}. Its admins will be notified and everything (agents, models, devices, spend) will start working against that budget. This action is audited.`
            : confirm === "delete"
              ? `"${tenant.name}" will be deleted FOREVER: its Keycloak realm, every user, department, budget, policy, device, agent, credential and audit event. There is no undo. This action is audited (tenant.deleted).`
              : confirm === "suspend"
                ? `Every request from "${tenant.name}" will be denied immediately (403 tenant_suspended). The Keycloak realm stays intact for reactivation. This action is audited.`
                : `"${tenant.name}" will return to active status and its users will regain access. This action is audited.`
        }
      />
    </>
  );
}
