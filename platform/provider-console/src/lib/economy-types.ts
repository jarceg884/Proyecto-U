/**
 * Spec 050 — AI Credits economy as the provider plane serves it
 * (platform/app/economy.py + economy_router.py, permission tenants.provision).
 *
 * Every `*_cents` is USD cents (fractions allowed in computed figures: the
 * economics are quantized to 0.01 ¢); credits are AI Credits. Kept apart from
 * lib/types.ts on purpose: these screens (Plans & pricing, the client's
 * subscription card, Billing) own their contract.
 */

/** Where the equivalence in force comes from: the provider's setting, or the
 *  platform default (TRUST_AI_CREDITS_PER_USD) while none was ever set. */
export type RateSource = "provider" | "default";

/** One equivalence USD ↔ AI Credits (D-050-02). */
export interface CreditRate {
  credits_per_usd: number;
  /** USD (not cents) per 1,000 AI Credits, rounded to the cent. */
  usd_per_1000_credits: number;
  /** First day it applies (YYYY-MM-DD, UTC); null for the platform default. */
  effective_from: string | null;
  /** Username of the operator who set it (null for the default). */
  set_by: string | null;
  source: RateSource;
}

/** GET / PUT /api/admin/economy/rate and DELETE /api/admin/economy/rate/scheduled. */
export interface RateStatus {
  current: CreditRate;
  /** A change waiting for the next billing period, if any. */
  scheduled: CreditRate | null;
  /** First day of the next billing period (YYYY-MM-DD, UTC). */
  next_period_starts: string;
  /** Every equivalence the provider set, oldest first. */
  history: CreditRate[];
}

/** `now` is accepted only while the default applies (the first value). */
export type RateEffective = "next_period" | "now";

/** PUT /api/admin/economy/rate body: "$usd = credits AI Credits". */
export interface RateUpdate {
  usd: number;
  credits: number;
  effective: RateEffective;
}

export type PlanModality = "seats" | "platform";
export type PlanStatus = "active" | "archived";
/** How a client is billed in a month: by its plan, or by usage at its margin (no plan). */
export type BillingModel = PlanModality | "usage";

/** What the provider earns with a plan (D-050-03), USD cents. Cost basis =
 *  the vendors' list price of the credits at the equivalence in force. */
export interface PlanEconomics {
  credits_per_usd: number;
  cost_cents_per_1000_credits: number;
  // seats
  seat_price_cents?: number;
  /** A seat costs its included credits when they are fully used. */
  cost_cents_per_seat?: number;
  /** The floor of the profit per seat. */
  margin_cents_per_seat?: number;
  margin_pct?: number | null;
  example_seats?: number;
  revenue_cents?: number;
  max_cost_cents?: number;
  min_margin_cents?: number;
  included_credits?: number;
  // platform
  platform_fee_cents?: number;
  price_cents_per_1000_credits?: number;
  margin_cents_per_1000_credits?: number;
  margin_pct_on_credits?: number | null;
  example_credits?: number;
  cost_cents?: number;
  margin_cents?: number;
}

/** The editable fields of a plan: POST /api/admin/plans body (PATCH takes any subset). */
export interface PlanFields {
  name: string;
  description: string;
  modality: PlanModality;
  seat_price_cents: number | null;
  credits_per_seat: number | null;
  min_seats: number;
  /** null = no maximum ("N+ seats"). */
  max_seats: number | null;
  platform_fee_cents: number | null;
  credit_price_cents_per_1000: number | null;
}

export interface Plan extends Omit<PlanFields, "description"> {
  id: string;
  description: string | null;
  status: PlanStatus;
  /** Clients with an active subscription to the plan. */
  subscribers: number;
  created_at?: string | null;
  economics: PlanEconomics;
}

/** PATCH /api/admin/plans/{id}: any subset of the fields, and/or the status. */
export type PlanPatch = Partial<PlanFields> & { status?: PlanStatus };

/** POST /api/admin/plans/preview: plan fields + what to simulate. */
export type PlanPreviewRequest = Partial<PlanFields> & {
  seats?: number | null;
  expected_credits?: number | null;
};

/** GET /api/admin/plans. */
export interface PlansResponse {
  plans: Plan[];
  rate: RateStatus;
}

/** A client's subscription as the provider reads it (prices included). */
export interface ProviderSubscription {
  plan_id: string;
  plan_name: string;
  plan_description: string | null;
  modality: PlanModality;
  /** Seats bought (seats plans); null on platform plans. */
  seats: number | null;
  /** Users of the organization (pending + active): each one takes a seat. */
  seats_used: number;
  credits_per_seat: number | null;
  /** credits_per_seat × seats per month (seats plans); null on platform plans. */
  included_credits: number | null;
  started_at: string;
  seat_price_cents: number | null;
  platform_fee_cents: number | null;
  credit_price_cents_per_1000: number | null;
  min_seats: number;
  max_seats: number | null;
  updated_by: string | null;
  /** The plan's economics with this client's seats. */
  economics: PlanEconomics;
}

export interface BillingLine {
  label: string;
  amount_cents: number;
}

/** Billing preview of a client for a month (D-050-05), provider only. */
export interface Billing {
  /** YYYY-MM */
  month: string;
  /** YYYY-MM-DD (UTC calendar month). */
  period_start: string;
  period_end: string;
  billing_model: BillingModel;
  plan_name: string | null;
  /** Equivalence in force at the start of the month. */
  credits_per_usd: number;
  requests: number;
  credits_used: number;
  included_credits: number | null;
  lines: BillingLine[];
  revenue_cents: number;
  /** What the platform pays the model vendors (spend ledger). */
  base_cost_cents: number;
  margin_cents: number;
  margin_pct: number | null;
}

/** GET / PUT /api/admin/tenants/{slug}/subscription. */
export interface TenantSubscriptionResponse {
  slug: string;
  /** Users of the client today (pending + active): each one takes a seat. */
  users?: number;
  subscription: ProviderSubscription | null;
  billing: Billing;
}

/** PUT /api/admin/tenants/{slug}/subscription body. */
export interface SubscriptionUpdate {
  plan_id: string;
  seats?: number | null;
}

/** One client of GET /api/admin/billing. */
export interface BillingRow extends Billing {
  tenant_id: string;
  slug: string;
  name: string;
  status: string;
}

export interface BillingTotals {
  revenue_cents: number;
  base_cost_cents: number;
  margin_cents: number;
}

/** GET /api/admin/billing?month=YYYY-MM. */
export interface BillingSummary {
  month: string;
  tenants: BillingRow[];
  totals: BillingTotals;
}

/** A failed load, rendered with ErrorState. */
export interface LoadError {
  status: number;
  reason: string;
  message: string;
}
