import { dates as calendar, type DateContext } from "@k2b/stdlib";
import { layoutCalendarIntervals } from "./calendar-event-layout";

/**
 * The time model of the day and week views with `dayHours`: a day runs from its start hour to the same hour of the next
 * day, so the night after the waking hours belongs to the day before it. Every place in a day is a count of minutes on
 * the wall clock after that start, which keeps a day 24 hours long on the clock across a change to or from summer
 * time. A timed event of a whole day or more goes to the all-day row; a shorter one that crosses the start of a day is
 * a band in both days. The functions here are pure and work on `YYYY-MM-DD` day keys in the calendar's time zone.
 */

/** Waking hours: `start` begins the day, `end` begins its night, which lasts until `start` of the next day. */
export type CalendarDayHours = readonly [start: number, end: number];

export const DAY_MINUTES = 1440;
/** Maximum overlapping bands the first day/week timeline picture draws side by side; the rest collapse into +N. */
export const CALENDAR_TIME_MAX_LANES = 2;
/** The smallest hour heights used to keep overflow chips apart, including on phones. */
export const WEEK_PHONE_HOUR_PX = 44;
export const DAY_PHONE_HOUR_PX = 48;
/** ISO week number of a day key. */
export const isoWeek = (key: string) => {
  const date = new Date(`${key}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  return Math.ceil(((date.getTime() - yearStart) / 86_400_000 + 1) / 7);
};
/** Free time from this length on is labelled, such as "1 hr free"; shorter gaps show only while dragging into them. */
export const GAP_LABEL_MINUTES = 60;
/** Free time from this length on stands out. */
export const GAP_LONG_MINUTES = 180;

const pad = (value: number) => String(value).padStart(2, "0");

/** Days since 1970-01-01 of a `YYYY-MM-DD` key; day keys need no time zone for this. */
export const dayKeyNumber = (key: string): number => {
  const [year = "1970", month = "1", day = "1"] = key.split("-");
  return Date.UTC(Number(year), Number(month) - 1, Number(day)) / 86_400_000;
};

export const keyOfDayNumber = (value: number): string => new Date(value * 86_400_000).toISOString().slice(0, 10);

export const addDayKeys = (key: string, days: number): string => keyOfDayNumber(dayKeyNumber(key) + days);

/** Every key from `first` to `last`, both included. */
export const dayKeyRange = (first: string, last: string): string[] => {
  const keys: string[] = [];
  for (let day = dayKeyNumber(first), end = dayKeyNumber(last); day <= end; day++) keys.push(keyOfDayNumber(day));
  return keys;
};

/** The wall clock of an instant in the calendar's time zone, as `YYYY-MM-DDTHH:mm`. */
export const wallClock = (instant: Date, context?: DateContext): string => {
  if (context?.timeZone) return calendar.instantToZonedInput(instant, context.timeZone);
  return `${instant.getFullYear()}-${pad(instant.getMonth() + 1)}-${pad(instant.getDate())}T${pad(instant.getHours())}:${pad(instant.getMinutes())}`;
};

/** The instant of a wall clock in the calendar's time zone; a time a clock change skips moves forward, as clocks do. */
export const wallInstant = (wall: string, context?: DateContext): Date => {
  if (context?.timeZone) return new Date(calendar.zonedDateTimeToInstant(wall, context.timeZone, { disambiguation: "compatible" }));
  return new Date(wall);
};

const wallMinutes = (wall: string) => Number(wall.slice(11, 13)) * 60 + Number(wall.slice(14, 16));

/** Minutes on the wall clock from the start of the day `key` to the instant; negative before it, above 1440 after it. */
export const minuteInDay = (key: string, instant: Date, hours: CalendarDayHours, context?: DateContext): number => {
  const wall = wallClock(instant, context);
  return (dayKeyNumber(wall.slice(0, 10)) - dayKeyNumber(key)) * DAY_MINUTES + wallMinutes(wall) - hours[0] * 60;
};

/** The instant at a minute of the day `key`. */
export const instantInDay = (key: string, minute: number, hours: CalendarDayHours, context?: DateContext): Date => {
  const total = Math.round(minute) + hours[0] * 60;
  const day = Math.floor(total / DAY_MINUTES);
  const rest = total - day * DAY_MINUTES;
  return wallInstant(`${addDayKeys(key, day)}T${pad(Math.floor(rest / 60))}:${pad(rest % 60)}`, context);
};

/**
 * The instants of a slot of the day `key`. A time the change to summer time skips moves forward, so a slot drawn there
 * could end at or before its start; it then keeps the length it was drawn with.
 */
export const instantsInDay = (
  key: string,
  start: number,
  end: number,
  hours: CalendarDayHours,
  context?: DateContext,
): { start: Date; end: Date } => {
  const from = instantInDay(key, start, hours, context);
  const to = instantInDay(key, end, hours, context);
  return { start: from, end: to > from ? to : new Date(from.getTime() + Math.max(0, end - start) * 60_000) };
};

/**
 * An entry with one edge dragged to a minute of the day `key`, given as the slot `minutes` it now spans there. The
 * other edge keeps its instant, so an entry in the hour a change from summer time repeats keeps its real time; the
 * entry never ends before it starts.
 */
export const resizedInDay = (
  entry: { start: Date; end: Date },
  edge: "start" | "end",
  key: string,
  minutes: { start: number; end: number },
  hours: CalendarDayHours,
  context?: DateContext,
): { start: Date; end: Date } => {
  const length = Math.max(0, minutes.end - minutes.start) * 60_000;
  if (edge === "end") {
    const end = instantInDay(key, minutes.end, hours, context);
    return { start: entry.start, end: end > entry.start ? end : new Date(entry.start.getTime() + length) };
  }
  const start = instantInDay(key, minutes.start, hours, context);
  return { start: start < entry.end ? start : new Date(entry.end.getTime() - length), end: entry.end };
};

/** The day an instant belongs to: before the start hour it is still the night of the day before. */
export const dayKeyOf = (instant: Date, hours: CalendarDayHours, context?: DateContext): string => {
  const wall = wallClock(instant, context);
  return wallMinutes(wall) < hours[0] * 60 ? addDayKeys(wall.slice(0, 10), -1) : wall.slice(0, 10);
};

/** The wall-clock time `HH:mm` at a minute of a day. */
export const clockAt = (minute: number, hours: CalendarDayHours): string => {
  const total = (((Math.round(minute) + hours[0] * 60) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
};

/** Minutes of the waking hours, from the start of the day to the start of its night. */
export const wakeMinutes = (hours: CalendarDayHours): number => ((((hours[1] - hours[0]) % 24) + 24) % 24) * 60 || DAY_MINUTES;

/** One entry the views place: a timed event, an all-day event, or a point in time such as a deadline. */
export type DayEntry<T> = {
  item: T;
  start: Date;
  /** For all-day entries the midnight after their last day. */
  end: Date;
  allDay: boolean;
  /** A point in time at `start`; an all-day point is due on its day. */
  marker: boolean;
};

/** A timed entry of one day, in minutes of that day. */
export type DayBand<T> = { item: T; start: number; end: number };
export type DayMarker<T> = { item: T; minute: number };
/**
 * An entry of the all-day row: all-day events, points due on a day, and timed events of a whole day or longer over
 * calendar dates, ignoring the end date when the event ends by its day start. A shorter timed event keeps its hours: a
 * night that runs into the next morning is a band in both days.
 */
export type DaySpan<T> = { item: T; firstKey: string; lastKey: string; marker: boolean };

export type DayModel<T> = {
  key: string;
  bands: DayBand<T>[];
  markers: DayMarker<T>[];
  spans: DaySpan<T>[];
  /** Something lies in the night, so it opens by default. */
  night: boolean;
  /** Something lies in the hours of this date before the day starts; it stands in the night of the day before. */
  early: boolean;
  empty: boolean;
};

/** Where an entry goes: the timelines of the days it touches, or the all-day row over its calendar dates. */
export const placeEntry = <T>(
  entry: DayEntry<T>,
  hours: CalendarDayHours,
  context?: DateContext,
):
  | { kind: "band"; bands: { key: string; band: DayBand<T> }[] }
  | { kind: "marker"; key: string; marker: DayMarker<T> }
  | { kind: "span"; span: DaySpan<T> } => {
  if (entry.allDay) {
    const firstKey = wallClock(entry.start, context).slice(0, 10);
    const endWall = wallClock(entry.end, context);
    // The end of an all-day entry is the midnight after its last day.
    const lastKey = entry.end > entry.start && endWall.slice(11) === "00:00" ? addDayKeys(endWall.slice(0, 10), -1) : endWall.slice(0, 10);
    return { kind: "span", span: { item: entry.item, firstKey, lastKey: lastKey < firstKey ? firstKey : lastKey, marker: entry.marker } };
  }
  const key = dayKeyOf(entry.start, hours, context);
  const start = minuteInDay(key, entry.start, hours, context);
  if (entry.marker) return { kind: "marker", key, marker: { item: entry.item, minute: start } };
  const startDate = wallClock(entry.start, context).slice(0, 10);
  const endWall = wallClock(entry.end, context);
  // On the wall clock, so 09:00 to 09:00 is a whole day across a clock change too.
  const wholeDay = minuteInDay(key, entry.end, hours, context) - start >= DAY_MINUTES;
  let endDate = endWall.slice(0, 10);
  if (endDate > startDate && wallMinutes(endWall) <= hours[0] * 60) endDate = addDayKeys(endDate, -1);
  if (wholeDay && endDate > startDate)
    return { kind: "span", span: { item: entry.item, firstKey: startDate, lastKey: endDate, marker: false } };
  const lastKey = dayKeyOf(new Date(Math.max(entry.start.getTime(), entry.end.getTime() - 60_000)), hours, context);
  const real = Math.round((entry.end.getTime() - entry.start.getTime()) / 60_000);
  const bands = dayKeyRange(key, lastKey).map((key) => {
    const start = minuteInDay(key, entry.start, hours, context);
    let end = minuteInDay(key, entry.end, hours, context);
    // In the hour a clock change repeats, the wall clock can end before it starts; the entry keeps its real length.
    if (end <= start && real > 0) end = start + real;
    return { key, band: { item: entry.item, start, end: Math.max(end, start) } };
  });
  return { kind: "band", bands };
};

/** The dates from `first` to `last` whose hours before the day's start an entry touches: they are drawn in the night of the day before. */
const earlyKeys = <T>(entry: DayEntry<T>, first: string, last: string, hours: CalendarDayHours, context?: DateContext): string[] => {
  if (entry.allDay) return [];
  const start = wallClock(entry.start, context);
  // The minute an entry ends on is no longer part of it.
  const end = entry.marker ? start : wallClock(new Date(Math.max(entry.start.getTime(), entry.end.getTime() - 60_000)), context);
  const early = wallMinutes(start) < hours[0] * 60 ? start.slice(0, 10) : addDayKeys(start.slice(0, 10), 1);
  // An entry can run for years: only the dates of the picture are counted.
  const from = early < first ? first : early;
  const to = end.slice(0, 10) > last ? last : end.slice(0, 10);
  return from <= to ? dayKeyRange(from, to) : [];
};

/** The model of each day from `first` to `last`. */
export const buildDays = <T>(
  first: string,
  last: string,
  entries: readonly DayEntry<T>[],
  hours: CalendarDayHours,
  context?: DateContext,
): Map<string, DayModel<T>> => {
  const days = new Map<string, DayModel<T>>();
  for (const key of dayKeyRange(first, last))
    days.set(key, { key, bands: [], markers: [], spans: [], night: false, early: false, empty: true });
  const wake = wakeMinutes(hours);
  for (const entry of entries) {
    for (const key of earlyKeys(entry, first, last, hours, context)) {
      const day = days.get(key);
      if (day) day.early = true;
    }
    const placed = placeEntry(entry, hours, context);
    if (placed.kind === "band") {
      for (const { key, band } of placed.bands) {
        const day = days.get(key);
        if (!day) continue;
        day.bands.push(band);
        if (band.end > wake) day.night = true;
      }
    } else if (placed.kind === "marker") {
      const day = days.get(placed.key);
      if (!day) continue;
      day.markers.push(placed.marker);
      if (placed.marker.minute >= wake) day.night = true;
    } else {
      const from = placed.span.firstKey < first ? first : placed.span.firstKey;
      const to = placed.span.lastKey > last ? last : placed.span.lastKey;
      for (const key of from <= to ? dayKeyRange(from, to) : []) days.get(key)?.spans.push(placed.span);
    }
  }
  for (const day of days.values()) {
    day.bands.sort((left, right) => left.start - right.start || right.end - left.end);
    day.markers.sort((left, right) => left.minute - right.minute);
    day.empty = day.bands.length === 0 && day.markers.length === 0 && day.spans.length === 0;
  }
  return days;
};

export type DayGap = { start: number; end: number; past: boolean };

/**
 * Free time of a day's waking hours between its timed entries. `now` is the current minute of this day, `Infinity`
 * for a day that is over, and `-Infinity` for one still ahead. The gap that holds now starts at the next quarter hour.
 */
export const freeGaps = <T>(bands: readonly DayBand<T>[], wake: number, now: number, minimum = 15): DayGap[] => {
  const busy = bands
    .map((band) => [Math.max(0, band.start), Math.min(wake, band.end)] as const)
    .filter(([start, end]) => end > start)
    .sort((left, right) => left[0] - right[0]);
  const gaps: DayGap[] = [];
  const push = (start: number, end: number) => {
    let from = start;
    if (from < now && end > now) from = Math.min(end, Math.ceil(now / 15) * 15);
    if (end - from >= minimum) gaps.push({ start: from, end, past: end <= now });
  };
  let cursor = 0;
  for (const [start, end] of busy) {
    if (start > cursor) push(cursor, start);
    cursor = Math.max(cursor, end);
  }
  if (wake > cursor) push(cursor, wake);
  return gaps;
};

/**
 * What activating free time creates: a gap up to two hours whole, a longer one an hour from its start. A gap from the
 * start of the day that leaves room proposes 09:00, so "16 hrs free" never becomes a 16-hour event.
 */
export const gapProposal = (gap: Pick<DayGap, "start" | "end">, hours: CalendarDayHours): [start: number, end: number] => {
  if (gap.end - gap.start <= 120) return [gap.start, gap.end];
  const nine = (9 - hours[0]) * 60;
  const start = gap.start === 0 && nine > 0 && gap.end - 60 >= nine ? nine : gap.start;
  return [start, start + 60];
};

/**
 * A band with its place side by side: `lane` of `lanes`; `more` when a "+n" is drawn beside it; `beside` when it starts
 * together with a band it overlaps, so the two stay side by side even where a narrow column lays later bands
 * over earlier ones; `coveredAt`, the minute where such a later band starts over it.
 */
export type DayLane<T> = DayBand<T> & {
  lane: number;
  lanes: number;
  group: number;
  more?: boolean;
  beside?: boolean;
  coveredAt?: number;
};

/** Where a minute of the day is drawn, in minutes: the open night after `wake` is half as tall as the waking hours. */
export const drawnMinute = (minute: number, wake: number, nightOpen: boolean) =>
  nightOpen && minute > wake ? wake + (minute - wake) / 2 : minute;

/** Overlapping bands side by side; a band counts at least `minimum` minutes long, as its drawn height does. */
export const dayLanes = <T>(bands: readonly DayBand<T>[], minimum: number): DayLane<T>[] =>
  layoutCalendarIntervals(bands, (band) => ({ start: band.start, end: Math.max(band.end, band.start + minimum) })).map(
    ({ item, lane, lanes, groupId }) => ({ ...item, lane, lanes, group: groupId }),
  );

/** Entries that found no free place side by side: one "+n" for them, at the first one's start. */
export type DayMore<T> = { minute: number; bands: DayBand<T>[] };

export type CapOptions = {
  /** The minutes a band counts at least, as its drawn height does. */
  minimum: number;
  /** How many bands stand side by side. */
  max: number;
  /** The height of a "+n", in drawn minutes. */
  chip: number;
  /** The height of a band's first title line, in drawn minutes: bands that start closer stay side by side. */
  title: number;
  /** Where a minute is drawn (see `drawnMinute`); the minute itself when every hour is as tall. */
  drawn?: (minute: number) => number;
};

/**
 * At most `max` bands side by side. In time order each entry takes a free place among the first `max`, as soon as one
 * is free again, so a long crowded day stays filled over its hours; an entry that finds none collapses into a "+n". A
 * "+n" is drawn `chip` tall: an entry that starts within that joins it, so no two of them cover each other, and a band
 * its height reaches leaves it room. The bands that stay take their lanes among themselves. Heights are compared where
 * they are drawn, so in the open night, at half the height, a "+n" covers twice the minutes.
 */
export const capBands = <T>(
  bands: readonly DayBand<T>[],
  { minimum, max, chip, title, drawn = (minute) => minute }: CapOptions,
): { shown: DayLane<T>[]; more: DayMore<T>[] } => {
  const end = (band: DayBand<T>) => Math.max(band.end, band.start + minimum);
  const sorted = [...bands].sort((left, right) => left.start - right.start || end(right) - end(left));
  const taken: { end: number; lane: number }[] = [];
  const kept: DayBand<T>[] = [];
  const hidden: DayBand<T>[] = [];
  for (const band of sorted) {
    for (let index = taken.length - 1; index >= 0; index -= 1) if (taken[index]!.end <= band.start) taken.splice(index, 1);
    const lane = Array.from({ length: max }, (_, each) => each).find((each) => !taken.some((entry) => entry.lane === each));
    if (lane === undefined) {
      hidden.push(band);
      continue;
    }
    taken.push({ end: end(band), lane });
    kept.push(band);
  }
  const at = (minute: number) => drawn(Math.max(0, minute));
  const more: DayMore<T>[] = [];
  for (const band of hidden) {
    const last = more.at(-1);
    if (last && at(band.start) < at(last.minute) + chip) last.bands.push(band);
    else more.push({ minute: Math.max(0, band.start), bands: [band] });
  }
  const reached = (band: DayBand<T>) => more.some((entry) => at(band.start) < at(entry.minute) + chip && at(end(band)) > at(entry.minute));
  const lanes = dayLanes(kept, minimum);
  const overlap = (one: DayBand<T>, other: DayBand<T>) => one.start < end(other) && end(one) > other.start;
  const besides = new Set(
    lanes.filter((band) =>
      lanes.some((other) => other !== band && overlap(band, other) && Math.abs(at(band.start) - at(other.start)) < title),
    ),
  );
  // where bands lie over each other, a later one covers an earlier one, except a band beside it in the other half
  const covers = (over: DayLane<T>, band: DayLane<T>) =>
    over.start > band.start && overlap(over, band) && !(besides.has(over) && besides.has(band) && over.lane !== band.lane);
  const shown = lanes.map((band) => {
    const coveredAt = Math.min(...lanes.filter((over) => covers(over, band)).map((over) => over.start));
    return {
      ...band,
      ...(reached(band) ? { more: true } : {}),
      ...(besides.has(band) ? { beside: true } : {}),
      ...(Number.isFinite(coveredAt) ? { coveredAt } : {}),
    };
  });
  return { shown, more };
};

/** The first picture's band plan, shared by the timelines and the server-safe snapshot planner. */
export const planDayBands = <T>(model: DayModel<T>, hours: CalendarDayHours, expanded: boolean, phoneHourPx: number) => {
  const wake = wakeMinutes(hours);
  const limit = expanded ? DAY_MINUTES : wake;
  const visible = model.bands.filter((band) => Math.min(limit, band.end) > Math.max(0, band.start));
  const minutes = (pixels: number) => Math.ceil((pixels / phoneHourPx) * 60);
  return capBands(visible, {
    minimum: 20,
    max: CALENDAR_TIME_MAX_LANES,
    chip: minutes(24),
    title: minutes(22),
    drawn: (minute) => drawnMinute(minute, wake, expanded),
  });
};

/** About the minutes a deadline's pill covers in the waking hours; the open night is half as tall, so twice as many. */
export const MARKER_MINUTES = 30;

/**
 * Deadlines whose pills would cover each other side by side, in time order from the left; each line stays at its own
 * minute. Two to-dos due at the same time, such as Spaces' default 17:00, so both keep their title and checkbox.
 */
export const markerLanes = <T>(markers: readonly DayMarker<T>[], wake: number) =>
  layoutCalendarIntervals(markers, (marker) => ({
    start: marker.minute,
    end: marker.minute + (marker.minute >= wake ? 2 * MARKER_MINUTES : MARKER_MINUTES),
  }));

export type DayGroup = { kind: "day"; key: string } | { kind: "empty"; keys: string[] };

/**
 * The days of the stream: each day with something in it alone, empty runs grouped within each week. The days in `keep`, such
 * as today, the day the reader opened, and every day of a run the reader unfolded, never fold, so days that load
 * next to an unfolded run fold on their own and leave it open. A day in `alone` folds into a row of its own: its line says
 * something the others' does not.
 */
export const dayGroups = (
  keys: readonly string[],
  empty: (key: string) => boolean,
  keep: ReadonlySet<string>,
  firstDayOfWeek: 0 | 1 = 1,
  alone: (key: string) => boolean = () => false,
): DayGroup[] => {
  const groups: DayGroup[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length === 0) return;
    groups.push({ kind: "empty", keys: run });
    run = [];
  };
  for (const key of keys) {
    if (empty(key) && !keep.has(key)) {
      // A loaded week must add scroll room even when empty. Fixed boundaries keep existing rows in place on prepend.
      if (alone(key) || (run.length && new Date(`${key}T00:00:00Z`).getUTCDay() === firstDayOfWeek)) flush();
      run.push(key);
      if (alone(key)) flush();
    } else {
      flush();
      groups.push({ kind: "day", key });
    }
  }
  flush();
  return groups;
};

/** Pixel sizes of a day's timeline: waking hours at full height, the night at half, below a bar or folded into a row. */
export type DayGeometry = {
  hour: number;
  nightHour: number;
  nightBar: number;
  fold: number;
  wake: number;
  expanded: boolean;
};

/** The top of a minute. */
export const dayY = (geometry: DayGeometry, minute: number): number => {
  const { hour, nightHour, nightBar, fold, wake, expanded } = geometry;
  const awake = (wake / 60) * hour;
  if (minute <= wake) return (Math.max(0, minute) / 60) * hour;
  if (!expanded) return awake + fold / 2;
  return awake + nightBar + ((Math.min(minute, DAY_MINUTES) - wake) / 60) * nightHour;
};

/** The top of something that starts at a minute: from the start of the night on, below the night's bar. */
export const dayTopY = (geometry: DayGeometry, minute: number): number =>
  minute >= geometry.wake && geometry.expanded ? dayY(geometry, Math.max(minute, geometry.wake + 1e-6)) : dayY(geometry, minute);

/** The minute at a height, the inverse of `dayY`; the night's bar and a folded night map to the start of the night. */
export const dayMinuteAt = (geometry: DayGeometry, y: number): number => {
  const { hour, nightHour, nightBar, wake, expanded } = geometry;
  const awake = (wake / 60) * hour;
  if (y <= awake) return (Math.max(0, y) / hour) * 60;
  if (!expanded || y < awake + nightBar) return wake;
  return Math.min(DAY_MINUTES, wake + ((y - awake - nightBar) / nightHour) * 60);
};

export const dayHeight = (geometry: DayGeometry): number =>
  (geometry.wake / 60) * geometry.hour +
  (geometry.expanded ? geometry.nightBar + ((DAY_MINUTES - geometry.wake) / 60) * geometry.nightHour : geometry.fold);

/** The last minute the timeline draws: the end of the night when it is open, else the start of the night. */
export const dayLimit = (geometry: DayGeometry): number => (geometry.expanded ? DAY_MINUTES : geometry.wake);

/** Rounds to the step, the 15 or 5 minutes a pointer snaps to. */
export const snapMinutes = (minute: number, step: number): number => Math.round(minute / step) * step;

/**
 * A height in a day's timeline as counts of the four sizes the stylesheet sets: waking hours, night hours, the night's
 * bar, and the folded night row. The views draw with these, so a phone's smaller hours need no script.
 */
export type DayTerms = readonly [hours: number, nightHours: number, nightBars: number, folds: number];

/** `dayY` as terms. */
export const dayYTerms = (wake: number, expanded: boolean, minute: number): DayTerms => {
  if (minute <= wake) return [Math.max(0, minute) / 60, 0, 0, 0];
  if (!expanded) return [wake / 60, 0, 0, 0.5];
  return [wake / 60, (Math.min(minute, DAY_MINUTES) - wake) / 60, 1, 0];
};

/** `dayTopY` as terms. */
export const dayTopTerms = (wake: number, expanded: boolean, minute: number): DayTerms =>
  minute >= wake && expanded ? [wake / 60, (Math.min(minute, DAY_MINUTES) - wake) / 60, 1, 0] : dayYTerms(wake, expanded, minute);

/** `dayHeight` as terms. */
export const dayHeightTerms = (wake: number, expanded: boolean): DayTerms =>
  expanded ? [wake / 60, (DAY_MINUTES - wake) / 60, 1, 0] : [wake / 60, 0, 0, 1];

export const subtractTerms = (left: DayTerms, right: DayTerms): DayTerms => [
  left[0] - right[0],
  left[1] - right[1],
  left[2] - right[2],
  left[3] - right[3],
];

export const TERM_SIZES = ["--k2b-calendar-hour", "--k2b-calendar-night-hour", "--k2b-calendar-night-bar", "--k2b-calendar-fold"] as const;

/** Terms as a CSS length over the sizes of the stylesheet. */
export const termsCss = (terms: DayTerms): string => {
  const parts = terms.flatMap((count, index) =>
    Math.abs(count) < 1e-6 ? [] : [`${Math.round(count * 10_000) / 10_000} * var(${TERM_SIZES[index]})`],
  );
  return parts.length === 0 ? "0px" : `calc(${parts.join(" + ")})`;
};
