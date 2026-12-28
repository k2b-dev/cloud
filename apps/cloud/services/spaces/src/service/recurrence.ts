import { type DateContext, dates } from "@k2b/stdlib";

export type RecurringFrequency = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

export type RecurrenceRule = {
  freq: RecurringFrequency;
  interval: number;
  count?: number;
  until?: Date;
  byDay?: number[];
};

export type RecurringEvent = {
  id: string;
  title: string;
  start: string | Date;
  end: string | Date;
  allDay?: boolean;
  recurrence?: {
    rrule: string;
    dtstart?: string | Date;
    exdate?: Array<string | Date>;
  };
};

export type RecurringOverride = Omit<RecurringEvent, "recurrence"> & {
  recurringEventId: string;
  recurrenceId: string | Date;
};

export type ExpandedRecurringEvent = RecurringEvent & {
  recurringInstance?: {
    isRecurringInstance: true;
    recurringEventId: string;
    recurrenceId: string;
    originalStart: string;
    originalEnd: string;
  };
};

type ExpandRecurringEventsParams = {
  requireComplete?: boolean;
  events: RecurringEvent[];
  overrides?: RecurringOverride[];
  rangeStart: string | Date;
  rangeEnd: string | Date;
  expansionLimit?: number;
  generationLimit?: number;
  dateConfig?: DateContext;
};

export type ResolvedRecurringOccurrence = {
  recurrenceId: string;
  start: string;
  end: string;
  allDay: boolean;
};

export type SplitRecurringEvent = {
  previousRrule: string;
  previousExdate: string[];
  nextRrule: string;
};

export class CalendarReadLimitError extends Error {}
const DEFAULT_EXPANSION_LIMIT = 2000;
export const MAX_OCCURRENCE_LOOKUP_STEPS = 10_000;
const SUPPORTED_RRULE_PARTS = new Set(["FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY"]);
const WEEKDAY_INDEX: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

const toDate = (value: string | Date): Date => (value instanceof Date ? new Date(value) : new Date(value));
const toIso = (date: Date): string => date.toISOString();
const sameInstantKey = (value: string | Date): string => toIso(toDate(value));
const compactUtc = (date: Date): string =>
  `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, "0")}${String(date.getUTCDate()).padStart(2, "0")}T${String(
    date.getUTCHours(),
  ).padStart(2, "0")}${String(date.getUTCMinutes()).padStart(2, "0")}${String(date.getUTCSeconds()).padStart(2, "0")}Z`;

const addWallTime = (
  date: Date,
  context: DateContext | undefined,
  options: { years?: number; months?: number; weeks?: number; days?: number },
): Date => {
  if (context?.timeZone) {
    return new Date(dates.addZonedInstant(date, { timeZone: context.timeZone, ...options, disambiguation: "compatible" }));
  }
  return new Date(
    date.getFullYear() + (options.years ?? 0),
    date.getMonth() + (options.months ?? 0),
    date.getDate() + (options.weeks ?? 0) * 7 + (options.days ?? 0),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
    date.getMilliseconds(),
  );
};

