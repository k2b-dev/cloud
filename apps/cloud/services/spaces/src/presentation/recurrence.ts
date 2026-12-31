import { type DateContext, dates, i18n } from "@k2b/stdlib";
import type { Recurrence, SpaceItem, UpdateItem } from "../contracts";

export type RecurrencePreset = "never" | "daily" | "weekly" | "monthly" | "yearly" | "custom";
export type RecurrenceFrequency = "daily" | "weekly" | "monthly" | "yearly";
export type RecurrenceEndMode = "never" | "on" | "after";

export type RecurrenceFormState = {
  preset: RecurrencePreset;
  frequency: RecurrenceFrequency;
  interval: number;
  byDay: string[];
  endMode: RecurrenceEndMode;
  until: string;
  count: number | null;
};

export type RecurrenceSummaryOptions = {
  startsAt?: string | null;
  allDay?: boolean;
  dateConfig?: DateContext;
};

const FREQ_TO_PRESET: Record<string, RecurrencePreset> = {
  DAILY: "daily",
  WEEKLY: "weekly",
  MONTHLY: "monthly",
  YEARLY: "yearly",
};

const PRESET_TO_FREQ: Record<Exclude<RecurrencePreset, "never">, string> = {
  daily: "DAILY",
  weekly: "WEEKLY",
  monthly: "MONTHLY",
  yearly: "YEARLY",
  custom: "WEEKLY",
};

export const recurrenceMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      doesNotRepeat: "Does not repeat",
      singleEvent: "Single event only.",
      daily: "Daily",
      dailyDescription: "Repeats every day.",
      weekly: "Weekly",
      weeklyDescription: "Repeats on this weekday.",
      monthly: "Monthly",
      monthlyDescription: "Repeats on this day of the month.",
      yearly: "Yearly",
      yearlyDescription: "Repeats on this date each year.",
      custom: "Custom",
      customDescription: "Choose frequency and interval.",
      every: ({ value }: { value: string; frequency: RecurrenceFrequency; interval: number }) => `Repeats every ${value}`,
      everyOn: ({ value, weekdays }: { value: string; weekdays: string; frequency: RecurrenceFrequency; interval: number }) =>
        `Repeats every ${value} on ${weekdays}`,
      everyWeekdays: ({ weekdays }: { weekdays: string }) => `Repeats every ${weekdays}`,
      onDay: ({ day }: { day: string }) => ` on day ${day}`,
      annuallyOnDate: ({ date }: { date: string }) => ` on ${date}`,
      at: ({ time }: { time: string }) => ` at ${time}`,
      until: ({ date }: { date: string }) => ` until ${date}`,
      occurrences: ({ count }: { count: number }) => ` for ${count} ${count === 1 ? "occurrence" : "occurrences"}`,
      everyDays: ({ interval }: { interval: number }) => (interval === 1 ? "Every day" : `Every ${interval} days`),
      everyWeeksOn: ({ interval, weekdays }: { interval: number; weekdays: string }) =>
        interval === 1 ? `Every ${weekdays}` : `Every ${interval === 2 ? "two" : interval} weeks on ${weekdays}`,
      everyMonthsOn: ({ interval, day }: { interval: number; day: number }) =>
        interval === 1 ? `Every month on day ${day}` : `Every ${interval} months on day ${day}`,
      everyYearsOn: ({ interval, date }: { interval: number; date: string }) =>
        interval === 1 ? `Every year on ${date}` : `Every ${interval} years on ${date}`,
      lastOn: ({ date }: { date: string }) => `, last on ${date}`,
      eventCount: ({ count }: { count: number }) => `, ${count} ${count === 1 ? "event" : "events"}`,
    },
    de: {
      doesNotRepeat: "Keine Wiederholung",
      singleEvent: "Ein einzelner Termin.",
      daily: "Täglich",
      dailyDescription: "Wird jeden Tag wiederholt.",
      weekly: "Wöchentlich",
      weeklyDescription: "Wird an diesem Wochentag wiederholt.",
      monthly: "Monatlich",
      monthlyDescription: "Wird an diesem Tag des Monats wiederholt.",
      yearly: "Jährlich",
      yearlyDescription: "Wird jedes Jahr an diesem Datum wiederholt.",
      custom: "Benutzerdefiniert",
      customDescription: "Häufigkeit und Abstand festlegen.",
      every: ({ value, frequency, interval }) =>
        interval > 1
          ? `Wiederholt sich alle ${value}`
          : frequency === "daily"
            ? "Wiederholt sich jeden Tag"
            : frequency === "weekly"
              ? "Wiederholt sich jede Woche"
              : frequency === "monthly"
                ? "Wiederholt sich jeden Monat"
                : "Wiederholt sich jedes Jahr",
      everyOn: ({ value, weekdays, frequency, interval }) =>
        frequency === "weekly" && interval === 1
          ? `Wiederholt sich jeden ${weekdays}`
          : `Wiederholt sich ${interval > 1 ? `alle ${value}` : frequency === "daily" ? "jeden Tag" : frequency === "monthly" ? "jeden Monat" : "jedes Jahr"} am ${weekdays}`,
      everyWeekdays: ({ weekdays }) => `Wiederholt sich jeden ${weekdays}`,
      onDay: ({ day }) => ` am ${day}.`,
      annuallyOnDate: ({ date }) => ` am ${date}`,
      at: ({ time }) => ` um ${time} Uhr`,
      until: ({ date }) => ` bis ${date}`,
      occurrences: ({ count }) => ` für ${count} ${count === 1 ? "Termin" : "Termine"}`,
      everyDays: ({ interval }) => (interval === 1 ? "Jeden Tag" : `Alle ${interval} Tage`),
      everyWeeksOn: ({ interval, weekdays }) =>
        interval === 1 ? `Jeden ${weekdays}` : `Alle ${interval === 2 ? "zwei" : interval} Wochen am ${weekdays}`,
      everyMonthsOn: ({ interval, day }) => (interval === 1 ? `Jeden Monat am ${day}.` : `Alle ${interval} Monate am ${day}.`),
      everyYearsOn: ({ interval, date }) => (interval === 1 ? `Jedes Jahr am ${date}` : `Alle ${interval} Jahre am ${date}`),
      lastOn: ({ date }) => `, zuletzt am ${date}`,
      eventCount: ({ count }) => `, ${count} ${count === 1 ? "Termin" : "Termine"}`,
    },
  },
});

