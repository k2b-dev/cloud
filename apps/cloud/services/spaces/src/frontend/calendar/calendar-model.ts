import type { CalendarDescriptor, CalendarItem } from "@k2b/cloud/contracts";
import { type DateContext, dates } from "@k2b/stdlib";
import type { TimeCalendarEvent, TimeCalendarPlace, TimeCalendarRange } from "@k2b/ui/v2";
import { CALENDAR_STEP_WEEKS, instantOfDay, isWeeksCalendarView } from "../[id]/_components/calendar/range";
import { missingDays } from "../[id]/_components/workspace/calendar-days";
import type { calendarViewMessages } from "./messages";

type Messages = ReturnType<typeof calendarViewMessages.resolve>["t"];

export const CLOUD_CALENDAR_PATH = "/app/spaces/calendar";
/** The steps an address may name. A year would take nine requests for each batch of calendars, so there is none. */
export const CLOUD_CALENDAR_VIEWS = ["day", "week", "2weeks", "3weeks", "4weeks", "month", "list"] as const;
export type CloudCalendarView = (typeof CLOUD_CALENDAR_VIEWS)[number];
/** The widest range one events request covers: the six weeks of a month view, the Spaces route's budget. */
export const CALENDAR_REQUEST_DAYS = 42;
/** The route counts elapsed time, so six weeks across a clock change are one hour too long for one request. */
export const CALENDAR_REQUEST_MS = CALENDAR_REQUEST_DAYS * 24 * 60 * 60 * 1000;
/** Calendars one request may name, the route's and the contract's limit. */
export const CALENDAR_REQUEST_CALENDARS = 100;
/** The view asks every source again this often while it is open. */
export const CALENDAR_REFRESH_MS = 5 * 60 * 1000;

export type CalendarSourceError = { code: string; retryable: boolean };
/**
 * A calendar as the page uses it: its name and colour, whether Cloud starts with it, and whether it shows busy time
 * only. A source's whole descriptor fits too; the first picture leaves out what the page never shows.
 */
export type CalendarChoice = Pick<CalendarDescriptor, "id" | "name" | "color" | "suggested" | "visibility"> &
  Partial<Pick<CalendarDescriptor, "description" | "writable" | "open">>;
/** One app that offers calendars, with the calendars this person may see. */
export type CalendarSourceView = {
  appId: string;
  name: string;
  icon: string | null;
  state: "ok" | "failed";
  error: CalendarSourceError | null;
  calendars: CalendarChoice[];
};
/** A source as the first picture carries it: each calendar without what the page never shows (description, link). */
export const drawnSource = (source: CalendarSourceView): CalendarSourceView => ({
  ...source,
  calendars: source.calendars.map(({ id, name, color, suggested, visibility }) => ({
    id,
    name,
    ...(color === undefined ? {} : { color }),
    suggested,
    visibility,
  })),
});
export type CalendarReadState = "ok" | "pending" | "failed" | "truncated";
export type CalendarSourceRead = { appId: string; state: CalendarReadState; error: CalendarSourceError | null };
/** Worst first: one failed window makes a source failed, one still open makes it pending. */
export const SEVERITY: Record<CalendarReadState, number> = { failed: 3, pending: 2, truncated: 1, ok: 0 };
/** A time for which a calendar did not give everything, and why. */
export type CalendarGap = CalendarRange & { key: string; read: CalendarSourceRead };
/** What is missing once calendars have answered for `range`. What each of them said before counts only outside of it. */
export const gapsAfter = (
  gaps: readonly CalendarGap[],
  range: CalendarRange,
  answers: ReadonlyMap<string, CalendarSourceRead>,
): CalendarGap[] => [
  ...gaps.flatMap((gap) =>
    answers.has(gap.key) && gap.from < range.to && gap.to > range.from
      ? [
          { ...gap, to: range.from },
          { ...gap, from: range.to },
        ].filter(({ from, to }) => from < to)
      : [gap],
  ),
  ...[...answers].flatMap(([key, read]) => (read.state === "ok" ? [] : [{ ...range, key, read }])),
];
/** How each calendar answered for `range`, by its key: the worst it said for a part of it. One without a gap is not named. */
export const worstIn = (gaps: readonly CalendarGap[], range: CalendarRange): Map<string, CalendarSourceRead> => {
  const worst = new Map<string, CalendarSourceRead>();
  for (const { key, read, from, to } of gaps) {
    const current = worst.get(key);
    if (from < range.to && to > range.from && (!current || SEVERITY[read.state] > SEVERITY[current.state])) worst.set(key, read);
  }
  return worst;
};
export type SourcedCalendarItem = CalendarItem & { appId: string };
type Whole<T extends CalendarItem["type"]> = Extract<CalendarItem, { type: T }>;
/** What only an opened entry shows: where it opens, its series, whether it is free time, and its version. */
type DetailOnly = { version?: undefined; ref?: undefined; open?: undefined; occurrence?: undefined; transparency?: undefined };
/**
 * An entry as the first picture carries it: what the calendar draws (title, time or due point, place, state) and no
 * more, so the page's HTML grows with the entries, not with their detail. Opening one reads its detail.
 */
