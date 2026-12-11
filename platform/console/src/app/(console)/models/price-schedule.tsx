"use client";

/**
 * Precios por franja horaria y por tramo de contexto (spec 049, D-049-05) —
 * vista de la organización, siempre en AI Credits (specs 047/048: nunca USD
 * ni tokens consumidos).
 *
 * GET /api/models y GET /api/models/access traen por modelo
 * `cache_write_price_credits_per_m` y `price_schedule`: el PriceSchedule del
 * plano del proveedor con cada tarifa ya con el margen del tenant y
 * convertida a AI Credits por millón de tokens (`*_credits_per_m`,
 * middleware de créditos). Un API anterior a la 049 omite ambos campos:
 * `undefined` vale lo mismo que `null`. Contrato en lib/types.ts.
 *
 * Horas: `start`/`end` vienen en la hora del vendor y se interpretan con
 * `utc_offset_minutes` (el mismo desfase con el que el gateway factura);
 * `end` es exclusivo y puede cruzar la medianoche, así que se muestra
 * `end - 1 min` ("08:00" → "21:00" = 08:00–20:59). La hora local (zona del
 * navegador vía Intl) y el badge "Now" dependen del reloj y de la zona del
 * navegador: salen de useSyncExternalStore con snapshot de servidor `null`,
 * así que nunca se calculan en un render del servidor ni durante la
 * hidratación (React #418) — solo en el navegador, con los datos ya cargados.
 */
import { useCallback, useId, useState, useSyncExternalStore } from "react";
import { Badge } from "@/components/ui";
import { IconChevronDown, IconClock } from "@/components/icons";
import { CREDITS_UNIT, creditsNumber } from "@/lib/format";
import type {
  ModelPricingExtras,
  PriceSchedule,
  PriceSchedulePeriod,
  PriceScheduleRate,
} from "@/lib/types";

/** The row's price schedule, or null when absent (older API), null or
 *  without rates. */
export function priceScheduleOf(row: ModelPricingExtras): PriceSchedule | null {
  const schedule = row.price_schedule ?? null;
  if (schedule === null || typeof schedule !== "object") return null;
  const periods = Array.isArray(schedule.periods) ? schedule.periods : [];
  const rates = Array.isArray(schedule.rates) ? schedule.rates : [];
  if (rates.length === 0) return null;
  return { ...schedule, periods, rates };
}

/** Sin períodos solo quedan tramos de contexto: no es precio por hora. */
function scheduleTitle(schedule: PriceSchedule): string {
  return schedule.periods.length > 0 ? "Time-of-day pricing" : "Tiered pricing";
}

// --- Horas ----------------------------------------------------------------------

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

/** The same hours in the browser's time zone: "18:00–06:59". `dayStart` is
 *  the vendor's midnight of today, in epoch minutes. */
function localRange(span: Span, dayStart: number, format: Intl.DateTimeFormat): string {
  const first = (dayStart + span.start) * MINUTE_MS;
  const last = first + (span.minutes - 1) * MINUTE_MS;
  return `${format.format(first)}–${format.format(last)}`;
}

/** Browser time zone for the header: "America/Costa Rica, GMT-6". */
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

const TOKEN_COUNT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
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

