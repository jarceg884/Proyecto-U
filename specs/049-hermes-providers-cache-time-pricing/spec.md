# Spec 049 — Every Hermes Agent provider, cache prices and MaaS time-of-day pricing

Status: implemented and deployed (2026-12-11, migration 0052). Follows spec 048 (platform model providers, native prices).

## Why (user, 2026-12-10)

> "no haz pensado que en la parte de modelos deberían ser todos los que tengan alguna
> integración con hermes agent, adicional a eso estás omitiendo precios de caché y time
> zones de los models en caso de MaaS"

Findings that confirmed it:

- The Provider Console offered 4 presets (Huawei MaaS, OpenAI, DeepSeek, OpenAI-compatible).
  Hermes Agent's provider registry (`providers.list_providers()` + `hermes_cli.auth.PROVIDER_REGISTRY`)
  has 51 visible providers.
- Hermes prices usage with models.dev (`agent/usage_pricing.py`, `agent/models_dev.py`); the
  platform only read the Huawei page and LiteLLM's catalog.
- Cache: the catalog had cache read only; cache write (cache creation, e.g. Anthropic) was
  missing everywhere, and a route that carried its own price did not carry the cache price
  (cached tokens billed at the full input price).
- Time zones: the Huawei MaaS billing page prices by period in Beijing Time (GMT+8): Period 1
  08:00–20:59, Period 2 21:00–07:59 (DeepSeek-V4.1-Flash-1017: $0.30/$1.20/$0.006 vs
  $0.15/$0.60/$0.003). The platform billed Period 1 all day: 2× the real cost at night in
  Beijing (= afternoon/evening in Costa Rica).

## Decisions

- **D-049-01 — Provider catalog = Hermes Agent's registry.** `platform/scripts/export_hermes_providers.py`
  exports the registry from a Hermes checkout (isolated HOME/HERMES_HOME, no secrets) to
  `platform/app/models/hermes_providers.json` (Hermes commit recorded). The platform adds
  Huawei Cloud MaaS (Hermes reaches it as a custom OpenAI-compatible endpoint). Legacy preset
  ids stay: `openai` (= Hermes `openai-api`), `openai-compatible` (= Hermes `custom`),
  `deepseek`, `huawei-maas`.
- **D-049-02 — What can be registered as a platform provider.** Providers with a server-side
  API key speaking OpenAI Chat Completions or Anthropic Messages (and self-hosted
  OpenAI-compatible servers with an operator-supplied URL). Listed but not registrable, with
  the reason shown: cloud-credential providers (AWS Bedrock, Google Vertex AI) and personal
  sign-in subscriptions (OpenAI Codex/ChatGPT, Qwen OAuth, MiniMax OAuth, xAI Grok OAuth): the
  gateway needs a server-side key, and a sign-in subscription belongs to one person.
