# Spec 050 — AI Credits economy: plans, subscriptions, billing, usage in percentages, BYOK off

Status: implemented and deployed (2026-12-11, migration 0053). Builds on spec 047 (AI Credits) and 048/049 (platform models).

## Why (user, 2026-12-11)

> "deberías deshabilitar la opción de que las organizaciones puedan poner sus propios modelos"
> "Yo quisiera que los usuarios vean el consumo algo como estilo Claude Code por porcentaje no por in out"
> "al proveedor deberías darle la opción de crear planes y ajustar la economía de IA credits … $20 = 1000
> ai créditos … que se pueda modificar esa equivalencia y que también se pueda modificar la subscripción …
> dos modalidades: subscripción por asientos con créditos incluidos por usuario y otra que sea la plataforma
> y el cliente se asigna los créditos que necesite sin límite … si $20 = 1000 credits, estimo que por usuario
> sería $35 y me gano 15 y el total de sub es el plan de 5 usuarios … y la lógica de cuánto quiero cobrar por
> la modalidad 2. Que todo sea funcional"

The clarification form (5 questions) timed out; the recommended answers were taken and are listed as
decisions below — each one is a setting or a small change if the user decides otherwise.

## Decisions

- **D-050-01 — BYOK off.** Organizations do not bring their own models. Migration 0053 writes
  `byok_allowed = false` for every tenant and a tenant without a policy row defaults to false. The
  provider can still re-enable BYOK per client (spec 043 switch); the Admin Console hides BYOK totally
  when it is off (D-043-03).
- **D-050-02 — The equivalence is the provider's.** `ops.credit_rates (credits_per_usd, effective_from)`.
  The first value can apply at once; any change applies from the next billing period (first day of the
  next month, UTC) — the month in course is never re-priced; a scheduled change can be canceled. Without a
  row, `TRUST_AI_CREDITS_PER_USD` applies (50 = 1,000 credits for $20). Accounting stays in USD cents.