const recurrenceText = (dateConfig?: DateContext) => recurrenceMessages.resolve(dateConfig?.locale ? [dateConfig.locale] : []).t;

export const weekdayOptions = (dateConfig?: DateContext) => {
  const ids = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;
  const context = { ...dateConfig, timeZone: dateConfig?.timeZone ?? "UTC" };
  const monday = new Date("2024-01-01T12:00:00Z");
  return ids.map((id, index) => {
    const date = dates.addDays(monday, index, context);
    const fullLabel = dates.formatWeekdayLong(date, context);
    return { id, label: fullLabel.slice(0, 1), fullLabel };
  });
};

export const recurrencePresetOptions = (dateConfig?: DateContext) => {
  const t = recurrenceText(dateConfig);
  return [
    { id: "never", label: t.doesNotRepeat, description: t.singleEvent, icon: "ti ti-calendar-event" },
    { id: "daily", label: t.daily, description: t.dailyDescription, icon: "ti ti-repeat" },
    { id: "weekly", label: t.weekly, description: t.weeklyDescription, icon: "ti ti-calendar-week" },
    { id: "monthly", label: t.monthly, description: t.monthlyDescription, icon: "ti ti-calendar-month" },
    { id: "yearly", label: t.yearly, description: t.yearlyDescription, icon: "ti ti-calendar" },
    { id: "custom", label: t.custom, description: t.customDescription, icon: "ti ti-adjustments" },
  ];
};

/** The weekday of a calendar day, as a rule names it. */
export const weekdayId = (day: string): string => ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][new Date(`${day}T12:00:00Z`).getUTCDay()]!;

/**
 * How often an event repeats and until when, in one sentence a form shows under its fields: "Every two weeks on
 * Thursday, last on March 25, 2027". `day` is the calendar day of the first event; without weekdays its own counts.
 */
