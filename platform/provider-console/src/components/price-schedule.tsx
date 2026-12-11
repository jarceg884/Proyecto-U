"use client";

/**
 * Precios por franja horaria y por tramo de contexto (spec 049, D-049-05) —
 * vista del proveedor: cada tarifa en USD y AI Credits por millón de tokens
 * (D-047-09), al costo (cada organización paga su margen encima).
 *
 * GET /api/admin/model-providers/{id} trae por modelo `price_schedule`
 * (null = precio plano): zona horaria del vendor, sus períodos y las tarifas
 * por período (`period: null` = todo el día) y por tramo de contexto, en
 * centavos USD por millón. Las columnas planas del modelo guardan la tarifa
 * estándar (pico).
 *
 * Horas: `start`/`end` están en la hora del vendor y se interpretan con
 * `utc_offset_minutes` (el mismo desfase con el que factura el gateway);
 * `end` es exclusivo y puede cruzar la medianoche, así que se muestra
 * `end - 1 min` ("08:00" → "21:00" = 08:00–20:59). La hora local del
 * operador y el badge "Now" dependen del reloj y de la zona del navegador:
 * salen de useSyncExternalStore con snapshot de servidor `null` (patrón de
 * components/local-time.tsx), así que nunca se pintan en un render del
 * servidor ni durante la hidratación (React #418). El servidor solo pinta
 * las horas del vendor.
 */
import { useSyncExternalStore } from "react";
import { Badge } from "@/components/ui";
import { PerMillionAmount } from "@/components/dual-amount";
import { IconChevronDown, IconClock } from "@/components/icons";
import type { PriceSchedule, PriceSchedulePeriod, PriceScheduleRate } from "@/lib/types";

/** The model's schedule, or null when it is absent (an API older than spec
 *  049), null or without rates. */
export function priceScheduleOf(value: PriceSchedule | null | undefined): PriceSchedule | null {
  if (value === null || value === undefined || typeof value !== "object") return null;
  const rates = Array.isArray(value.rates) ? value.rates : [];
  if (rates.length === 0) return null;
  const periods = Array.isArray(value.periods) ? value.periods : [];
  return { ...value, periods, rates };
}

/** Con períodos = precio por hora del día; sin ellos solo hay tramos de contexto. */
function isTimeOfDay(schedule: PriceSchedule): boolean {
  return schedule.periods.length > 0;
}

/** Who published the schedule (D-049-03). */
const SCHEDULE_SOURCE: Record<string, string> = {
  huawei: "Huawei Cloud MaaS billing page",
  models_dev: "models.dev",
  litellm: "LiteLLM price catalog",
};

// --- Horas ---------------------------------------------------------------------

const MINUTE_MS = 60_000;
const DAY_MINUTES = 1_440;

/** "08:00" → 480, "24:00" → 1440; anything else → null. */
function clockMinutes(value: string | null | undefined): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec((value ?? "").trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (minutes > 59 || hours > 24 || (hours === 24 && minutes > 0)) return null;
  return hours * 60 + minutes;
}