const parseUntil = (value: string): Date => {
  let parsed: Date;
  let expectedDateKey: string | undefined;
  if (/^\d{8}T\d{6}Z$/.test(value)) {
    const year = value.slice(0, 4);
    const month = value.slice(4, 6);
    const day = value.slice(6, 8);
    const hour = value.slice(9, 11);
    const minute = value.slice(11, 13);
    const second = value.slice(13, 15);
    parsed = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
    expectedDateKey = value;
  } else if (/^\d{8}$/.test(value)) {
    parsed = new Date(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T23:59:59.999Z`);
    expectedDateKey = value;
  } else {
    parsed = new Date(value);
  }
  if (Number.isNaN(parsed.getTime())) throw new Error("Recurrence UNTIL must be a valid date");
  if (
    expectedDateKey &&
    (expectedDateKey.length === 8 ? compactUtc(parsed).slice(0, 8) !== expectedDateKey : compactUtc(parsed) !== expectedDateKey)
  ) {
    throw new Error("Recurrence UNTIL must be a valid date");
  }
  return parsed;
};

export const parseRecurrenceRule = (rrule: string): RecurrenceRule => {
  const parts = new Map<string, string>();
  for (const rawPart of rrule.split(";")) {
    const part = rawPart.trim();
    if (!part) continue;
    const separator = part.indexOf("=");
    if (separator <= 0 || separator === part.length - 1) throw new Error("Recurrence rule contains an invalid part");
    const key = part.slice(0, separator).trim().toUpperCase();
    const value = part
      .slice(separator + 1)
      .trim()
      .toUpperCase();
    if (!SUPPORTED_RRULE_PARTS.has(key)) throw new Error(`Recurrence rule part ${key} is not supported`);
    if (parts.has(key)) throw new Error(`Recurrence rule contains duplicate ${key}`);
    parts.set(key, value);
  }

  const freq = parts.get("FREQ") as RecurringFrequency | undefined;
  if (!freq || !["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) {
    throw new Error("Recurrence rule requires FREQ=DAILY|WEEKLY|MONTHLY|YEARLY");
  }

  const interval = Number(parts.get("INTERVAL") ?? "1");
  if (!Number.isInteger(interval) || interval < 1) {
    throw new Error("Recurrence INTERVAL must be a positive integer");
  }

  const countRaw = parts.get("COUNT");
  const count = countRaw === undefined ? undefined : Number(countRaw);
  if (count !== undefined && (!Number.isInteger(count) || count < 1)) {
    throw new Error("Recurrence COUNT must be a positive integer");
  }

  const byDayParts = parts.get("BYDAY")?.split(",") ?? [];
  if (byDayParts.some((day) => WEEKDAY_INDEX[day] === undefined)) {
    throw new Error("Recurrence BYDAY must contain valid weekdays");
  }
  if (byDayParts.length > 0 && freq !== "WEEKLY") {
    throw new Error("Recurrence BYDAY is only supported for weekly rules");
  }
  const byDay = byDayParts.map((day) => WEEKDAY_INDEX[day]!).filter((day, index, days) => days.indexOf(day) === index);

  return {
    freq,
    interval,
    count,
    until: parts.has("UNTIL") ? parseUntil(parts.get("UNTIL")!) : undefined,
    byDay: byDay && byDay.length > 0 ? byDay : undefined,
  };
};

/**
 * Whether a weekly rule gives other dates when weeks begin on `weekStart` instead of Sunday, as they do here. They do
 * only when it leaves out weeks and the first day of the week separates its days, which include the day of the start.
 */
export const weekStartMatters = (rule: RecurrenceRule, days: number[], weekStart: number): boolean =>
  rule.freq === "WEEKLY" && rule.interval > 1 && days.some((day) => day < weekStart) && days.some((day) => day >= weekStart);

const zonedWeekday = (date: Date, context?: DateContext): number => {
  if (!context?.timeZone) return date.getDay();
  const key = dates.formatDateKey(date, context);
  const [year = "1970", month = "1", day = "1"] = key.split("-");
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))).getUTCDay();
};

const nextCursor = (date: Date, rule: RecurrenceRule, context?: DateContext): Date => {
  if (rule.freq === "DAILY") return addWallTime(date, context, { days: rule.interval });
  if (rule.freq === "WEEKLY") return addWallTime(date, context, { weeks: rule.interval });
  if (rule.freq === "MONTHLY") return addWallTime(date, context, { months: rule.interval });
  return addWallTime(date, context, { years: rule.interval });
};

const weeklyCandidates = (weekStart: Date, rule: RecurrenceRule, fallbackDay: number, context?: DateContext): Date[] => {
  const days = rule.byDay ?? [fallbackDay];
  return days
    .map((day) => addWallTime(weekStart, context, { days: day - zonedWeekday(weekStart, context) }))
    .sort((a, b) => a.getTime() - b.getTime());
};

const overlapsRange = (start: Date, end: Date, rangeStart: Date, rangeEnd: Date): boolean => start < rangeEnd && end > rangeStart;

export const expandRecurringEvents = (params: ExpandRecurringEventsParams): ExpandedRecurringEvent[] => {
  const rangeStart = toDate(params.rangeStart);
  const rangeEnd = toDate(params.rangeEnd);
  const dateConfig = params.dateConfig;
  const expansionLimit = params.expansionLimit ?? DEFAULT_EXPANSION_LIMIT;
  const generationLimit = params.generationLimit ?? Number.POSITIVE_INFINITY;
  const overrides = new Map(
    (params.overrides ?? []).map((event) => [`${event.recurringEventId}:${sameInstantKey(event.recurrenceId)}`, event]),
  );
  const output: ExpandedRecurringEvent[] = [];

  for (const event of params.events) {
    const start = toDate(event.start);
    const end = toDate(event.end);
    const duration = end.getTime() - start.getTime();

    if (!event.recurrence) {
      if (overlapsRange(start, end, rangeStart, rangeEnd)) output.push(event);
      continue;
    }

    const rule = parseRecurrenceRule(event.recurrence.rrule);
    const seriesStart = event.recurrence.dtstart ? toDate(event.recurrence.dtstart) : start;
    const exdates = new Set((event.recurrence.exdate ?? []).map(sameInstantKey));
    let emitted = 0;
    // Replacement times may move into or out of this range independently of their original instant.
    for (const override of overrides.values()) {
      if (override.recurringEventId !== event.id || exdates.has(sameInstantKey(override.recurrenceId))) continue;
      if (overlapsRange(toDate(override.start), toDate(override.end), rangeStart, rangeEnd)) {
        output.push({ ...override, recurringInstance: undefined });
        emitted += 1;
        if (emitted >= expansionLimit) break;
      }
    }
    let generated = 0;
    let cursor = seriesStart;
    let done = false;

    while (!done && emitted < expansionLimit && generated < generationLimit) {
      const candidates =
        rule.freq === "WEEKLY" ? weeklyCandidates(cursor, rule, zonedWeekday(seriesStart, dateConfig), dateConfig) : [cursor];

      for (const candidate of candidates) {
        if (candidate < seriesStart) continue;
        if (generated >= generationLimit) {
          done = true;
          break;
        }
        if (rule.until && candidate > rule.until) {
          done = true;
          break;
        }
        generated += 1;
        if (rule.count && generated > rule.count) {
          done = true;
          break;
        }

        const occurrenceEnd = new Date(candidate.getTime() + duration);
        if (occurrenceEnd <= rangeStart) continue;
        if (candidate >= rangeEnd) {
          done = true;
          break;
        }

        const recurrenceId = toIso(candidate);
        if (exdates.has(recurrenceId)) continue;

        const override = overrides.get(`${event.id}:${recurrenceId}`);
        if (!override && overlapsRange(candidate, occurrenceEnd, rangeStart, rangeEnd)) {
          output.push({
            ...event,
            id: `${event.id}:${recurrenceId}`,
            start: recurrenceId,
            end: toIso(occurrenceEnd),
            recurringInstance: {
              isRecurringInstance: true,
              recurringEventId: event.id,
              recurrenceId,
              originalStart: recurrenceId,
              originalEnd: toIso(occurrenceEnd),
            },
          });
        }

        if (!override) emitted += 1;
        if (emitted >= expansionLimit) break;
      }

      cursor = nextCursor(cursor, rule, dateConfig);
    }
    if (params.requireComplete && (emitted >= expansionLimit || generated >= generationLimit)) {
      throw new CalendarReadLimitError("Recurrence budget exceeded; narrow the calendar range or inspect the series directly.");
    }
  }

  return output.sort((a, b) => toDate(a.start).getTime() - toDate(b.start).getTime());
};

/**
 * Resolves one generated occurrence from its original start instant.
 *
 * The original instant is the stable identity used by RFC 5545 overrides and
 * occurrence-scoped comments. A bounded expansion keeps crafted timestamps
 * from turning detail or comment requests into unbounded recurrence work.
 */
export const resolveRecurringOccurrence = (params: {
  event: RecurringEvent;
  recurrenceId: string;
  dateConfig?: DateContext;
}): ResolvedRecurringOccurrence | null => {
  const recurrenceDate = new Date(params.recurrenceId);
  if (Number.isNaN(recurrenceDate.getTime())) return null;
  const recurrenceId = recurrenceDate.toISOString();
  let occurrence: ExpandedRecurringEvent | undefined;
  try {
    [occurrence] = expandRecurringEvents({
      events: [params.event],
      rangeStart: recurrenceDate,
      rangeEnd: new Date(recurrenceDate.getTime() + 1),
      expansionLimit: DEFAULT_EXPANSION_LIMIT,
      generationLimit: MAX_OCCURRENCE_LOOKUP_STEPS,
      dateConfig: params.dateConfig,
    }).filter((event) => event.recurringInstance?.recurrenceId === recurrenceId);
  } catch {
    return null;
  }
  if (!occurrence?.recurringInstance) return null;

  return {
    recurrenceId,
    start: toIso(toDate(occurrence.start)),
    end: toIso(toDate(occurrence.end)),
    allDay: occurrence.allDay ?? false,
  };
};

const recurrenceParts = (rrule: string): string[] =>
  rrule
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);

/**
 * Many calendar programs always name the day their weeks begin on (`WKST`). Leaves it out of a rule that gives the same
 * dates without it. Any other rule stays as it is, and is refused where it would be saved.
 */
export const withoutWeekStart = (rrule: string, startDay: number): string => {
  const isWeekStart = (part: string) => /^WKST\s*=/iu.test(part);
  const parts = recurrenceParts(rrule);
  const [named, ...more] = parts.filter(isWeekStart);
  const weekStart = WEEKDAY_INDEX[named?.split("=")[1]?.trim().toUpperCase() ?? ""];
  if (weekStart === undefined || more.length > 0) return rrule;
  const rest = parts.filter((part) => !isWeekStart(part)).join(";");
  try {
    const rule = parseRecurrenceRule(rest);
    return weekStartMatters(rule, [startDay, ...(rule.byDay ?? [])], weekStart) ? rrule : rest;
  } catch {
    // The rule has another part that is refused, with its own reason.
    return rrule;
  }
};

const withoutRecurrenceBounds = (parts: string[]): string[] =>
  parts.filter((part) => !part.toUpperCase().startsWith("UNTIL=") && !part.toUpperCase().startsWith("COUNT="));

const withoutUntil = (parts: string[]): string[] => parts.filter((part) => !part.toUpperCase().startsWith("UNTIL="));

const shiftedUntilPart = (rule: RecurrenceRule, milliseconds: number): string[] =>
  rule.until ? [`UNTIL=${compactUtc(new Date(rule.until.getTime() + milliseconds))}`] : [];

/**
 * Moves an absolute recurrence boundary together with a shifted series.
 * COUNT remains unchanged because the number of occurrences does not change.
 */
export const shiftRecurrenceRule = (rrule: string, milliseconds: number): string => {
  if (milliseconds === 0) return rrule;
  const rule = parseRecurrenceRule(rrule);
  if (!rule.until) return rrule;
  return [...withoutUntil(recurrenceParts(rrule)), ...shiftedUntilPart(rule, milliseconds)].join(";");
};

/** Events of one series are at least a day apart, and zones calculate the same one at most hours apart. */
const HALF_DAY = 43_200_000;

/** The series without exclusions, with `rrule` as its rule. */
const withRule = (event: RecurringEvent, rrule: string): RecurringEvent => ({
  ...event,
  recurrence: { ...event.recurrence!, rrule, exdate: [] },
});

/** The rule of a series without its end: every date it could have. */
const unboundedRule = (rrule: string): string => withoutRecurrenceBounds(recurrenceParts(rrule)).join(";");

/** The starts of a series' events before `end`, at most `limit` of them. */
const startsBefore = (event: RecurringEvent, end: Date, dateConfig?: DateContext, limit = MAX_OCCURRENCE_LOOKUP_STEPS): Date[] =>
  expandRecurringEvents({
    events: [event],
    rangeStart: event.recurrence!.dtstart ?? event.start,
    rangeEnd: end,
    expansionLimit: limit,
    generationLimit: MAX_OCCURRENCE_LOOKUP_STEPS,
    dateConfig,
  }).map((occurrence) => toDate(occurrence.start));

const FAR = new Date(8_640_000_000_000_000);

/**
 * Whether a series with an end had an event at this date and has ended before it, as after removing that event and
 * the following ones. The first date after the end counts with any zone's time for it.
 */
export const endedBeforeDate = (event: RecurringEvent, recurrenceId: string, dateConfig?: DateContext): boolean => {
  const { rrule } = event.recurrence!;
  const { count, until } = parseRecurrenceRule(rrule);
  if (count === undefined && !until) return false;
  const date = new Date(recurrenceId);
  const kept = startsBefore(withRule(event, rrule), FAR, dateConfig);
  const unbounded = withRule(event, unboundedRule(rrule));
  const next = startsBefore(unbounded, FAR, dateConfig, kept.length + 1)[kept.length];
  if (!next) return false;
  if (Math.abs(next.getTime() - date.getTime()) < HALF_DAY) return true;
  return date > next && resolveRecurringOccurrence({ event: unbounded, recurrenceId, dateConfig }) !== null;
};

/**
 * The rule and exclusions of a series that ends before the event at `recurrenceId`. The end is the number of events
 * before it, excluded ones included: unlike a date, the number stays right when the whole series moves, across clock
 * changes, months of another length and between all day and a time of day. The rule stays as it is when no event is at
 * or after the cut. A count cannot say that no event comes before it, so that end is a time. The end is a time as well
 * where `zones` do not all have the same number of events before the cut: a number would fit only one of them.
 */
export const endRecurrenceBefore = (
  event: RecurringEvent,
  recurrenceId: string,
  zones: DateContext[] = [{}],
): { rrule: string; exdate: string[] } => {
  const cut = new Date(recurrenceId);
  const { rrule } = event.recurrence!;
  const number = (zone: DateContext | undefined, end: Date) => startsBefore(withRule(event, rrule), end, zone).length;
  const early = new Date(cut.getTime() - HALF_DAY);
  const before = number(zones[0], early);
  // Before the exact time as well: an hour apart, one zone has the event at the cut already before it.
  const agreed = zones.length < 2 || zones.every((zone) => number(zone, early) === before && number(zone, cut) === before);
  const { count, until } = parseRecurrenceRule(rrule);
  const ends = count !== undefined || until !== undefined;
  // Near its end, one zone can still have an event at the cut where another has none left.
  const cutsNothing = agreed && ends && zones.every((zone) => startsBefore(withRule(event, rrule), FAR, zone, before + 1).length <= before);
  const end = agreed && before > 0 ? `COUNT=${before}` : `UNTIL=${compactUtc(agreed ? early : new Date(cut.getTime() - 1))}`;
  return {
    rrule: cutsNothing ? rrule : [...withoutRecurrenceBounds(recurrenceParts(rrule)), end].join(";"),
    exdate: (event.recurrence!.exdate ?? []).map(sameInstantKey).filter((value) => value < cut.toISOString()),
  };
};

/**
 * The rule and exclusions of a series whose event at `recurrenceId` and all following ones are deleted. The first zone,
 * the installation's, says which events these are. Its number of events would take away or leave an event of another day
 * where another zone has more or fewer before the cut. The end is a time then.
 */
export const endRecurrenceDeleting = (
  event: RecurringEvent,
  recurrenceId: string,
  [installation, ...others]: [DateContext, ...DateContext[]],
): { rrule: string; exdate: string[] } => {
  const { rrule } = event.recurrence!;
  const cut = endRecurrenceBefore(event, recurrenceId, [installation]);
  const early = new Date(Date.parse(recurrenceId) - HALF_DAY);
  const number = (zone: DateContext) => startsBefore(withRule(event, rrule), early, zone).length;
  if (cut.rrule === rrule || others.every((zone) => number(zone) === number(installation))) return cut;
  return { ...cut, rrule: [...withoutRecurrenceBounds(recurrenceParts(rrule)), `UNTIL=${compactUtc(early)}`].join(";") };
};

/** Whether a zone has an event of a series that is not excluded, also not at the time another zone calculates for it. */
export const hasEventLeft = (event: RecurringEvent, dateConfig: DateContext): boolean => {
  const { rrule, exdate = [] } = event.recurrence!;
  const excluded = exdate.map((date) => toDate(date).getTime());
  return startsBefore(withRule(event, rrule), FAR, dateConfig, excluded.length + 1).some(
    (start) => eventAt(excluded, start.getTime()) === undefined,
  );
};

type SeriesMove = {
  event: RecurringEvent;
  /** The rule of the moved series, when it changes as well. */
  nextRrule?: string;
  /** The event that moves to `nextStart`; the later ones follow it. */
  from: string | Date;
  nextStart: string | Date;
};

/**
 * Whether a move takes every event as far as the start, whatever the end. A series on the weekday of its start does so
 * when that weekday moves with it. One that names its weekdays keeps them: from another weekday on, the third event is
 * not the third one moved, and an excluded date would take an event of another day away.
 */
const keepsRepetition = (move: SeriesMove, dateConfig: DateContext): boolean => {
  const { rrule, dtstart } = move.event.recurrence!;
  const [old, next] = [parseRecurrenceRule(rrule), parseRecurrenceRule(move.nextRrule ?? rrule)];
  if (old.freq !== next.freq || old.interval !== next.interval) return false;
  if (old.freq !== "WEEKLY") return true;
  const [startDay, oldDay, nextDay] = [dtstart ?? move.event.start, move.from, move.nextStart].map((date) =>
    zonedWeekday(toDate(date), dateConfig),
  );
  const [days, nextDays] = [old.byDay ?? [startDay], next.byDay ?? [nextDay]].map((list) => [...list].sort().join());
  return (days === nextDays && oldDay === nextDay) || (days === `${oldDay}` && nextDays === `${nextDay}`);
};

/** The event of an ordered list that belongs to this time: at most hours away. */
const eventAt = (starts: number[], time: number): number | undefined => starts.find((start) => Math.abs(start - time) < HALF_DAY);

/** Where a move takes these times of a series, as one zone calculates its events. */
const movedPlaces = (move: SeriesMove, times: number[], dateConfig: DateContext): number[] => {
  const { rrule } = move.event.recurrence!;
  const from = toDate(move.from).getTime();
  const nextStart = toDate(move.nextStart);
  const last = Math.max(...times);
  const end = new Date(last + HALF_DAY);
  const instants = (event: RecurringEvent, until: Date, limit?: number) =>
    startsBefore(event, until, dateConfig, limit).map((start) => start.getTime());
  const next = (rule: string): RecurringEvent => ({
    ...move.event,
    start: nextStart,
    // An event without a length would not count as one at the start of its range.
    end: new Date(nextStart.getTime() + 1),
    recurrence: { rrule: rule, dtstart: nextStart },
  });
  /** Puts a date where the event of the same number is, `steps` and `nextSteps` being the two series. */
  const numbered = (steps: string, nextSteps: string) => {
    const series = withRule(move.event, steps);
    // One more than the dates need, for the distance to the event after the last one.
    const known = instants(series, end).length + 1;
    const [starts, targets] = [instants(series, FAR, known), instants(next(nextSteps), FAR, known)];
    const first = starts.findIndex((start) => start > from - HALF_DAY);
    return (time: number): number => {
      const ordinal = starts.findLastIndex((start) => start - HALF_DAY < time);
      const [start, following] = [starts[ordinal], starts[ordinal + 1]];
      const [target, followingTarget] = [targets[ordinal - first], targets[ordinal - first + 1]];
      if (first < 0 || start === undefined || target === undefined) return time + nextStart.getTime() - from;
      const beside = time - start;
      if (beside < HALF_DAY || following === undefined || followingTarget === undefined) return target + beside;
      // Days after the event: a shorter month must not carry the date onto the next one.
      return target + Math.round((beside * (followingTarget - target)) / (following - start));
    };
  };

  const nextRule = unboundedRule(move.nextRrule ?? rrule);
  if (keepsRepetition(move, dateConfig)) return times.map(numbered(unboundedRule(rrule), nextRule));

  // Another repetition: the third week is not the third day. A date keeps its day, moved as many days as the start, and
  // takes the time of the event there. Without one on that day it stays there and touches no other event.
  const byDay = numbered("FREQ=DAILY", "FREQ=DAILY");
  const events = instants(withRule(move.event, unboundedRule(rrule)), end);
  const nextEvents = instants(next(nextRule), new Date(byDay(last) + 2 * HALF_DAY));
  return times.map((time) => {
    const event = eventAt(events, time);
    if (event === undefined) return byDay(time);
    const day = byDay(event);
    return (eventAt(nextEvents, day) ?? day) + time - event;
  });
};

/**
 * Where the dates of a series go when it moves: its excluded dates, its changed events and its comments. The n-th date
 * becomes the n-th date of the moved series. When the repetition changes with the start, or a series that names its
 * weekdays starts on another one, a date keeps its day instead, moved by as many days as the start. The end of the moved
 * series does not count: a date behind it goes where that event would be. A date beside the events stays beside them.
 *
 * A series stores no time zone, so `zones` names the installation's and the one of the person who moves the series, and
 * each calculates the move alone. Only a result that both have for every date is right for both. Otherwise all dates
 * move by `distance`, the one of the start, also where two dates would meet: some can then miss their event across a
 * clock change, but none lands on an event of another day because of the zone.
 */
export const movedSeriesDates = (params: SeriesMove & { dates: string[]; distance: number; zones: DateContext[] }): Map<string, string> => {
  const dates = [...new Set(params.dates)];
  if (dates.length === 0) return new Map();
  const times = dates.map((date) => toDate(date).getTime());
  const [places, ...others] = params.zones.map((zone) => movedPlaces(params, times, zone));
  const agreed = new Set(places).size === dates.length && others.every((other) => other.every((place, index) => place === places![index]));
  return new Map(dates.map((date, index) => [date, toIso(new Date(agreed ? places![index]! : times[index]! + params.distance))]));
};

/**
 * Splits a recurring event immediately before one generated occurrence.
 *
 * The old series keeps preceding exceptions. The new series keeps COUNT's
 * remaining cardinality and shifts an absolute UNTIL boundary; `movedSeriesDates`
 * moves its exceptions. A bounded ordinal lookup rejects stale or crafted occurrence ids.
 */
export const splitRecurringEvent = (params: {
  event: RecurringEvent;
  recurrenceId: string;
  nextStart: string;
  dateConfig?: DateContext;
  /** The zones whose events the end of the old series has to fit, `dateConfig` alone when left out. */
  zones?: DateContext[];
}): SplitRecurringEvent | null => {
  const occurrence = resolveRecurringOccurrence({
    event: params.event,
    recurrenceId: params.recurrenceId,
    dateConfig: params.dateConfig,
  });
  if (!occurrence || !params.event.recurrence) return null;

  const nextStart = new Date(params.nextStart);
  if (Number.isNaN(nextStart.getTime())) return null;
  const recurrenceDate = new Date(occurrence.recurrenceId);
  const shiftMilliseconds = nextStart.getTime() - recurrenceDate.getTime();
  const rule = parseRecurrenceRule(params.event.recurrence.rrule);
  const parts = withoutRecurrenceBounds(recurrenceParts(params.event.recurrence.rrule));
  const ordinalEvents = expandRecurringEvents({
    events: [
      {
        ...params.event,
        recurrence: { ...params.event.recurrence, exdate: [] },
      },
    ],
    rangeStart: params.event.recurrence.dtstart ?? params.event.start,
    rangeEnd: new Date(recurrenceDate.getTime() + 1),
    expansionLimit: MAX_OCCURRENCE_LOOKUP_STEPS,
    generationLimit: MAX_OCCURRENCE_LOOKUP_STEPS,
    dateConfig: params.dateConfig,
  });
  const ordinal = ordinalEvents.findIndex((event) => event.recurringInstance?.recurrenceId === occurrence.recurrenceId);
  if (ordinal < 0) return null;

  let remainingCount: number | undefined;
  if (rule.count !== undefined) {
    remainingCount = rule.count - ordinal;
    if (remainingCount < 1) return null;
  }

  const nextRrule = [
    ...parts,
    ...shiftedUntilPart(rule, shiftMilliseconds),
    ...(remainingCount === undefined ? [] : [`COUNT=${remainingCount}`]),
  ].join(";");

  const previous = endRecurrenceBefore(params.event, occurrence.recurrenceId, params.zones ?? [params.dateConfig ?? {}]);

  return {
    previousRrule: previous.rrule,
    previousExdate: previous.exdate,
    nextRrule,
  };
};
