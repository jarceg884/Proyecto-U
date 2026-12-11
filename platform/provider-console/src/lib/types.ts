/**
 * Tipos derivados de los contratos del control plane (spec 014 §4, spec 004 §4).
 * Sin generación desde OpenAPI: la superficie provider es pequeña y estable;
 * cualquier divergencia la atrapan los estados de error reales de la UI.
 */

/** Item de `GET /api/admin/tenants` (REQ-PC-001). */
export interface TenantListItem {
  id: string;
  slug: string;
  name: string;
  status: "active" | "suspended" | "pending_activation";
  oidc_realm: string;
  oidc_issuer_url: string;
  created_at: string;
  counts: {
    users: number;
    departments: number;
  };
  org_budget_cents: number;
  spent_cents_period: number;
  /** Spec 047: the same amounts as the organization sees them. */
  org_budget_credits: number | null;
  spent_credits_period: number | null;
}

/** Spec 047: the platform rate (organizations only ever see credits). */
export interface AiCreditsRate {
  unit: string;
  credits_per_usd: number;
  usd_per_credit: number;
  usd_per_1000_credits: number;
}

export interface TenantListResponse {
  tenants: TenantListItem[];
  ai_credits: AiCreditsRate;
}

/** Estado canónico del tenant (spec 004 tenant_state). */
export interface TenantState {
  id: string;
  slug: string;
  name: string;
  status: "active" | "suspended" | "pending_activation";
  oidc_realm: string;
  oidc_issuer_url: string;
  branding: Record<string, unknown> | null;
  created_at: string;
}

/** Respuesta de suspend/reactivate (REQ-PC-002/003) y de activate
 * (spec 026 REQ-SS-003: pending_activation → active + budget inicial). */
export interface TenantStatusResponse {
  tenant: TenantState;
  notified_org_admins?: number;
}

/** Credenciales one-time del admin inicial (spec 004 D-ONB-05). */
export interface OneTimeActivation {
  issuer_url: string;
  client_id: string;
  username: string;
  one_time_password: string;
  instructions: string;
}

export interface HealthcheckCheck {
  name: string;
  status: string;
  detail: string | null;
}

export interface HealthcheckResult {
  status: string;
  checks: HealthcheckCheck[];
}

/** Respuesta 201/200 de `POST /api/admin/tenants` (spec 004 §4).
 * OJO: la re-ejecución idempotente (200, created=false) NO incluye `admin`
 * ni `provisioned` (D-ONB-04) — ambos son opcionales. */
export interface ProvisionResult {
  created: boolean;
  tenant: TenantState;
  admin?: {
    email: string;
    display_name: string | null;
    department_id: string | null;
  };
  one_time_activation?: OneTimeActivation | null;
  provisioned?: {
    departments: { id: string; name: string; profile_template: string }[];
    models: string[];
    budget_cents: number;
    policies: string[];
  };
  healthcheck: HealthcheckResult;
}

/** Body del formulario de provisioning (spec 004 §4). */
export interface ProvisionBody {
  organization_name: string;
  admin_email: string;
  initial_budget_usd: number;
  model_plan: string | string[];
  branding?: Record<string, unknown>;
  departments?: string[];
  slug?: string;
  admin_display_name?: string;
}

/* ============================================================================
 * Spec 036 — Model Providers (repro Miller t_64e645c1): proveedores de
 * modelos operados por el provider + habilitación por tenant.
 * ========================================================================== */

/** GET /api/admin/model-providers — item (NUNCA material de key). */
/** Spec 048: a provider registered in the Provider Console feeds the
 * platform catalog of EVERY organization (each one approves its models). */
export interface ModelProviderItem {
  id: string;
  name: string;
  display_name: string | null;
  label: string;
  preset: string | null;
  base_url: string;
  status: "active" | "disabled";
  /** Default prices (US cents per million tokens) for models nobody publishes a price for. */
  input_price_cents_per_m: number | null;
  output_price_cents_per_m: number | null;
  last_synced_at: string | null;
  last_sync_status: "ok" | "error" | null;
  last_sync_error: string | null;
  upstream_models: number | null;
  created_at: string | null;
  available_models: number;
  retired_models: number;
  /** Organizations that approved at least one of its models. */
  organizations: number;
}