function wrapDay(minutes: number): number {
  return ((minutes % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
}

/** 1259 → "20:59". */
function clockLabel(minutes: number): string {
  const m = wrapDay(minutes);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** 480 → "GMT+8", 330 → "GMT+5:30", 0 → "GMT". */
function gmtLabel(offsetMinutes: number): string {
  if (!offsetMinutes) return "GMT";
  const abs = Math.abs(offsetMinutes);
  const minutes = abs % 60;
  return `GMT${offsetMinutes > 0 ? "+" : "-"}${Math.floor(abs / 60)}${
    minutes ? `:${String(minutes).padStart(2, "0")}` : ""
  }`;
}

/** Ventana de un período en la hora del vendor: minuto de inicio y duración
 *  (1..1440; mismo inicio y fin = todo el día). */
interface Span {
  start: number;
  minutes: number;
}

function periodSpan(period: PriceSchedulePeriod): Span | null {
  const start = clockMinutes(period.start);
  const end = clockMinutes(period.end);
  if (start === null || end === null) return null;
  return { start: wrapDay(start), minutes: wrapDay(end - start) || DAY_MINUTES };
}

function spanContains(span: Span, vendorMinute: number): boolean {
  return wrapDay(vendorMinute - span.start) < span.minutes;
}

/** Vendor hours, end inclusive: "08:00–20:59". */
function vendorRange(span: Span): string {
  return `${clockLabel(span.start)}–${clockLabel(span.start + span.minutes - 1)}`;
}

/** The same hours in the browser's time zone: "18:00–06:59". `vendorDayStart`
 *  is today's vendor midnight, in epoch minutes. */
function localRange(span: Span, vendorDayStart: number, format: Intl.DateTimeFormat): string {
  const first = (vendorDayStart + span.start) * MINUTE_MS;
  const last = first + (span.minutes - 1) * MINUTE_MS;
  return `${format.format(first)}–${format.format(last)}`;
}

/** The browser's time zone: "America/Costa Rica, GMT-6". */
function viewerZone(epochMinute: number): string {
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone?.replace(/_/g, " ") ?? "";
  let offset = "";
  try {
    offset =
      new Intl.DateTimeFormat("en-US", { timeZoneName: "shortOffset" })
        .formatToParts(epochMinute * MINUTE_MS)
        .find((part) => part.type === "timeZoneName")?.value ?? "";
  } catch {
    // Navegadores sin "shortOffset": basta con el nombre de la zona.
  }
  return [zone, offset].filter(Boolean).join(", ");
}

// --- Reloj del navegador (solo cliente) ----------------------------------------------

// Un único intervalo compartido por todos los desgloses abiertos.
const clockListeners = new Set<() => void>();
let clockTimer: ReturnType<typeof setInterval> | null = null;

function subscribeClock(onChange: () => void): () => void {
  clockListeners.add(onChange);
  if (clockTimer === null) {
    clockTimer = setInterval(() => {
      for (const listener of clockListeners) listener();
    }, 15_000);
  }
  return () => {
    clockListeners.delete(onChange);
    if (clockListeners.size === 0 && clockTimer !== null) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

const currentMinute = () => Math.floor(Date.now() / MINUTE_MS);
const serverMinute = () => null;

/** Epoch minute in the browser; null in a server render and while hydrating. */
function useCurrentMinute(): number | null {
  return useSyncExternalStore(subscribeClock, currentMinute, serverMinute);
}

// --- Tarifas ------------------------------------------------------------------------

const TOKEN_COUNT = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const TIER_END = Number.MAX_SAFE_INTEGER;

/** Context tier of a rate: "≤ 32K input tokens", "> 32K input tokens". */
function tierLabel(rate: PriceScheduleRate): string {
  const min = rate.min_tokens ?? 0;
  const max = rate.max_tokens ?? null;
  if (max !== null && min > 0) {
    return `> ${TOKEN_COUNT.format(min)} and ≤ ${TOKEN_COUNT.format(max)} input tokens`;
  }
  if (max !== null) return `≤ ${TOKEN_COUNT.format(max)} input tokens`;
  if (min > 0) return `> ${TOKEN_COUNT.format(min)} input tokens`;
  return "Any request size";
}

function byTier(a: PriceScheduleRate, b: PriceScheduleRate): number {
  return (
    (a.min_tokens ?? 0) - (b.min_tokens ?? 0) ||
    (a.max_tokens ?? TIER_END) - (b.max_tokens ?? TIER_END)
  );
}

const HEAD = "py-1 pr-4 text-left text-[11px] font-medium text-muted";
const CELL = "py-1.5 pr-4 align-top";

function RatesTable({
  rates,
  caption,
  creditsPerUsd,
}: {
  rates: PriceScheduleRate[];
  caption: string;
  creditsPerUsd: number | null;
}) {
  const tiered = rates.some((rate) => rate.min_tokens != null || rate.max_tokens != null);
  const sorted = [...rates].sort(byTier);
  return (
    <table className="mt-2 w-full border-collapse text-xs">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          {tiered ? (
            <th scope="col" className={HEAD}>
              Request size
            </th>
          ) : null}
          <th scope="col" className={HEAD}>
            Input
          </th>
          <th scope="col" className={HEAD}>
            Output
          </th>
          <th scope="col" className={HEAD}>
            Cache read
          </th>
          <th scope="col" className={HEAD}>
            Cache write
          </th>
        </tr>
      </thead>
      <tbody>
        {sorted.map((rate, index) => (
          <tr key={index} className="border-t border-border-subtle">
            {tiered ? (
              <th scope="row" className="py-1.5 pr-4 text-left align-top font-normal text-muted">
                {tierLabel(rate)}
              </th>
            ) : null}
            <td className={CELL}>
              <PerMillionAmount cents={rate.input_cents_per_m} creditsPerUsd={creditsPerUsd} />
            </td>
            <td className={CELL}>
              <PerMillionAmount cents={rate.output_cents_per_m} creditsPerUsd={creditsPerUsd} />
            </td>
            <td className={CELL}>
              <PerMillionAmount cents={rate.cache_read_cents_per_m} creditsPerUsd={creditsPerUsd} />
            </td>
            <td className={CELL}>
              <PerMillionAmount cents={rate.cache_write_cents_per_m} creditsPerUsd={creditsPerUsd} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// --- Componentes públicos -------------------------------------------------------------

/** "Time-of-day" / "Tiered" badge + the disclosure button of the breakdown
 *  (the model's Pricing cell). */
export function PriceScheduleToggle({
  schedule,
  modelLabel,
  open,
  controls,
  onToggle,
}: {
  schedule: PriceSchedule;
  modelLabel: string;
  open: boolean;
  /** id of the detail row (PriceScheduleRow). */
  controls: string;
  onToggle: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {isTimeOfDay(schedule) ? (
        <Badge tone="info">
          <IconClock size={11} className="shrink-0" />
          Time-of-day
        </Badge>
      ) : (
        <Badge tone="neutral">Tiered</Badge>
      )}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={controls}
        onClick={onToggle}
        className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-accent transition-colors duration-150 ease-out hover:bg-accent-soft hover:text-accent-hover"
      >
        {open ? "Hide rates" : "Show rates"}
        <span className="sr-only"> of {modelLabel}</span>
        <IconChevronDown
          size={12}
          className={`shrink-0 motion-safe:transition-transform motion-safe:duration-150 ${open ? "rotate-180" : ""}`}
        />
      </button>
    </div>
  );
}

/** Detail row under the model's row, hidden until opened. The breakdown —
 *  and its clock — only mounts while the row is open. */
export function PriceScheduleRow({
  id,
  colSpan,
  schedule,
  modelLabel,
  open,
  creditsPerUsd,
}: {
  id: string;
  colSpan: number;
  schedule: PriceSchedule;
  modelLabel: string;
  open: boolean;
  creditsPerUsd: number | null;
}) {
  return (
    <tr id={id} hidden={!open}>
      <td colSpan={colSpan} className="border-b border-border-subtle bg-surface-alt/40 px-4 py-4">
        {open ? (
          <PriceScheduleBreakdown
            schedule={schedule}
            modelLabel={modelLabel}
            creditsPerUsd={creditsPerUsd}
          />
        ) : null}
      </td>
    </tr>
  );
}

/** Every period with its hours (vendor time + the operator's local time),
 *  which one is in force now and its rates in USD and AI Credits per 1M. */
export function PriceScheduleBreakdown({
  schedule,
  modelLabel,
  creditsPerUsd,
}: {
  schedule: PriceSchedule;
  modelLabel: string;
  creditsPerUsd: number | null;
}) {
  // null en el servidor y durante la hidratación: sin hora local ni "Now".
  const minute = useCurrentMinute();
  const offset = Number.isFinite(schedule.utc_offset_minutes) ? schedule.utc_offset_minutes : 0;
  const vendorZone =
    schedule.timezone_label?.trim() ||
    (schedule.timezone ? `${schedule.timezone} (${gmtLabel(offset)})` : gmtLabel(offset));
  const timeOfDay = isTimeOfDay(schedule);
  const title = timeOfDay ? "Time-of-day pricing" : "Tiered pricing";
  const source = SCHEDULE_SOURCE[schedule.source] ?? schedule.source;
  const allDayRates = schedule.rates.filter((rate) => rate.period == null);

  const spans = schedule.periods.map(periodSpan);
  let vendorDayStart: number | null = null;
  let currentIndex = -1;
  let localFormat: Intl.DateTimeFormat | null = null;
  let viewer = "";
  if (minute !== null) {
    const vendorMinute = wrapDay(minute + offset);
    vendorDayStart = Math.floor((minute + offset) / DAY_MINUTES) * DAY_MINUTES - offset;
    currentIndex = spans.findIndex((span) => span !== null && spanContains(span, vendorMinute));
    localFormat = new Intl.DateTimeFormat("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    viewer = viewerZone(minute);
  }

  return (
    <section aria-label={`${title} of ${modelLabel}`} className="ta-fade-in space-y-3">
      <div className="space-y-0.5">
        <p className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-foreground">
          <IconClock size={13} className="shrink-0 text-muted" />
          {title}
          {source ? <span className="font-normal text-muted">· Source: {source}</span> : null}
        </p>
        <p className="text-xs text-foreground">
          {timeOfDay
            ? "The gateway bills each request at the rate in force when it is made."
            : "The gateway bills each request at the rate of its size (input tokens)."}
        </p>
        <p className="text-[11px] text-muted">
          {timeOfDay
            ? `Hours in ${vendorZone}${viewer ? ` and in your time zone (${viewer})` : ""}. `
            : ""}
          Prices per 1M tokens at cost; the model&apos;s row shows the standard rate.
        </p>
      </div>
      <ul className={`grid gap-3 ${timeOfDay ? "lg:grid-cols-2" : ""}`}>
        {schedule.periods.map((period, index) => {
          const span = spans[index];
          const now = index === currentIndex;
          const label = period.label || period.key || `Period ${index + 1}`;
          const own = schedule.rates.filter(
            (rate) => rate.period != null && rate.period === period.key,
          );
          return (
            <li
              key={period.key || index}
              aria-current={now ? "time" : undefined}
              className={`rounded-lg border bg-surface p-3 transition-colors duration-150 ${
                now ? "border-success/40 ring-1 ring-success/20" : "border-border-subtle"
              }`}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="text-sm font-semibold text-foreground">{label}</p>
                {now ? <Badge tone="success">Now</Badge> : null}
                <Badge tone="neutral">{period.off_peak ? "Off-peak" : "Standard"}</Badge>
              </div>
              <p className="mt-1 text-xs tabular-nums text-foreground">
                {span ? vendorRange(span) : `${period.start}–${period.end}`} {vendorZone}
              </p>
              {span && vendorDayStart !== null && localFormat ? (
                <p className="text-xs tabular-nums text-muted">
                  {localRange(span, vendorDayStart, localFormat)} your time
                </p>
              ) : null}
              {own.length > 0 ? (
                <RatesTable
                  rates={own}
                  caption={`${label} rates per 1M tokens, in USD and AI Credits`}
                  creditsPerUsd={creditsPerUsd}
                />
              ) : (
                <p className="mt-2 text-xs text-muted">
                  {allDayRates.length > 0
                    ? "Billed at the all-day rate."
                    : "No rate published for this period."}
                </p>
              )}
            </li>
          );
        })}
        {allDayRates.length > 0 ? (
          <li className="rounded-lg border border-border-subtle bg-surface p-3">
            <p className="text-sm font-semibold text-foreground">
              {timeOfDay ? "All day" : "Rates by request size"}
            </p>
            <p className="mt-1 text-xs text-muted">Applies at any time of day.</p>
            <RatesTable
              rates={allDayRates}
              caption="All-day rates per 1M tokens, in USD and AI Credits"
              creditsPerUsd={creditsPerUsd}
            />
          </li>
        ) : null}
      </ul>
    </section>
  );
}