export const repeatSentence = (state: RecurrenceFormState, day: string, locale?: string): string => {
  if (state.preset === "never" || !day) return "";
  const t = recurrenceText({ locale });
  const { frequency, interval } = state;
  const say = (date: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale ?? "en", { ...options, timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
  const chosen = state.byDay.length > 0 ? state.byDay : [weekdayId(day)];
  const weekdays = i18n.formatList(
    weekdayOptions({ locale })
      .filter((option) => chosen.includes(option.id))
      .map((option) => option.fullLabel),
    locale,
  );
  const every =
    frequency === "daily"
      ? t.everyDays({ interval })
      : frequency === "weekly"
        ? t.everyWeeksOn({ interval, weekdays })
        : frequency === "monthly"
          ? t.everyMonthsOn({ interval, day: Number(day.slice(8)) })
          : t.everyYearsOn({ interval, date: say(day, { day: "numeric", month: "long" }) });
  const end =
    state.endMode === "on" && state.until
      ? t.lastOn({ date: say(state.until, { day: "numeric", month: "long", year: "numeric" }) })
      : state.endMode === "after" && state.count
        ? t.eventCount({ count: state.count })
        : "";
  return `${every}${end}`;
};

export const emptyRecurrenceState = (): RecurrenceFormState => ({
  preset: "never",
  frequency: "weekly",
  interval: 1,
  byDay: [],
  endMode: "never",
  until: "",
  count: null,
});

const parseRrule = (rrule: string) =>
  Object.fromEntries(
    rrule
      .split(";")
      .map((part) => part.split("="))
      .filter((part): part is [string, string] => Boolean(part[0] && part[1]))
      .map(([key, value]) => [key.toUpperCase(), value]),
  );

export const recurrenceToFormState = (recurrence: UpdateItem["recurrence"], dateConfig?: DateContext): RecurrenceFormState => {
  if (!recurrence?.rrule) return emptyRecurrenceState();
  const parts = parseRrule(recurrence.rrule);
  const frequency = (FREQ_TO_PRESET[parts.FREQ ?? ""] ?? "weekly") as RecurrenceFrequency;
  const interval = parts.INTERVAL ? Number(parts.INTERVAL) : 1;
  const byDay = parts.BYDAY?.split(",").filter(Boolean) ?? [];
  const preset = interval > 1 || byDay.length > 0 ? "custom" : frequency;
  const count = parts.COUNT ? Number(parts.COUNT) : null;
  return {
    preset,
    frequency,
    interval: Number.isFinite(interval) && interval > 0 ? interval : 1,
    byDay,
    endMode: parts.UNTIL ? "on" : count ? "after" : "never",
    until: parts.UNTIL ? lastDay(parts.UNTIL, recurrence.dtstart, dateConfig) : "",
    count: count && Number.isFinite(count) ? count : null,
  };
};

export const recurrenceFromFormState = (state: RecurrenceFormState, startsAt: string, dateConfig?: DateContext): Recurrence | null => {
  if (state.preset === "never") return null;
  const freq = state.preset === "custom" ? PRESET_TO_FREQ[state.frequency] : PRESET_TO_FREQ[state.preset];
  const parts = [`FREQ=${freq}`];
  if (state.preset === "custom" && state.interval > 1) parts.push(`INTERVAL=${Math.floor(state.interval)}`);
  if (state.preset === "custom" && state.frequency === "weekly" && state.byDay.length > 0) parts.push(`BYDAY=${state.byDay.join(",")}`);
  if (state.endMode === "on" && state.until) parts.push(`UNTIL=${dateInputToUntil(state.until, dateConfig)}`);
  if (state.endMode === "after" && state.count && state.count > 0) parts.push(`COUNT=${Math.floor(state.count)}`);
  return { rrule: parts.join(";"), dtstart: startsAt ? new Date(startsAt).toISOString() : null, exdate: [] };
};

const validDate = (value: string | null | undefined): Date | null => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const formatStartTime = (value: string | null | undefined, date: Date, dateConfig?: DateContext): string => {
  const localTime = dateConfig?.timeZone ? undefined : value?.match(/^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/)?.[1];
  return localTime ?? dates.formatTime(date, dateConfig);
};

const dateInputInstant = (value: string, dateConfig?: DateContext): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  try {
    return new Date(
      dateConfig?.timeZone
        ? dates.zonedDateTimeToInstant(`${value}T12:00:00`, dateConfig.timeZone, { disambiguation: "compatible" })
        : `${value}T12:00:00.000Z`,
    );
  } catch {
    return null;
  }
};

export const summarizeRecurrenceState = (state: RecurrenceFormState, options: RecurrenceSummaryOptions = {}): string | null => {
  if (state.preset === "never") return null;
  const startsAt = validDate(options.startsAt);
  const t = recurrenceText(options.dateConfig);
  const until = state.endMode === "on" ? dateInputInstant(state.until, options.dateConfig) : null;
  const weekdayMap: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
  const byWeekday = state.byDay.map((day) => weekdayMap[day]).filter((day): day is number => day !== undefined);
  if (state.frequency === "weekly" && byWeekday.length === 0 && startsAt) byWeekday.push(startsAt.getUTCDay());
  const parts = dates.formatRecurrenceParts(
    {
      freq: state.frequency,
      interval: Math.max(1, Math.floor(state.interval)),
      ...(byWeekday.length > 0 ? { byWeekday } : {}),
      ...(until ? { until } : {}),
      ...(state.endMode === "after" && state.count ? { count: state.count } : {}),
    },
    options.dateConfig,
  );
  const interval = Math.max(1, Math.floor(state.interval));
  const longWeekdays = i18n.formatList(
    state.byDay.map((day) => weekdayOptions(options.dateConfig).find((option) => option.id === day)?.fullLabel ?? day),
    options.dateConfig?.locale,
  );
  let base =
    state.frequency === "weekly" && interval === 1 && (longWeekdays || startsAt)
      ? t.everyWeekdays({ weekdays: longWeekdays || dates.formatWeekdayLong(startsAt!, options.dateConfig) })
      : parts.weekdays
        ? t.everyOn({ value: parts.every, weekdays: parts.weekdays, frequency: state.frequency, interval })
        : t.every({ value: parts.every, frequency: state.frequency, interval });
  if (state.frequency === "monthly" && startsAt) base += t.onDay({ day: dates.formatDayNumber(startsAt, options.dateConfig) });
  if (state.frequency === "yearly" && startsAt) {
    const date = new Intl.DateTimeFormat(options.dateConfig?.locale ?? "en", {
      day: "numeric",
      month: "long",
      timeZone: options.dateConfig?.timeZone ?? "UTC",
    }).format(startsAt);
    base += t.annuallyOnDate({ date });
  }
  const time = !options.allDay && startsAt ? t.at({ time: formatStartTime(options.startsAt, startsAt, options.dateConfig) }) : "";
  const end = parts.until
    ? t.until({
        date: new Intl.DateTimeFormat(options.dateConfig?.locale ?? "en", {
          weekday: "short",
          day: "numeric",
          month: "short",
          year: "numeric",
          timeZone: options.dateConfig?.timeZone ?? "UTC",
        }).format(until!),
      })
    : parts.count
      ? t.occurrences({ count: parts.count })
      : "";
  return `${base}${time}${end}`;
};

export const summarizeRecurrence = (recurrence: Recurrence | null | undefined, options: RecurrenceSummaryOptions = {}): string | null =>
  summarizeRecurrenceState(recurrenceToFormState(recurrence, options.dateConfig), options);

const compactUtc = (date: Date): string =>
  `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, "0")}${String(date.getUTCDate()).padStart(2, "0")}T${String(
    date.getUTCHours(),
  ).padStart(2, "0")}${String(date.getUTCMinutes()).padStart(2, "0")}${String(date.getUTCSeconds()).padStart(2, "0")}Z`;

/** The moment an `UNTIL` names. A day alone counts to its last second, as where the dates of a series are calculated. */
const untilInstant = (until: string): Date | null =>
  validDate(
    until
      .replace(/^(\d{4})(\d{2})(\d{2})$/, "$1$2$3T235959Z")
      .replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, "$1-$2-$3T$4:$5:$6Z"),
  );