export interface ModelProviderListResponse {
  providers: ModelProviderItem[];
  ai_credits: AiCreditsRate;
  /** Spec 048 (D-048-11) → 049 (D-049-03): where the published prices come from. */
  price_sources: PriceSourceStatus[];
  /** Spec 049 (D-049-01/02): the provider catalog of the Add-provider dialog.
   * Optional on purpose: an API older than spec 049 does not send it. */
  presets?: ProviderPreset[];
  /** Spec 049: the Hermes Agent registry export behind `presets` (absent on an older API). */
  hermes_catalog?: HermesCatalog | null;
}

/* ============================================================================
 * Spec 049 — every Hermes Agent provider, cache prices and time-of-day pricing.
 * ========================================================================== */

/** A published price source, in order of precedence (D-049-03). */
export type PublishedPriceSource = "huawei" | "models_dev" | "litellm";

/** How the Add-provider picker groups a preset (D-049-02). */
export type ProviderPresetGroup =
  | "platform"
  | "openai"
  | "anthropic"
  | "self_hosted"
  | "cloud"
  | "sign_in";

/** Spec 049 (D-049-01/02): one entry of the provider catalog — every provider
 * of Hermes Agent's registry plus Huawei Cloud MaaS. */
export interface ProviderPreset {
  /** Sent as `preset` on create / test. */
  id: string;
  label: string;
  description: string;
  group: ProviderPresetGroup;
  protocol: "openai" | "anthropic" | null;
  /** "" = the operator must type it. */
  base_url: string;
  base_url_editable: boolean;
  /** Where Test connection lists models. */
  models_url: string;
  /** Vendor sign-up / docs ("" when unknown). */
  docs_url: string;
  /** Slug for provider.name. */
  suggested_name: string;
  /** Can be registered as a platform provider. */
  available: boolean;
  unavailable_reason: string | null;
  /** In Hermes Agent's registry. */
  hermes: boolean;
  hermes_id: string | null;
  /** In order of precedence. */
  price_sources: PublishedPriceSource[];
  /** The vendor publishes time-of-day prices. */
  time_of_day_pricing: boolean;
}

/** Spec 049: the export of Hermes Agent's provider registry the catalog comes from. */
export interface HermesCatalog {
  hermes_commit: string;
  generated_at: string;
  providers: number;
}

/** Spec 049 (D-049-05): a period of a time-of-day schedule, in the vendor's time zone. */
export interface PriceSchedulePeriod {
  key: string;
  label: string;
  /** "08:00" */
  start: string;
  /** "21:00" — exclusive; may wrap past midnight. */
  end: string;
  off_peak: boolean;
}

/** Spec 049 (D-049-05): one rate of a schedule (US cents per million tokens). */
export interface PriceScheduleRate {
  /** Period key; null = all day. */
  period: string | null;
  /** Context tier: min < input tokens <= max (null = no tier). */
  min_tokens: number | null;
  max_tokens: number | null;
  input_cents_per_m: number;
  output_cents_per_m: number;
  cache_read_cents_per_m: number | null;
  cache_write_cents_per_m: number | null;
}

/** Spec 049 (D-049-05): how a vendor prices a model by time of day and context tier. */
export interface PriceSchedule {
  /** "huawei" */
  source: string;
  /** IANA, "Asia/Shanghai". */
  timezone: string;
  /** "Beijing Time (GMT+8)" */
  timezone_label: string;
  /** 480 */
  utc_offset_minutes: number;
  periods: PriceSchedulePeriod[];
  rates: PriceScheduleRate[];
}

/** Spec 048 (D-048-11) → 049 (D-049-03): a native price source — what the
 * vendors publish, fetched automatically (Huawei MaaS billing page,
 * models.dev, LiteLLM price catalog). */