- **D-049-03 — Prices from the vendor's published list.** Huawei MaaS → its billing page only.
  Every other preset → models.dev (the catalog Hermes Agent prices with; provider-specific via
  Hermes' models.dev id map) → LiteLLM's catalog (that vendor's entries only) → the provider's
  default prices → "No price". Sources refresh every `price_refresh_hours` (24 h) and on
  "Refresh prices"; the last good copy lives in `catalog.price_sources`.
- **D-049-04 — Cache prices.** `cache_read` (cache hit) and `cache_write` (cache creation) per
  model when the vendor publishes them: stored in the catalog, shown to the provider (USD + AI
  Credits) and to organizations (AI Credits), and carried by every gateway route so LiteLLM
  bills cached tokens at their own price.
- **D-049-05 — Time-of-day pricing.** A model whose vendor prices by period stores its schedule
  (`catalog.model_catalog.price_schedule`: vendor timezone, periods, rates per period and context
  tier). The gateway bills each request at the rate in force (LiteLLM deployment-scoped
  `off_peak_pricing`; verified live 2026-12-10 21:5x UTC on DeepSeek-V4.1-Flash-1017: billed
  9.75e-06 USD = Period 2 exactly, Period 1 would be 1.95e-05) and context tiers with
  `tiered_pricing`. The flat price columns keep the standard (peak) rate. Both consoles show
  every period with its hours in the vendor's timezone and in the viewer's local time, and
  which one applies now.

## API contract

### Provider plane (Provider Console, amounts in USD cents)

`GET /api/admin/model-providers` adds:

```ts
presets: ProviderPreset[];
hermes_catalog: { hermes_commit: string; generated_at: string; providers: number };
price_sources: PriceSourceStatus[]; // source: "huawei" | "models_dev" | "litellm"

interface ProviderPreset {
  id: string;                    // sent as `preset` on create/test
  label: string;
  description: string;
  group: "platform" | "openai" | "anthropic" | "self_hosted" | "cloud" | "sign_in";
  protocol: "openai" | "anthropic" | null;
  base_url: string;              // "" = the operator must type it
  base_url_editable: boolean;
  models_url: string;            // where Test connection lists models
  docs_url: string;              // vendor sign-up / docs ("" when unknown)
  suggested_name: string;        // slug for provider.name
  available: boolean;            // can be registered as a platform provider
  unavailable_reason: string | null;
  hermes: boolean;               // in Hermes Agent's registry
  hermes_id: string | null;
  price_sources: ("huawei" | "models_dev" | "litellm")[]; // in order of precedence
  time_of_day_pricing: boolean;  // the vendor publishes time-of-day prices
}
```

`POST /api/admin/model-providers/test` body adds `preset` (the probe speaks the preset's
protocol: Anthropic uses `x-api-key` + `anthropic-version`).

Provider models (`GET /api/admin/model-providers/{id}` → `models[]`) add:

```ts
cache_write_price_cents_per_m: number | null;
price_schedule: PriceSchedule | null;

interface PriceSchedule {
  source: string;               // "huawei"
  timezone: string;             // IANA, "Asia/Shanghai"
  timezone_label: string;       // "Beijing Time (GMT+8)"
  utc_offset_minutes: number;   // 480
  periods: { key: string; label: string; start: string; end: string; off_peak: boolean }[];
                                // "08:00" → "21:00" (end exclusive, may wrap past midnight)
  rates: {
    period: string | null;      // period key; null = all day
    min_tokens: number | null;  // context tier: min < input tokens <= max (null = no tier)
    max_tokens: number | null;
    input_cents_per_m: number;
    output_cents_per_m: number;
    cache_read_cents_per_m: number | null;
    cache_write_cents_per_m: number | null;
  }[];
}
```

### Organization plane (Admin Console, AI Credits)

`GET /api/models` and the Model access list add `cache_write_price_credits_per_m` and
`price_schedule` — the same shape with `*_credits_per_m` instead of `*_cents_per_m` (tenant
margin applied, D-047-07; the credits middleware converts).

## Acceptance

- AC-049-01: the catalog lists every Hermes registry provider (51 at Hermes `d9f15af47bd7`)
  plus Huawei Cloud MaaS; registrable ones can be tested/created; the others show why not.
- AC-049-02: an Anthropic-protocol provider is probed with `x-api-key`/`anthropic-version`
  and routed as `anthropic/<model>`.
- AC-049-03: models.dev prices a non-MaaS provider's model (cache read + write included) and
  only from that vendor's models.dev entry; LiteLLM is the fallback.
- AC-049-04: the Huawei page parser returns both periods (08:00–20:59 / 21:00–07:59 GMT+8) with
  their rates and the context tiers; a page without the period definition never invents one.
- AC-049-05: a MaaS route carries `off_peak_pricing` (hours in UTC) and cache prices; a live
  call in Period 2 is billed at Period 2 rates.
- AC-049-06: both consoles show cache read/write and the schedule (vendor time + local time).