/**
 * The last day on which an event of the series can start, in the person's zone. A boundary before the hour of the events
 * ends the series the day before, such as the moment a series was split at.
 */
const lastDay = (until: string, dtstart: string | null | undefined, dateConfig?: DateContext): string => {
  if (/^\d{8}$/.test(until)) return `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6)}`;
  const date = untilInstant(until);
  if (!date) return "";
  const wall = (instant: string) => dates.instantToZonedInput(instant, dateConfig?.timeZone ?? "UTC");
  const [day = "", time = ""] = wall(date.toISOString()).split("T");
  const before = dtstart && time < wall(dtstart).slice(11);
  return before ? new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10) : day;
};

const dateInputToUntil = (value: string, dateConfig?: DateContext): string => {
  if (dateConfig?.timeZone) {
    return compactUtc(new Date(dates.zonedDateTimeToInstant(`${value}T23:59:59`, dateConfig.timeZone, { disambiguation: "compatible" })));
  }
  return compactUtc(new Date(`${value}T23:59:59.999Z`));
};

type ReadRecurrence = Pick<NonNullable<UpdateItem["recurrence"]>, "rrule" | "dtstart"> | null;

/**
 * Whether an event still repeats as somebody read it, `null` being an event that does not repeat. What counts is what
 * the rule says to a person in their zone, not how it is written: how often, on which weekdays, how many events and the
 * last day. A rule that only moved along with its series is the same one: its weekday and its end move with the start.
 * The dates taken out of a series do not count.
 */
