import {
  addPeriodDays,
  isPeriodDay,
  periodContext,
  periodDayCount,
  periodPresets,
  resolvePeriod,
  stepPeriod as shift,
} from "../inputs/period";
import type { DateRangeField, PeriodPreset, PeriodValue } from "./list-query";

/** The calendar settings shared by the picker and its URL field. */
export type PeriodOptions = {
  /** Latest day, inclusive, as YYYY-MM-DD or "today" in the period's time zone. */
  readonly max?: string;
  /** IANA time zone for relative dates. Defaults to UTC, on server and client alike. */
  readonly timeZone?: string;
  /** Pass the same instant to the server and the first browser render. Defaults to now. */
  readonly now?: Date;
} & (
  | { readonly openEnded?: boolean; readonly maxDays?: undefined }
  | {
      readonly openEnded?: false;
      /** Maximum number of calendar days, counting both ends. */
      readonly maxDays: number;
    }
);

export type PeriodDays = { readonly from?: string; readonly to?: string };

export const checkPeriodOptions = (options: PeriodOptions) => {
  if (options.openEnded && options.maxDays !== undefined) throw new RangeError("openEnded and maxDays cannot be combined");
  if (options.maxDays !== undefined && (!Number.isSafeInteger(options.maxDays) || options.maxDays < 1))
    throw new RangeError("maxDays must be a positive integer");
  if (options.max !== undefined && options.max !== "today" && (!isPeriodDay(options.max) || options.max < "0001-01-01"))
    throw new RangeError('max must be "today" or a calendar day (YYYY-MM-DD)');
  if (options.now !== undefined && !Number.isFinite(options.now.getTime())) throw new RangeError("now must be a valid Date");
  // Fail at declaration time, before an otherwise valid URL can be the first to encounter an unknown zone.
  if (options.timeZone !== undefined) new Intl.DateTimeFormat("en", { timeZone: options.timeZone });
};

/** One clock reading per operation. In particular a preset and its upper bound agree even at midnight. */
export const periodCalendar = (options: PeriodOptions) => {
  const clock = { now: options.now ?? new Date(), timeZone: options.timeZone ?? "UTC" };
  const { today } = periodContext(clock);
  return { clock, today, max: options.max === "today" ? today : options.max };
};

// Keep the app's code and label. Only the arithmetic of a known calendar preset comes from the shared helpers.
const builtIns = /* @__PURE__ */ (() => Object.values(periodPresets).map((preset) => (typeof preset === "function" ? preset() : preset)))();

/** No days for an app-specific code such as "never". A relative end is clipped, an explicit day never is. */
export const presetDays = (preset: PeriodPreset, calendar: ReturnType<typeof periodCalendar>): PeriodDays | undefined => {
  let days: PeriodDays;
  if (preset.resolve) days = preset.resolve(calendar.today);
  else {
    const resolved = resolvePeriod({ preset: preset.value }, builtIns, calendar.clock);
    if (!resolved) return undefined;
    days = { from: resolved.start ?? undefined, to: resolved.end ?? undefined };
  }
  if ((days.from !== undefined && !isPeriodDay(days.from)) || (days.to !== undefined && !isPeriodDay(days.to))) return {};
  return calendar.max && days.to && days.to > calendar.max ? { from: days.from, to: calendar.max } : days;
};

export const countDays = (from: string, to: string) => periodDayCount({ start: from, end: to });

/** Reconstruct a calendar unit truncated by the last allowed day, for its name and its neighbouring periods. */
export const completeUnit = (from: string, to: string, max?: string) => {
  if (to !== max || from === to) return to;
  const context = { today: to, weekStartsOn: 1 } as const;
  const week = periodPresets.thisWeek.resolve(context);
  if (week.start === from && isPeriodDay(week.end)) return week.end;
  return from.endsWith("-01") ? (periodPresets.thisMonth.resolve(context).end ?? to) : to;
};

/** The same check for a URL, an edited state, a required default and the panel's Apply action. */
export const allowedDays = (days: PeriodDays | undefined, options: PeriodOptions, max: string | undefined): boolean => {
  // An opaque application preset has no calendar span against which to check a day count.
  if (!days) return options.maxDays === undefined;
  const { from, to } = days;
  if (from !== undefined && (!isPeriodDay(from) || (max && from > max))) return false;
  if (to !== undefined && (!isPeriodDay(to) || (max && to > max))) return false;
  if (!from || !to) return !!options.openEnded && !!(from || to);
  return from <= to && (options.maxDays === undefined || countDays(from, to) <= options.maxDays);
};

// A domain code such as "never" can be valid without denoting a set of calendar days.
export const checkPeriod = (value: PeriodValue, options: PeriodOptions & { readonly presets: readonly PeriodPreset[] }) => {
  if (value.kind === "range") {
    const max = options.max === "today" ? periodCalendar(options).today : options.max;
    return allowedDays(value, options, max) ? { days: { from: value.from, to: value.to } } : undefined;
  }
  const preset = options.presets.find((candidate) => candidate.value === value.preset);
  if (!preset) return;
  const calendar = periodCalendar(options);
  const days = presetDays(preset, calendar);
  return allowedDays(days, options, calendar.max) ? { days } : undefined;
};

const monthIndex = (key: string) => Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7));

/**
 * The preceding or following span, or undefined when the field does not allow it.
 * Whole calendar months stay whole. Other spans keep their day count. An exact preset keeps its code.
 */
export function stepPeriod<P extends string>(
  value: PeriodValue<NoInfer<P>> | undefined,
  direction: -1 | 1,
  field: DateRangeField<P>,
): PeriodValue<P> | undefined {
  if (!value) return;
  const calendar = periodCalendar(field);
  const days = checkPeriod(value, { ...field, now: calendar.clock.now })?.days;
  if (!days?.from || !days.to) return;
  const start = days.from;
  const end = completeUnit(start, days.to, calendar.max);
  const step =
    start.endsWith("-01") && addPeriodDays(end, 1).endsWith("-01")
      ? { months: monthIndex(end) - monthIndex(start) + 1 }
      : { days: countDays(start, end) };
  const next = shift({ start, end }, step, direction);
  if (!isPeriodDay(next.start) || !isPeriodDay(next.end)) return;
  const from = next.start;
  const to = calendar.max && next.end > calendar.max ? calendar.max : next.end;
  if (!allowedDays({ from, to }, field, calendar.max)) return;
  const preset = field.presets.find((candidate) => {
    const dates = presetDays(candidate, calendar);
    return dates?.from === from && dates.to === to;
  });
  return preset ? { kind: "preset", preset: preset.value } : { kind: "range", from, to };
}
