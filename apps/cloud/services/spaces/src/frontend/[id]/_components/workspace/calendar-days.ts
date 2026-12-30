import { type DateContext, dates } from "@k2b/stdlib";
import type { TimeCalendarLoad, TimeCalendarRange } from "@k2b/ui/v2";
import { batch, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { CalendarItem } from "@/contracts";
import { type CalendarRange, instantOfDay, itemsTouching, mergeCalendarItems } from "../calendar/range";

/** How far from the days in view the loaded ones stay in memory, in each direction. */
const HELD_DAYS = 550;
/** The days a refresh reads at least from the first day in view on, and before it: what the calendar keeps ready. */
const AHEAD = 77;
const BEFORE = 35;
/** The most days the server gives at once. */
const AT_ONCE = 366;

export const addDaysToKey = (key: string, days: number): string =>
  new Date(Date.parse(`${key}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The days of a window that runs from midnight to midnight. */
export const daysOfRange = (range: CalendarRange, dateConfig?: DateContext): TimeCalendarRange => ({
  from: dates.formatDateKey(new Date(range.from), dateConfig),
  to: dates.formatDateKey(new Date(range.to), dateConfig),
});

/** The days a refresh reads for the ones in view. A list can show more than the server gives at once; it asks for the rest. */
export const refreshedDays = ({ from, to }: TimeCalendarRange): TimeCalendarRange => {
  const most = addDaysToKey(from, AT_ONCE);
  if (addDaysToKey(from, AHEAD) <= to) return { from, to: to < most ? to : most };
  return { from: addDaysToKey(from, -BEFORE), to: addDaysToKey(from, AHEAD) };
};

/** Days in order and without gaps between those that touch. */
export const joinedDays = (ranges: readonly TimeCalendarRange[]): TimeCalendarRange[] => {
  const result: TimeCalendarRange[] = [];
  for (const range of [...ranges].sort((a, b) => (a.from < b.from ? -1 : 1))) {
    const last = result.at(-1);
    if (last && range.from <= last.to) last.to = range.to > last.to ? range.to : last.to;
    else result.push({ ...range });
  }
  return result;
};

/** The part of the days that lies in `held`. */
export const clippedDays = (ranges: readonly TimeCalendarRange[], held: TimeCalendarRange): TimeCalendarRange[] =>
  ranges.flatMap(({ from, to }) => {
    const part = { from: from > held.from ? from : held.from, to: to < held.to ? to : held.to };
    return part.from < part.to ? [part] : [];
  });

/** The days to keep around the ones just read. The ones in view always stay: a list can show more than a year. */
export const heldDays = (read: TimeCalendarRange, visible: TimeCalendarRange, around: number): TimeCalendarRange => ({
  from: addDaysToKey(read.from < visible.from ? read.from : visible.from, -around),
  to: addDaysToKey(read.to > visible.to ? read.to : visible.to, around),
});

/** The days of `range` that are not in `loaded`, which are in order and do not touch. */
export const missingDays = (range: TimeCalendarRange, loaded: readonly TimeCalendarRange[]): TimeCalendarRange[] => {
  const missing: TimeCalendarRange[] = [];
  let from = range.from;
  for (const part of clippedDays(loaded, range)) {
    if (from < part.from) missing.push({ from, to: part.from });
    from = part.to;
  }
  if (from < range.to) missing.push({ from, to: range.to });
  return missing;
};

type Read = { items: CalendarItem[]; days: TimeCalendarRange };

/**
 * The days of a Space's calendar in the browser: which are loaded, on their way or failed, and the entries they brought.
 * The calendar asks for what it needs (`need`). A day that was not read never counts as free.
 *
 * Whatever changes the entries in another way, such as a refresh or a saved move, makes the reads that were under way
 * out of date. They run again instead of bringing back what was there before.
 */
export const createCalendarDays = (params: {
  dateConfig?: DateContext;
  initial: Read & { omitted?: Record<string, number> };
  load: (range: CalendarRange, signal: AbortSignal) => Promise<CalendarItem[]>;
  /** Runs a load, again when it was out of date before it was there. */
  read: <T>(load: () => Promise<T>) => Promise<T>;
  /** The days in view, which are never let go. */
  visible: () => TimeCalendarRange;
}) => {
  const [items, setItems] = createSignal(params.initial.items);
  const [loaded, setLoaded] = createSignal<readonly TimeCalendarRange[]>([params.initial.days]);
  const [asked, setAsked] = createSignal<readonly TimeCalendarLoad[]>([]);
  const [omitted, setOmitted] = createSignal<Readonly<Record<string, number>> | undefined>(params.initial.omitted);
  /** Counts what made reads out of date. */
  let version = 0;
  const disposed = new AbortController();
  onCleanup(() => disposed.abort());

  const instants = ({ from, to }: TimeCalendarRange): CalendarRange => ({
    from: instantOfDay(from, params.dateConfig),
    to: instantOfDay(to, params.dateConfig),
  });
  /** Nothing is left out any more on days that were read whole. */
  const complete = ({ from, to }: TimeCalendarRange) => {
    const rest = Object.entries(untrack(omitted) ?? {}).filter(([day]) => day < from || day >= to);
    setOmitted(rest.length > 0 ? Object.fromEntries(rest) : undefined);
  };
  const merge = (read: Read) => {
    const range = instants(read.days);
    setItems((current) => mergeCalendarItems({ ...range, items: current }, { ...range, items: read.items }, params.dateConfig).items);
    complete(read.days);
  };
  /** Lets go of days far from the ones just read and the ones in view, and of the entries only they had. */
  const letGo = (read: TimeCalendarRange) => {
    const held = heldDays(read, untrack(params.visible), HELD_DAYS);
    const kept = untrack(loaded).filter(({ from, to }) => from < held.to && to > held.from);
    if (kept.length === untrack(loaded).length) return;
    setLoaded(kept);
    const touching = kept.map((range) => itemsTouching(instants(range), params.dateConfig));
    setItems((current) => current.filter((item) => touching.some((touches) => touches(item))));
  };
  /** Reads days until nothing changed meanwhile. */
  const readDays = async (range: TimeCalendarRange, signal: AbortSignal): Promise<CalendarItem[] | undefined> => {
    while (!signal.aborted && !disposed.signal.aborted) {
      let started = version;
      const read = await params.read(() => {
        started = version;
        return params.load(instants(range), signal);
      });
      if (started === version && !signal.aborted && !disposed.signal.aborted) return read;
    }
  };

  const need = async (range: TimeCalendarRange, signal: AbortSignal): Promise<void> => {
    const request: TimeCalendarLoad = { ...range, state: "loading" };
    // Another try takes the place of the ones that failed there.
    setAsked((current) => [
      ...current.filter(({ from, to, state }) => state !== "failed" || from >= range.to || to <= range.from),
      request,
    ]);
    const drop = (instead: readonly TimeCalendarLoad[] = []) =>
      setAsked((current) => (current.includes(request) ? [...current.filter((entry) => entry !== request), ...instead] : current));
    signal.addEventListener("abort", () => drop(), { once: true });
    try {
      const read = await readDays(range, signal);
      if (!read) return;
      batch(() => {
        merge({ items: read, days: range });
        setLoaded((current) => joinedDays([...current, range]));
        drop();
        letGo(range);
      });
    } catch {
      if (!disposed.signal.aborted) drop([{ ...range, state: "failed" }]);
    }
  };

  /** Reads days whole that the first picture cut. */
  const readWhole = async (range: TimeCalendarRange, signal: AbortSignal): Promise<CalendarItem[]> => {
    const read = await readDays(range, signal);
    if (!read) return [];
    batch(() => merge({ items: read, days: range }));
    return read;
  };

  return {
    items,
    omitted,
    load: createMemo((): readonly TimeCalendarLoad[] => [
      ...loaded().map((range): TimeCalendarLoad => ({ ...range, state: "loaded" })),
      ...asked(),
    ]),
    need,
    readWhole,
    /** What a later read is compared with: see `refresh`. */
    version: () => version,
    /**
     * The same entries, read again. Days outside keep showing what they had, and count as not loaded, so the calendar
     * reads them again when someone looks at them. A read that began before a change was saved is left out; the refresh
     * that follows every change brings the days as they are now.
     */
    refresh: (read: Read, began: number) => {
      if (began !== version) return;
      version++;
      batch(() => {
        merge(read);
        setLoaded([read.days]);
        setAsked((current) => current.filter(({ state }) => state === "loading"));
      });
    },
    /** Another filter: other entries altogether. */
    replace: (read: Read) => {
      version++;
      batch(() => {
        setItems(read.items);
        setOmitted(undefined);
        setLoaded([read.days]);
        setAsked((current) => current.filter(({ state }) => state === "loading"));
      });
    },
    /** The server has something else than any read that is under way, which therefore runs again or is left out. */
    outdated: () => void version++,
    /** A change the server has taken, shown before the entries are read again. */
    patch: (id: string, change: Partial<CalendarItem>) => {
      version++;
      setItems((current) => current.map((item) => (item.id === id ? { ...item, ...change } : item)));
    },
  };
};

export type CalendarDays = ReturnType<typeof createCalendarDays>;