export type DrawnCalendarItem = { appId: string; id: string; calendarId: string } & DetailOnly &
  (
    | { type: "event"; title: string; time: Whole<"event">["time"]; location: string | null; status: Whole<"event">["status"] }
    | { type: "deadline"; title: string; due: Whole<"deadline">["due"]; done: boolean }
    | { type: "busy"; time: Whole<"busy">["time"]; status: Whole<"busy">["status"] }
  );
/** An entry the page holds: a source's whole item, or the first picture's drawn one until it is read again. */
export type ShownCalendarItem = SourcedCalendarItem | DrawnCalendarItem;
/** Whether the page holds all an opened entry shows; busy time has no detail beyond what the calendar draws. */
export const hasDetail = (item: ShownCalendarItem) => item.type === "busy" || item.version !== undefined;
export const drawnItem = (item: SourcedCalendarItem): DrawnCalendarItem => {
  const { appId, id, calendarId } = item;
  if (item.type === "event")
    return { type: "event", appId, id, calendarId, title: item.title, time: item.time, location: item.location, status: item.status };
  if (item.type === "deadline") return { type: "deadline", appId, id, calendarId, title: item.title, due: item.due, done: item.done };
  return { type: "busy", appId, id, calendarId, time: item.time, status: item.status };
};
export type CalendarRange = { from: string; to: string };
/**
 * What the page shows, as its URL says: `null` selection means the default calendars. `first` is the first day in the
 * picture when it does not begin where `date` belongs, and `minute` the time at the upper edge of a day or a week.
 */
export type CloudCalendarRoute = { view: CloudCalendarView; date: string; first?: string; minute?: number; selection: string[] | null };

/** Where the calendar opens for an address; the height of an hour is this device's. */
export const placeOf = ({ view, date, first, minute }: CloudCalendarRoute, hourHeight?: number): TimeCalendarPlace => ({
  step: view,
  date,
  ...(first && { from: first }),
  ...(minute !== undefined && { minute }),
  ...(hourHeight !== undefined && { hourHeight }),
});
/** The address of a place. The calendar offers no year here, so it never reports one. */
export const routeAt = ({ step, date, from, minute }: TimeCalendarPlace, selection: string[] | null): CloudCalendarRoute => ({
  view: step === "year" ? "month" : step,
  date,
  ...(from && { first: from }),
  ...(minute !== undefined && { minute }),
  selection,
});

export const calendarKey = (appId: string, calendarId: string) => `${appId}:${calendarId}`;
/** Splits at the first colon: app IDs have none, calendar IDs may. */
export const splitCalendarKey = (key: string): { appId: string; calendarId: string } | null => {
  const at = key.indexOf(":");
  return at > 0 && at < key.length - 1 ? { appId: key.slice(0, at), calendarId: key.slice(at + 1) } : null;
};
/** The identity of an item across sources: IDs are opaque and may hold any character, so it is a tuple. */
export const itemKey = (item: ShownCalendarItem) => JSON.stringify([item.appId, item.calendarId, item.id]);