- **D-050-03 — Plans, as many as the provider wants, two modalities.**
  - `seats`: price per seat per month, AI Credits included per seat (per user, per month), seat range
    (min/max, max empty = "N+").
  - `platform`: monthly platform fee + price per 1,000 AI Credits consumed; the client assigns the
    credits it needs with its own budgets, no plan limit.
  - Economics (cost basis = the vendors' list price of the credits, `1000 / rate` USD per 1,000):
    seats → cost per seat when fully used, margin per seat (the floor of the profit), totals for N
    seats; platform → margin per 1,000 credits and an example month. Example of the user: $20 =
    1,000 credits, $35 a seat → $15 per seat (42.9 %), 5 seats → $175 billed, $75 minimum margin.
- **D-050-04 — Subscriptions.** One per client (`ops.tenant_subscriptions`: plan + seats). A seats plan
  caps the users (pending + active; a disabled user frees its seat) on EVERY path that adds or
  re-enables one — invite (route and job), self-registration, first brokered (SSO) login and
  re-activation — with `409 seats_exhausted`; the provider cannot set fewer seats than the client's
  users (422). Each user's monthly credits are capped too: the spend worker cuts off a user who used
  them up (level `plan`) until the monthly reset, then unblocks. Canceling removes the row (the
  provider audit keeps plan, seats and operator); a plan without clients can be deleted.
- **D-050-05 — Billing preview** (provider only): per client and month, the plan revenue, the vendors'
  base cost from the spend ledger and the gross margin; platform plans bill fee + credits consumed.
  No plan → usage billed at the client's margin (pre-050 model). Payment collection is out of scope.
- **D-050-06 — Usage as percentages (Claude-style).** Each window the user is bound by (monthly credits
  of the seat, user budget, department, organization) with % used, reset time, pace ("day 11 of 31") and
  a one-line status. Never tokens, never USD. Surfaces: Admin Console (each user's "My usage" and the
  admins' overview) and the desktop (`/credits` — Hermes already owns `/usage`).

## Surfaces

- Provider Console: **Plans & pricing** (equivalence card with schedule/cancel and history; plans by
  modality with their margin and an example month; plan dialog with a live calculator served by
  `/plans/preview` and a "target margin" helper), **Billing** (totals + one row per client), and the
  **Plan and billing** card of each client (plan, seats in use, month selector, change / cancel).
  The example of a seats plan is its maximum seats ("a 5-seat subscription"), else its minimum.
- Admin Console: **My usage** (every user), **Usage limits** + People at the top of Usage (admins),
  the plan card on Overview and a seats notice on Users & Roles. Organizations never see prices.
- Desktop: `/credits` in the governed plugin (reaches desktops with the next installer build).
- Provider Console proxy: 204/304 answers are passed without a body (the first 204 endpoints of the
  provider plane; the Admin Console proxy already did it).

## API contract

Provider plane (USD cents, permission `tenants.provision`):

| Method | Path | Body / result |
|---|---|---|
| GET | `/api/admin/economy/rate` | `{current, scheduled, next_period_starts, history}`; each `{credits_per_usd, usd_per_1000_credits, effective_from, set_by, source: "provider"\|"default"}` |
| PUT | `/api/admin/economy/rate` | `{credits_per_usd}` or `{usd, credits}`, `effective: "next_period"\|"now"` (now only for the first value) |
| DELETE | `/api/admin/economy/rate/scheduled` | cancels the scheduled change |
| GET | `/api/admin/plans` | `{plans: Plan[], rate}` |
| POST | `/api/admin/plans` | create (201) |
| PATCH | `/api/admin/plans/{id}` | edit any field; `status: "archived"` archives |
| DELETE | `/api/admin/plans/{id}` | 204 when no client is subscribed; 409 otherwise (archive instead) |
| POST | `/api/admin/plans/preview` | plan fields + `seats?`, `expected_credits?` → `economics` |
| GET | `/api/admin/tenants/{slug}/subscription?month=YYYY-MM` | `{slug, users, subscription, billing}` (`users` = pending + active: each takes a seat) |
| PUT | `/api/admin/tenants/{slug}/subscription` | `{plan_id, seats?}` → `{slug, users, subscription, billing}` |
| DELETE | `/api/admin/tenants/{slug}/subscription` | 204 — the row is removed; the provider audit keeps plan, seats and operator |
| GET | `/api/admin/billing?month=YYYY-MM` | `{month, tenants: [billing + slug/name], totals}` |

```ts
interface Plan {
  id: string; name: string; description: string;
  modality: "seats" | "platform"; status: "active" | "archived";
  seat_price_cents: number | null; credits_per_seat: number | null;
  min_seats: number; max_seats: number | null;
  platform_fee_cents: number | null; credit_price_cents_per_1000: number | null;
  subscribers: number;
  economics: PlanEconomics;
}
interface PlanEconomics {           // all *_cents in USD cents
  credits_per_usd: number; cost_cents_per_1000_credits: number;
  // seats
  seat_price_cents?: number; cost_cents_per_seat?: number; margin_cents_per_seat?: number;
  margin_pct?: number | null; example_seats?: number; revenue_cents?: number;
  max_cost_cents?: number; min_margin_cents?: number; included_credits?: number;
  // platform
  platform_fee_cents?: number; price_cents_per_1000_credits?: number;
  margin_cents_per_1000_credits?: number; margin_pct_on_credits?: number | null;
  example_credits?: number; cost_cents?: number; margin_cents?: number;
}
interface Billing {
  month: string; period_start: string; period_end: string;
  billing_model: "seats" | "platform" | "usage"; plan_name: string | null;
  credits_per_usd: number; requests: number; credits_used: number; included_credits: number | null;
  lines: { label: string; amount_cents: number }[];
  revenue_cents: number; base_cost_cents: number; margin_cents: number; margin_pct: number | null;
}
```

Organization plane (AI Credits; the credits middleware turns `*_cents` into `*_credits`):

| Method | Path | Result |
|---|---|---|
| GET | `/api/me/usage` | `UsageView` of the signed-in user |
| GET | `/api/me/device-usage` | same, desktop bundle auth (Bearer + X-Device-Token) |
| GET | `/api/usage/overview` | admins: `{plan, windows, users[], headline, period_start, period_end}` |
| GET | `/api/subscription` | `{subscription: {plan_name, plan_description, modality, seats, seats_used, credits_per_seat, included_credits, started_at} \| null}` |

```ts
interface UsageWindow {
  key: "plan" | "user" | "dept" | "org"; label: string;
  used_pct: number | null; used_credits: number; limit_credits: number | null;
  period_start: string; period_end: string; resets_at: string;   // ISO, UTC
  elapsed_pct: number; elapsed_label: string;                    // "day 11 of 31"
  status: "on_track" | "ahead" | "limit_reached" | "no_limit";
  projected_limit_date: string | null;
}
interface UsageView { plan: {name, modality, credits_per_seat} | null; windows: UsageWindow[];
                      headline: string; blocked: boolean }
// overview.users[]: {user_id, display_name, email, department, status, used_pct, used_credits,
//                    limit_credits, projected_limit_date}
```

## Acceptance

- AC-050-01 BYOK off without a policy row; AC-050-02 equivalence scheduling; AC-050-03 plans and their
  economics ($35/seat example); AC-050-04 seats cap users and monthly credits (cutoff level `plan`);
  AC-050-05 billing preview; AC-050-06 usage as percentages, no tokens/USD for organizations —
  `platform/tests/test_economy.py`.