function RatesTable({ rates, caption }: { rates: PriceScheduleRate[]; caption: string }) {
  const tiered = rates.some((rate) => rate.min_tokens != null || rate.max_tokens != null);
  const sorted = [...rates].sort(byTier);
  const head = "py-1 pr-3 text-left text-[11px] font-medium text-muted";
  const cell = "py-1.5 pr-3 tabular-nums text-foreground";
  return (
    <table className="mt-2 w-full border-collapse text-xs">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          {tiered ? (
            <th scope="col" className={head}>
              Request size
            </th>
          ) : null}
          <th scope="col" className={head}>Input</th>
          <th scope="col" className={head}>Output</th>
          <th scope="col" className={head}>Cache read</th>
          <th scope="col" className={head}>Cache write</th>
        </tr>
      </thead>
      <tbody>
        {sorted.map((rate, index) => (
          <tr key={index} className="border-t border-border-subtle">
            {tiered ? (
              <th scope="row" className="py-1.5 pr-3 text-left font-normal text-muted">
                {tierLabel(rate)}
              </th>
            ) : null}
            <td className={cell}>{creditsNumber(rate.input_credits_per_m)}</td>
            <td className={cell}>{creditsNumber(rate.output_credits_per_m)}</td>
            <td className={cell}>{creditsNumber(rate.cache_read_credits_per_m)}</td>
            <td className={cell}>{creditsNumber(rate.cache_write_credits_per_m)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// --- Componentes públicos -------------------------------------------------------------

/** Rows of one table whose breakdown is open, plus stable ids for
 *  aria-controls (unique per table: the same model can appear in the
 *  catalog and in Model access on the same page). */
export function useExpandedRows(): {
  isOpen: (rowKey: string) => boolean;
  toggle: (rowKey: string) => void;
  detailId: (rowKey: string) => string;
} {
  const base = useId();
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback((rowKey: string) => {
    setOpen((previous) => {
      const next = new Set(previous);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  }, []);
  return {
    isOpen: (rowKey) => open.has(rowKey),
    toggle,
    detailId: (rowKey) => `${base}-price-schedule-${rowKey.replace(/\s+/g, "_")}`,
  };
}

/** "Time-of-day pricing" / "Tiered pricing" badge + the disclosure button,
 *  for the Model cell. */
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
  const timeOfDay = schedule.periods.length > 0;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      <span
        title={
          timeOfDay
            ? "This row shows the standard rate. The rate in force depends on the time of day."
            : "This row shows the standard rate. The rate in force depends on the request size."
        }
      >
        <Badge tone="info">
          {timeOfDay ? <IconClock size={11} className="shrink-0" /> : null}
          {scheduleTitle(schedule)}
        </Badge>
      </span>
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

/** Detail row under the model's row (hidden until opened). The breakdown —
 *  and its clock — only mounts while the row is open. */
export function PriceScheduleRow({
  id,
  colSpan,
  schedule,
  modelLabel,
  open,
  muted = false,
}: {
  id: string;
  colSpan: number;
  schedule: PriceSchedule;
  modelLabel: string;
  open: boolean;
  /** Same dimming as a retired model's row. */
  muted?: boolean;
}) {
  return (
    <tr id={id} hidden={!open} className={muted ? "opacity-60" : undefined}>
      <td colSpan={colSpan} className="border-b border-border-subtle bg-surface-alt/40 px-4 py-4">
        {open ? <PriceScheduleBreakdown schedule={schedule} modelLabel={modelLabel} /> : null}
      </td>
    </tr>
  );
}

/** Every period with its hours (vendor time + the viewer's local time), its
 *  rates in AI Credits per 1M tokens and which one is in force now. */
export function PriceScheduleBreakdown({
  schedule,
  modelLabel,
}: {
  schedule: PriceSchedule;
  modelLabel: string;
}) {
  // null en el servidor y durante la hidratación: sin hora local ni "Now".
  const minute = useCurrentMinute();
  const offset = Number.isFinite(schedule.utc_offset_minutes) ? schedule.utc_offset_minutes : 0;
  const vendorZone =
    schedule.timezone_label?.trim() ||
    (schedule.timezone ? `${schedule.timezone} (${gmtLabel(offset)})` : gmtLabel(offset));
  const title = scheduleTitle(schedule);
  const timeOfDay = schedule.periods.length > 0;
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
        <p className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <IconClock size={13} className="shrink-0 text-muted" />
          {title}
        </p>
        <p className="text-xs text-foreground">
          This model is billed at the rate in force when each request is made.
        </p>
        <p className="text-[11px] text-muted">
          {timeOfDay
            ? `Hours in ${vendorZone}${viewer ? ` and in your time zone (${viewer})` : ""}. `
            : ""}
          Rates in {CREDITS_UNIT} per 1M tokens; the row above shows the standard rate.
        </p>
      </div>
      <ul className={`grid gap-3 ${timeOfDay ? "lg:grid-cols-2" : ""}`}>
        {schedule.periods.map((period, index) => {
          const span = spans[index];
          const current = index === currentIndex;
          const label = period.label || period.key || `Period ${index + 1}`;
          const own = schedule.rates.filter((rate) => rate.period != null && rate.period === period.key);
          return (
            <li
              key={period.key || index}
              aria-current={current ? "time" : undefined}
              className={`rounded-lg border bg-surface p-3 transition-colors duration-150 ${
                current ? "border-accent-border ring-1 ring-accent-ring" : "border-border-subtle"
              }`}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="text-sm font-semibold text-foreground">{label}</p>
                {current ? <Badge tone="accent">Now</Badge> : null}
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
                <RatesTable rates={own} caption={`${label} rates in ${CREDITS_UNIT} per 1M tokens`} />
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
            <RatesTable rates={allDayRates} caption={`All-day rates in ${CREDITS_UNIT} per 1M tokens`} />
          </li>
        ) : null}
      </ul>
    </section>
  );
}