const isView = (value: string | null): value is CloudCalendarView => CLOUD_CALENDAR_VIEWS.includes(value as CloudCalendarView);
const isDateKey = (value: string | null): value is string =>
  value !== null && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`));

/** Reads the view, its date, and the chosen calendars from the page URL; anything unreadable falls back to the default. */
export const parseCloudCalendarRoute = (url: URL, dateConfig?: DateContext): CloudCalendarRoute => {
  const view = url.searchParams.get("view");
  const date = url.searchParams.get("date");
  const first = url.searchParams.get("first");
  const minute = url.searchParams.get("minute");
  return {
    view: isView(view) ? view : "week",
    date: isDateKey(date) ? date : dates.formatDateKey(dates.today(dateConfig), dateConfig),
    ...(isDateKey(first) && { first }),
    ...(minute && /^\d{1,4}$/.test(minute) && Number(minute) < 24 * 60 && { minute: Number(minute) }),
    selection: url.searchParams.has("cal") ? [...new Set(url.searchParams.getAll("cal").filter((key) => splitCalendarKey(key)))] : null,
  };
};

/** The page URL of a route. A changed choice of calendars is part of it; `cal=` alone means none. */
export const cloudCalendarHref = (route: CloudCalendarRoute): string => {
  const params = new URLSearchParams({ view: route.view, date: route.date });
  if (route.first) params.set("first", route.first);
  if (route.minute !== undefined) params.set("minute", String(route.minute));
  if (route.selection) {
    if (route.selection.length === 0) params.append("cal", "");
    for (const key of route.selection) params.append("cal", key);
  }
  return `${CLOUD_CALENDAR_PATH}?${params.toString()}`;
};

/** The calendars a person sees without a choice of their own: those their source suggests. */
export const defaultSelection = (sources: readonly CalendarSourceView[]): string[] =>
  sources.flatMap((source) =>
    source.calendars.filter((calendar) => calendar.suggested).map((calendar) => calendarKey(source.appId, calendar.id)),
  );

/** The route's choice, or the default; `null` when it equals the default, so the URL stays short. */
export const normalizeSelection = (selection: readonly string[], sources: readonly CalendarSourceView[]): string[] | null => {
  const fallback = defaultSelection(sources);
  const same = selection.length === fallback.length && fallback.every((key) => selection.includes(key));
  return same ? null : [...selection];
};

/** A `YYYY-MM-DD` key some days later or earlier, independent of any time zone. */
export const shiftDateKey = (key: string, days: number): string => {
  const [year = 1970, month = 1, day = 1] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
};
export const nextDateKey = (key: string): string => shiftDateKey(key, 1);

const midnight = (key: string, days: number, dateConfig?: DateContext) =>
  dates.addDays(dates.parseCalendarDate(key, dateConfig), days, dateConfig).toISOString();
const dayOf = (instant: string, dateConfig?: DateContext) => dates.formatDateKey(new Date(instant), dateConfig);

/** Days with entries ahead that the list's first picture reads; the calendar asks for more as the reader goes on. */
const LIST_DAYS = 14;
/**
 * The days the first load of a view covers: what the first picture draws, so the page's HTML holds no days the reader
 * does not see yet. The day view its day, the week view its week, two to four weeks from the week of their date on, the
 * month view the six weeks of its grid, and the list the days from today on. An address that names the first day in the
 * picture starts there. The browser loads the days around them.
 */
export const viewWindow = (
  { view, date, first }: Pick<CloudCalendarRoute, "view" | "date" | "first">,
  today: string,
  dateConfig?: DateContext,
): CalendarRange => {
  const context = { weekStartsOn: 1 as const, ...dateConfig };
  const at = dates.parseCalendarDate(date, context);
  const days =
    view === "list"
      ? LIST_DAYS
      : view === "day"
        ? 1
        : 7 * (isWeeksCalendarView(view) ? CALENDAR_STEP_WEEKS[view] : view === "week" ? 1 : 6);
  const start =
    view === "list"
      ? today
      : (first ??
        (view === "day"
          ? date
          : dates.formatDateKey(dates.startOfWeek(view === "month" ? dates.startOfMonth(at, context) : at, context), context)));
  return { from: midnight(start, 0, context), to: midnight(start, days, context) };
};

/** The most days one of the browser's reads asks for; the reader sees each part as it arrives. */
const READ_DAYS = 35;
/** Splits days the calendar asks for into reads, the ones in view first. */
export const readsFor = (
  range: TimeCalendarRange,
  visible: TimeCalendarRange,
  loaded: readonly TimeCalendarRange[] = [],
): TimeCalendarRange[] => {
  const parts: TimeCalendarRange[] = [];
  for (const missing of missingDays(range, loaded))
    for (let from = missing.from; from < missing.to; ) {
      // A part that begins with the picture holds all of a month but its last week.
      const end = from < visible.from && visible.from < shiftDateKey(from, READ_DAYS) ? visible.from : shiftDateKey(from, READ_DAYS);
      const to = end < missing.to ? end : missing.to;
      parts.push({ from, to });
      from = to;
    }
  const seen = (part: TimeCalendarRange) => part.from < visible.to && part.to > visible.from;
  return [...parts.filter(seen), ...parts.filter((part) => !seen(part))];
};
/** Whole days as the instants a request names. */
export const instantsOf = ({ from, to }: TimeCalendarRange, dateConfig?: DateContext): CalendarRange => ({
  from: instantOfDay(from, dateConfig),
  to: instantOfDay(to, dateConfig),
});

/** Splits days into requests the route accepts: at most six weeks and at most 42 × 24 hours each. */
export const requestRanges = (range: CalendarRange, dateConfig?: DateContext): CalendarRange[] => {
  const ranges: CalendarRange[] = [];
  let from = range.from;
  while (Date.parse(from) < Date.parse(range.to)) {
    const days = Date.parse(midnight(dayOf(from, dateConfig), CALENDAR_REQUEST_DAYS, dateConfig));
    const end = Math.min(days, Date.parse(from) + CALENDAR_REQUEST_MS, Date.parse(range.to));
    const to = end === Date.parse(range.to) ? range.to : new Date(end).toISOString();
    ranges.push({ from, to });
    from = to;
  }
  return ranges;
};

/** Splits chosen calendars into requests of at most 100. */
export const requestBatches = (keys: readonly string[]): string[][] => {
  const batches: string[][] = [];
  for (let index = 0; index < keys.length; index += CALENDAR_REQUEST_CALENDARS)
    batches.push(keys.slice(index, index + CALENDAR_REQUEST_CALENDARS));
  return batches;
};

/** The instants an item covers: an event its time, a deadline the point it is due. */
export const itemSpan = (item: ShownCalendarItem, dateConfig?: DateContext): { start: number; end: number } => {
  if (item.type === "deadline") {
    if (item.due.kind === "instant") {
      const at = Date.parse(item.due.at);
      return { start: at, end: at };
    }
    const start = Date.parse(midnight(item.due.date, 0, dateConfig));
    return { start, end: start };
  }
  if (item.time.kind === "instant") return { start: Date.parse(item.time.start), end: Date.parse(item.time.end) };
  return { start: Date.parse(midnight(item.time.start, 0, dateConfig)), end: Date.parse(midnight(item.time.end, 0, dateConfig)) };
};

/** Whether a source placed an item in a range: events overlap it, deadlines are due inside it. */
export const itemInRange = (item: ShownCalendarItem, range: CalendarRange, dateConfig?: DateContext): boolean => {
  const { start, end } = itemSpan(item, dateConfig);
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  return start === end ? start >= from && start < to : start < to && end > from;
};

/**
 * The next timed entry of today after `now`: what the status row names. The server keeps it in the month's first
 * picture, so the row says the same before and after the browser read the cut days (#6092).
 */
export const nextTodayItem = <T extends ShownCalendarItem>(items: readonly T[], now: string, today: string, dateConfig?: DateContext) => {
  const at = Date.parse(now);
  const end = Date.parse(midnight(today, 1, dateConfig));
  return items
    .flatMap((item) => (item.type !== "deadline" && item.time.kind === "instant" ? [{ item, start: Date.parse(item.time.start) }] : []))
    .filter((entry) => entry.start > at && entry.start < end)
    .sort((left, right) => left.start - right.start)[0];
};

/** A bounded detail lookup: the first day of a date event, or one millisecond at an instant or deadline. */
export const itemRange = (item: ShownCalendarItem, dateConfig?: DateContext): CalendarRange => {
  const { start } = itemSpan(item, dateConfig);
  const end = item.type !== "deadline" && item.time.kind === "date" ? Date.parse(midnight(item.time.start, 1, dateConfig)) : start + 1;
  return { from: new Date(start).toISOString(), to: new Date(end).toISOString() };
};

/**
 * Adds freshly read items: they replace what the read covered for its calendars, items of other days and other
 * calendars stay. Every item appears once, also when windows overlap.
 */
export const mergeItems = <T extends ShownCalendarItem>(
  current: readonly T[],
  incoming: readonly T[],
  read: { range: CalendarRange; calendars: ReadonlySet<string> },
  dateConfig?: DateContext,
): T[] => {
  const kept = current.filter(
    (item) => !read.calendars.has(calendarKey(item.appId, item.calendarId)) || !itemInRange(item, read.range, dateConfig),
  );
  const byKey = new Map(kept.map((item) => [itemKey(item), item]));
  for (const item of incoming) byKey.set(itemKey(item), item);
  return [...byKey.values()];
};

export type CalendarLookup = Map<string, { source: CalendarSourceView; calendar: CalendarChoice }>;
export const calendarLookup = (sources: readonly CalendarSourceView[]): CalendarLookup =>
  new Map(
    sources.flatMap((source) =>
      source.calendars.map((calendar) => [calendarKey(source.appId, calendar.id), { source, calendar }] as const),
    ),
  );

/** A calendar of Spaces names its Space; other apps name the app and the calendar. */
export const calendarLabel = (source: CalendarSourceView, calendar: CalendarChoice) =>
  source.appId === "spaces" ? calendar.name : `${source.name} · ${calendar.name}`;

export const itemTitle = (item: ShownCalendarItem, t: Messages) => (item.type === "busy" ? t.busy : item.title);

/** Where an item stands in the calendar, on the server as in the browser: dates stay dates, in the person's days. */
export const eventTimes = (item: ShownCalendarItem): { start: string; end: string; allDay: boolean } => {
  if (item.type === "deadline") {
    const due = item.due;
    return due.kind === "date"
      ? { start: due.date, end: nextDateKey(due.date), allDay: true }
      : { start: due.at, end: due.at, allDay: false };
  }
  return { start: item.time.start, end: item.time.end, allDay: item.time.kind === "date" };
};

/** The calendar's entry for an item. Nothing here can be changed; what is only busy time cannot be opened either. */
export const toCalendarEvent = (item: ShownCalendarItem, lookup: CalendarLookup, t: Messages): TimeCalendarEvent => {
  const entry = lookup.get(calendarKey(item.appId, item.calendarId));
  const cancelled = item.type !== "deadline" && item.status === "cancelled";
  const place = [cancelled ? t.cancelled : null, item.type === "event" ? item.location : null].filter(Boolean).join(" · ");
  return {
    id: itemKey(item),
    title: itemTitle(item, t),
    ...eventTimes(item),
    ...(item.type === "deadline" && { kind: "task", done: item.done }),
    ...(item.type === "busy" ? { busy: true } : { color: entry?.calendar.color, tone: "zinc" }),
    ...(cancelled && item.type === "event" && { icon: "calendar-cancel" }),
    lines: [place, entry ? calendarLabel(entry.source, entry.calendar) : ""].filter(Boolean),
    can: { move: false, resize: false, check: false },
  };
};

export type CalendarStatus =
  | { kind: "loading"; count: number; total: number }
  | { kind: "failed"; apps: string[]; count: number }
  | { kind: "truncated" }
  | { kind: "busy"; names: string[] }
  | null;

/**
 * The one line of status the head shows, most urgent first: calendars still loading, sources that failed, a read
 * that hit its budget, then calendars that show only busy time.
 */
export const calendarStatus = (
  selection: readonly string[],
  sources: readonly CalendarSourceView[],
  /** The state of each chosen calendar's last read, by calendar key. */
  reads: ReadonlyMap<string, CalendarSourceRead>,
): CalendarStatus => {
  const lookup = calendarLookup(sources);
  const chosen = selection.flatMap((key) => {
    const entry = lookup.get(key);
    return entry ? [{ key, ...entry }] : [];
  });
  const stateOf = (key: string) => reads.get(key)?.state ?? "pending";
  const loading = chosen.filter((entry) => stateOf(entry.key) === "pending").length;
  if (loading > 0) return { kind: "loading", count: loading, total: chosen.length };
  // A source that could not even list its calendars counts as failed, whatever the person chose.
  const failed = [
    ...new Set([
      ...sources.filter((source) => source.state === "failed").map((source) => source.name),
      ...chosen.filter((entry) => stateOf(entry.key) === "failed").map((entry) => entry.source.name),
    ]),
  ];
  if (failed.length > 0) return { kind: "failed", apps: failed, count: failed.length };
  if (chosen.some((entry) => stateOf(entry.key) === "truncated")) return { kind: "truncated" };
  const busy = chosen.filter((entry) => entry.calendar.visibility === "busy").map((entry) => calendarLabel(entry.source, entry.calendar));
  return busy.length > 0 ? { kind: "busy", names: busy } : null;
};