export const sameRecurrence = (read: ReadRecurrence, current: ReadRecurrence, dateConfig?: DateContext): boolean => {
  if (!read || !current) return !read && !current;
  if (read.rrule === current.rrule) return true;
  const context = { ...dateConfig, timeZone: dateConfig?.timeZone ?? "UTC" };
  const said = (recurrence: NonNullable<ReadRecurrence>) => {
    const rrule = recurrence.rrule.toUpperCase().replace(/\s/g, "");
    // A program may send the rule alone.
    const start = recurrence.dtstart ?? current.dtstart ?? read.dtstart;
    const state = recurrenceToFormState({ rrule, dtstart: start }, context);
    const days = [...new Set(state.byDay)].sort().join();
    const end = untilInstant(parseRrule(rrule).UNTIL ?? "");
    return {
      ...state,
      days,
      // The weekday of the start alone is the one a rule without weekdays has.
      ownDays: start && days === weekdayId(dates.formatDateKey(new Date(start), context)) ? "" : days,
      span: start && end ? end.getTime() - Date.parse(start) : null,
    };
  };
  const [one, other] = [said(read), said(current)];
  return (
    one.frequency === other.frequency &&
    one.interval === other.interval &&
    one.count === other.count &&
    (one.days === other.days || one.ownDays === other.ownDays) &&
    (one.until === other.until || (one.span !== null && one.span === other.span))
  );
};

/** How an item repeats, since when and without which dates. `null` is an item that does not repeat. */
export type Repetition = { rrule: string; dtstart?: string | null; exdate?: readonly string[] } | null;

/** How an item repeats, with the start that a program can leave out. */
export const repetitionOf = (item: Pick<SpaceItem, "recurrence" | "startsAt">): Recurrence | null =>
  item.recurrence && { ...item.recurrence, dtstart: item.recurrence.dtstart ?? item.startsAt };

const instantsOf = (dates: readonly string[] | undefined) => new Set(dates?.map((date) => Date.parse(date)));
/**
 * Whether a series was moved since it was seen. It begins somewhere else, or it begins there again with another event: the
 * first ones were deleted, and the next one went to their place with all others. The deleted dates go along with it, so
 * one of them now lies before the start, or the start is no deleted date any more. Without `exdate` only the start counts.
 */
export const isSeriesMoved = (seen: Repetition, now: Repetition): boolean => {
  if (!seen?.dtstart || !now?.dtstart) return false;
  const start = Date.parse(seen.dtstart);
  if (Date.parse(now.dtstart) !== start) return true;
  if (!seen.exdate) return false;
  const [before, after] = [instantsOf(seen.exdate), instantsOf(now.exdate)];
  if (before.has(start) && !after.has(start)) return true;
  return [...after].some((date) => date < start && !before.has(date));
};

/**
 * What a request says about the series it names an event of. Of the dates taken out, only those up to the start can say
 * that the series was moved, and a series can have a thousand of them.
 */
export const seenSeries = (seen: Repetition | undefined): Recurrence | undefined =>
  seen
    ? {
        rrule: seen.rrule,
        dtstart: seen.dtstart,
        exdate: (seen.exdate ?? []).filter((date) => seen.dtstart && Date.parse(date) <= Date.parse(seen.dtstart)),
      }
    : undefined;

/**
 * Whether a time names the same event of a series as when somebody read it: the series repeats as it did, and from the
 * same moment on. A series that only moved is another one here, because its events stand at other times. Dates that were
 * taken out do not count. A start that nobody named is no other one.
 */
export const sameSeries = (seen: Repetition, now: Repetition, dateConfig?: DateContext): boolean =>
  sameRecurrence(seen, now, dateConfig) && !isSeriesMoved(seen, now);