export interface PriceSourceStatus {
  source: PublishedPriceSource;
  label: string;
  url: string | null;
  enabled: boolean;
  entries: number | null;
  /** Date the vendor says the prices were updated (Huawei page). */
  updated_on: string | null;
  fetched_at: string | null;
  changed_at: string | null;
  checked_at: string | null;
  error: string | null;
}

/** POST /api/admin/model-providers/prices/refresh */
export interface PriceRefreshResult {
  trigger: string;
  changed: boolean;
  sources: Record<
    string,
    {
      ok: boolean | null;
      skipped?: string;
      changed?: boolean;
      entries?: number;
      updated_on?: string | null;
      error?: string;
    }
  >;
  providers: {
    provider_id: string;
    name: string | null;
    ok: boolean | null;
    error: string | null;
    repriced: string[] | null;
  }[];
  price_sources: PriceSourceStatus[];
  cost_map_reloaded?: boolean;
}

/** Where a catalog price came from (D-048-11; models.dev since spec 049, D-049-03). */
export type PriceSource = "huawei" | "models_dev" | "litellm" | "default" | "catalog";

export interface ModelProviderModel {
  model_name: string;
  upstream_model_id: string;
  display_name: string | null;
  status: string;
  /** Flat prices; with a `price_schedule` they hold the standard (peak) rate (D-049-05). */
  input_price_cents_per_m: number | null;
  output_price_cents_per_m: number | null;
  /** Cache hit (D-049-04). */
  cache_read_price_cents_per_m: number | null;
  /** Spec 049 (D-049-04): cache creation (e.g. Anthropic). Optional: an API
   * older than spec 049 omits it (= null). */
  cache_write_price_cents_per_m?: number | null;
  /** Spec 049 (D-049-05): time-of-day / context-tier prices; null = flat
   * prices. Optional: an API older than spec 049 omits it (= null). */
  price_schedule?: PriceSchedule | null;
  context_tokens: number | null;
  last_seen_at: string | null;
  routed: boolean;
  organizations: number;
  price_source: PriceSource | null;
}

/** GET /api/admin/model-providers/{id} — the provider and its models. */
export interface ModelProviderDetail
  extends Omit<ModelProviderItem, "available_models" | "retired_models" | "organizations"> {
  models: ModelProviderModel[];
  ai_credits: AiCreditsRate;
  price_sources: PriceSourceStatus[];
}

/** POST /api/admin/model-providers/{id}/sync — "Sync now" (also run on create/edit). */
export interface ModelProviderSyncResult {
  provider_id: string;
  name: string;
  trigger: string;
  ok: boolean;
  error?: string;
  upstream_models?: number;
  skipped_non_chat?: number;
  models?: string[];
  added?: string[];
  restored?: string[];
  adopted?: string[];
  retired?: string[];
  repriced?: string[];
  routes_created?: number;
  routes_removed?: number;
}

/** POST /api/admin/model-providers/{id}/test-connection — test real (spec 043). */
export interface TestConnectionResult {
  ok: boolean;
  models?: string[];
  count?: number;
  latency_ms: number;
  error?: string;
}

/** GET /api/admin/model-providers/byok-policy — gating BYOK por tenant (spec 043). */
export interface ByokPolicyEntry {
  tenant_id: string;
  slug: string;
  name: string;
  status: string;
  byok_allowed: boolean;
  set_at: string | null;
  set_by: string | null;
}

/** GET /api/admin/tenants/{slug}/usage — the provider's view of a client's
 * consumption per model (spec 048, D-048-08). */
export interface TenantUsageEntry {
  requests: number;
  tokens_in: number;
  tokens_out: number;
  cost_base_cents: number;
  cost_billed_cents: number;
  cost_billed_credits: number | null;
}

export interface TenantUsageResponse {
  slug: string;
  period: { kind: string; from: string; to: string };
  totals: TenantUsageEntry;
  models: (TenantUsageEntry & { model_name: string; mode: string })[];
  ai_credits: AiCreditsRate;
}
