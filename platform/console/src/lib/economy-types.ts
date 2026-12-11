/**
 * Spec 050 (D-050-06) — economía de AI Credits en el plano de la organización.
 *
 * Contrato de GET /api/me/usage, GET /api/usage/overview y GET /api/subscription
 * (platform/app/economy_router.py). El middleware de créditos del API convierte
 * cada `*_cents` en `*_credits` antes de responder a una organización: la
 * consola solo recibe AI Credits y porcentajes — nunca USD ni tokens.
 *
 * Archivo propio de la spec 050 (lib/types.ts lo edita otra línea de trabajo).
 */

/** Window the user is bound by: the seat's monthly credits, a user, department
 *  or organization budget. */
export type UsageWindowKey = "plan" | "user" | "dept" | "org";

/** Pace of a window (server-computed): `ahead` = used % runs more than 10
 *  points ahead of the time elapsed. */
export type UsageStatus = "on_track" | "ahead" | "limit_reached" | "no_limit";

export type PlanModality = "seats" | "platform";

export interface UsageWindow {
  key: UsageWindowKey;
  label: string;
  /** % of the limit used (may exceed 100); null = no limit applies. */
  used_pct: number | null;
  used_credits: number;
  limit_credits: number | null;
  /** UTC calendar days, inclusive (YYYY-MM-DD). */
  period_start: string;
  period_end: string;
  /** ISO 8601 in UTC — shown in the viewer's time zone, client-side only. */
  resets_at: string;
  /** % of the period already elapsed (0–100). */
  elapsed_pct: number;
  /** "day 11 of 31" */
  elapsed_label: string;
  status: UsageStatus;
  /** Day the limit is reached at the current pace (YYYY-MM-DD), or null. */
  projected_limit_date: string | null;
}

/** GET /api/me/usage → the plan behind the user's allowance. */
export interface UsagePlanSummary {
  name: string;
  modality: PlanModality;
  credits_per_seat: number | null;
}

/** GET /api/me/usage */
export interface UsageView {
  plan: UsagePlanSummary | null;
  windows: UsageWindow[];
  /** One date-free sentence ("On track. …"); dates are rendered locally. */
  headline: string;
  /** true when any window reached its limit (requests are cut off). */
  blocked: boolean;
}

/** The organization's subscription as the organization sees it (no prices). */
export interface OrgSubscription {
  plan_id?: string;
  plan_name: string;
  plan_description: string | null;
  modality: PlanModality;
  /** Seats bought (seats plans); null on a platform plan. */
  seats: number | null;
  /** Active + pending users of the organization. */
  seats_used: number;
  credits_per_seat: number | null;
  included_credits: number | null;
  started_at: string;
}

/** GET /api/subscription */
export interface SubscriptionResponse {
  subscription: OrgSubscription | null;
}

/** One person in GET /api/usage/overview — usage of their own monthly limit
 *  (seat allowance or personal budget, the lower one). */
export interface UsageOverviewUser {
  user_id: string;
  display_name: string | null;
  email: string;
  department: string | null;
  /** Pace of the person's monthly window. */
  status: UsageStatus;
  used_pct: number | null;
  used_credits: number;
  limit_credits: number | null;
  projected_limit_date: string | null;
}

/** GET /api/usage/overview (org_admin: whole organization; dept_admin: own
 *  departments; anyone else → 403). Users come sorted by % used, highest first. */
export interface UsageOverview {
  plan: OrgSubscription | null;
  windows: UsageWindow[];
  users: UsageOverviewUser[];
  headline: string;
  period_start: string;
  period_end: string;
}
