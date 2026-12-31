import { type DateContext, dates } from "@k2b/stdlib";
import type { CalendarItem, SpaceItem } from "@/contracts";
import { sameRecurrence } from "@/presentation/recurrence";

/** How an item repeats, since when and without which dates. `null` is an item that does not repeat. */
export type Repetition = { rrule: string; dtstart?: string | null; exdate?: readonly string[] } | null;

/** An entry as the calendar showed it when the person took hold of it. */
export type Held = {
  readonly item: CalendarItem;
  /** How its item or its series repeats. Nothing when only an event that was changed on its own was in view. */
  readonly repeats: Repetition | undefined;
  readonly at: number;
};

/** The entry as it is after the person's own saves. */
export type Current = {
  /** The item to write to: a single event, a changed event, or the series of one that follows it. */
  readonly itemId: string;
  readonly seriesId: string | null;
  /** The date the event has in its series, whatever its own time is. */
  readonly recurrenceId: string | null;
  readonly startsAt: string | null;
  readonly endsAt: string | null;
  /** Whether it follows its series. A changed event has an item of its own. */
  readonly follows: boolean;
};

const MINUTE = 60_000;
/** A moment as the clock of the zone shows it, in milliseconds that can be counted with. */
const wallOf = (instant: string | number, zone: string) => {
  const time = typeof instant === "number" ? instant : Date.parse(instant);
  const rest = ((time % MINUTE) + MINUTE) % MINUTE;
  return Date.parse(`${dates.instantToZonedInput(new Date(time - rest).toISOString(), zone).slice(0, 16)}:00Z`) + rest;
};
const instantOf = (wall: number, zone: string) => {
  const rest = ((wall % MINUTE) + MINUTE) % MINUTE;
  const clock = new Date(wall - rest).toISOString().slice(0, 19);
  return new Date(Date.parse(dates.zonedDateTimeToInstant(clock, zone, { disambiguation: "compatible" })) + rest).toISOString();
};
/**
 * Moves a time as far as another one went, counted on the clock: from nine to ten stays one hour, and a week stays a week,
 * also when only one of the two crosses a change of the clock.
 */
export const movedAlong = (time: string, from: string, to: Date, dateConfig?: DateContext): string => {
  const zone = dateConfig?.timeZone ?? "UTC";
  return instantOf(wallOf(time, zone) + wallOf(to.getTime(), zone) - wallOf(from, zone), zone);
};

const instantsOf = (dates: readonly string[] | undefined) => new Set(dates?.map((date) => Date.parse(date)));
/**
 * Whether a series was moved since it was seen. It begins somewhere else, or it begins there again with another event: the
 * first ones were deleted, and the next one went to their place with all others. The deleted dates go along with it, so
 * one of them now lies before the start, or the start is no deleted date any more.
 */
const isMoved = (seen: Repetition, now: Repetition): boolean => {
  if (!seen?.dtstart || !now?.dtstart) return false;
  const start = Date.parse(seen.dtstart);
  const [before, after] = [instantsOf(seen.exdate), instantsOf(now.exdate)];
  if (Date.parse(now.dtstart) !== start || (before.has(start) && !after.has(start))) return true;
  return [...after].some((date) => date < start && !before.has(date));
};
/** How an item that the server gave repeats. */
export const repetitionOf = (item: Pick<SpaceItem, "recurrence" | "startsAt">): Repetition =>
  item.recurrence && { ...item.recurrence, dtstart: item.recurrence.dtstart ?? item.startsAt };
/** Whether a series still repeats as it was seen, from the same moment on. A start that nobody named is no other one. */
export const sameRepetition = (seen: Repetition, now: Repetition, dateConfig?: DateContext): boolean =>
  sameRecurrence(seen, now, dateConfig) && !isMoved(seen, now);

const seriesIdOf = (item: CalendarItem) => (item.recurrenceId ? (item.recurringEventId ?? item.id) : null);
/** The item that says how an entry repeats. */
export const rootOf = (item: CalendarItem) => seriesIdOf(item) ?? item.id;
const asCurrent = (item: CalendarItem): Current => {
  const { recurrenceId, startsAt, endsAt } = item;
  const follows = Boolean(item.isRecurringInstance);
  const entry = { itemId: item.id, seriesId: seriesIdOf(item), recurrenceId, startsAt, endsAt, follows };
  if (!follows || !recurrenceId || !startsAt || !endsAt) return entry;
  // It begins at its date in the series, also while the calendar already shows it where this person put it.
  const length = Date.parse(endsAt) - Date.parse(startsAt);
  return { ...entry, startsAt: recurrenceId, endsAt: new Date(Date.parse(recurrenceId) + length).toISOString() };
};

const DAY = 24 * 60 * MINUTE;
const dayOf = (wall: number) => Math.floor(wall / DAY);
const monthOf = (wall: number) => new Date(wall).getUTCFullYear() * 12 + new Date(wall).getUTCMonth();
/** How many months lie between two events. Nothing for a series that counts in days. */
const monthsBetween = (rrule: string): number | undefined => {
  const [, every] = /FREQ=(MONTHLY|YEARLY)/iu.exec(rrule) ?? [];
  if (!every) return undefined;
  return (every.toUpperCase() === "YEARLY" ? 12 : 1) * Number(/INTERVAL=(\d+)/iu.exec(rrule)?.[1] ?? 1);
};
/**
 * Where a date of a series is once the event of `from` is at `to`, all of them on the clock. An event stays as many days
 * or months after that one as it was, also when the months are not equally long and over a change of the clock. As on the
 * server, a series that came to a shorter month stays on the last day it had there.
 */
const movedDate = (date: number, from: number, to: number, rrule: string): number => {
  const step = monthsBetween(rrule);
  if (step === undefined) return to + (dayOf(date) - dayOf(from)) * DAY;
  const first = monthOf(to);
  const last = first + monthOf(date) - monthOf(from);
  let day = new Date(to).getUTCDate();
  const until = (month: number) => (day = Math.min(day, new Date(Date.UTC(0, (month % 12) + 1, 0)).getUTCDate()));
  for (let month = first; month < last; month += step) until(month);
  until(last);
  return Date.UTC(Math.floor(last / 12), last % 12, day) + to - dayOf(to) * DAY;
};

/** An event of a series, or an event that was changed on its own, after the event of `from` went to `to` with its series. */
export const movedWith = (entry: Current, from: string, to: Date, rrule: string, dateConfig?: DateContext): Current => {
  const { recurrenceId } = entry;
  if (!recurrenceId) return entry;
  const zone = dateConfig?.timeZone ?? "UTC";
  const date = instantOf(movedDate(wallOf(recurrenceId, zone), wallOf(from, zone), wallOf(to.getTime(), zone), rrule), zone);
  const move = (time: string | null) => time && movedAlong(time, recurrenceId, new Date(date), dateConfig);
  return { ...entry, recurrenceId: date, startsAt: move(entry.startsAt), endsAt: move(entry.endsAt) };
};

/** How a series repeats, without the date it begins and ends at: moving it changes both. */
const ruleOf = (repeats: Repetition | undefined) =>
  repeats && {
    rrule: repeats.rrule
      .split(";")
      .filter((part) => !/^(UNTIL|COUNT)=/iu.test(part))
      .join(";"),
  };
/**
 * Whether a series that was read after a cut is what the cut left of it: it ends earlier at most. Someone else can have
 * moved it since, and then its dates are those of other events.
 */
export const isEarlierPart = (before: Repetition, now: Repetition, dateConfig?: DateContext): boolean => {
  const [rule, ruleNow] = [ruleOf(before), ruleOf(now)];
  return Boolean(rule && ruleNow) && sameRecurrence(rule ?? null, ruleNow ?? null, dateConfig) && !isMoved(before, now);
};

/** What the ids of the events of a series go by. */
type Names = {
  /** The series they are named after, and the date of its first event. That one has the id of the series alone. */
  source: string;
  first: string | undefined;
  /** The date that its first one now is named after, on the clock. The others follow it. */
  origin: number;
  /** From this name on they are those of the later part, which was cut off. */
  end?: string;
  /** The series as it was read or saved last. */
  repeats: NonNullable<Repetition>;
};
/**
 * The ids of the entries in the calendar. The server names the events of a series by their dates, so all of them have
 * other ids once the series moves, and a daily one that moves by a day even gives an id to another event. Here an event
 * keeps its id through a move of this person that the server confirmed: the page knows from where to where, and the answer
 * names the series that came of it. When a read shows a series somewhere else without that, someone else moved it or an
 * answer was lost. Then nobody can tell which event is which, so all of them get ids that no event had before.
 */
const createIds = (items: () => readonly CalendarItem[], dateConfig?: DateContext) => {
  const zone = dateConfig?.timeZone ?? "UTC";
  const ids = new WeakMap<CalendarItem, string>();
  const series = new Map<string, Names>();
  /** What has an item of its own keeps the id it had first: an event that was changed alone, and what was a series once. */
  const own = new Map<string, string>();
  /** The entry that shows a change before the calendar reads again. */
  let changing: { itemId: string; id: string } | undefined;
  let seen: readonly CalendarItem[] = [];
  let others = 0;

  const startsOf = (source: string, repeats: NonNullable<Repetition>): Names => {
    const first = repeats.dtstart ? new Date(repeats.dtstart).toISOString() : undefined;
    return { source, first, origin: first ? wallOf(first, zone) : 0, repeats };
  };
  /** The date that an event is named after, on the clock. */
  const originOf = ({ origin, repeats }: Names, date: string): number =>
    repeats.dtstart ? movedDate(wallOf(date, zone), wallOf(repeats.dtstart, zone), origin, repeats.rrule) : wallOf(date, zone);
  const dateOf = (names: Names, date: string): string => {
    const { origin, repeats } = names;
    const isWhereItWas = !repeats.dtstart || wallOf(repeats.dtstart, zone) === origin;
    return isWhereItWas ? new Date(date).toISOString() : instantOf(originOf(names, date), zone);
  };
  const nameOf = (names: Names, date: string): string => {
    const { source, first, end } = names;
    const name = dateOf(names, date);
    if (end !== undefined && name >= end) return `${source}+:${name}`;
    return name === first ? source : `${source}:${name}`;
  };
  /** Names what a read has brought. */
  const follow = () => {
    const list = items();
    if (list === seen) return;
    seen = list;
    const fresh = list.filter((item) => {
      if (ids.has(item)) return false;
      if (item.id !== changing?.itemId) return true;
      ids.set(item, changing.id);
      return false;
    });
    const tellers = new Map(fresh.flatMap((item) => (item.isRecurringInstance ? [[rootOf(item), item] as const] : [])));
    for (const [id, { recurrence }] of tellers) {
      if (!recurrence) continue;
      const names = series.get(id);
      if (!names) series.set(id, startsOf(id, recurrence));
      else if (isMoved(names.repeats, recurrence)) series.set(id, startsOf(`${id}~${++others}`, recurrence));
      else series.set(id, { ...names, repeats: recurrence });
    }
    const taken = new Set(list.flatMap((item) => ids.get(item) ?? []));
    const name = (item: CalendarItem, wanted: string) => {
      let id = wanted;
      while (taken.has(id)) id += "+";
      taken.add(id);
      ids.set(item, id);
      if (!item.isRecurringInstance && (item.recurrenceId || series.has(item.id))) own.set(item.id, id);
    };
    const rest = fresh.filter((item) => {
      const id = own.get(item.id);
      if (id !== undefined) name(item, id);
      return id === undefined;
    });
    for (const item of rest) {
      const [names, date] = [series.get(rootOf(item)), item.recurrenceId ?? item.startsAt];
      // An event on its own does not say whether its series was moved. Neither does an item that repeats no more.
      const isKnown = tellers.has(rootOf(item)) || (!item.recurrenceId && names?.repeats.dtstart === item.startsAt);
      if (names && date) name(item, isKnown ? nameOf(names, date) : `${item.id}~${++others}`);
      else name(item, item.id);
    }
  };
  const idOf = (item: CalendarItem): string => {
    follow();
    return ids.get(item) ?? item.id;
  };
  return {
    idOf,
    /** Runs a change of an item that shows at once, which stays the entry `id`. */
    changing: (itemId: string, id: string, change: () => void) => {
      changing = { itemId, id };
      change();
      follow();
      changing = undefined;
    },
    /** The id that the event of this date has, as far as its series is known. */
    at: (seriesId: string, date: string): string | undefined => {
      follow();
      const names = series.get(seriesId);
      return names && nameOf(names, date);
    },
    /** The server has moved the event of the date `from` of a series with the following ones. `saved` is the series they are now. */
    moved: (item: SpaceItem, from: string, saved: SpaceItem) => {
      follow();
      const [before, repeats] = [repetitionOf(item), repetitionOf(saved)];
      const names = series.get(item.id) ?? (before && startsOf(item.id, before));
      if (!names || !repeats) return;
      if (saved.id !== item.id) series.set(item.id, { ...names, end: dateOf(names, from) });
      series.set(saved.id, { ...names, origin: originOf(names, from), repeats });
    },
    /** The server has given the event `id` an item of its own. */
    alone: (itemId: string, id: string) => void own.set(itemId, id),
  };
};
/** What one save of this person changed about the entries that the calendar still shows as they were. */
type Save = {
  at: number;
  /** The items that were shown when it was saved. A read brings new ones, which already hold it. */
  shown: WeakSet<CalendarItem>;
  repeats: ReadonlyMap<string, Repetition>;
  apply: (entry: Current) => Current;
};

/**
 * What this person knew when they took hold of an entry. A save sends that, never something that was read later: the
 * server then refuses it when someone else changed the repetition in between. This person's own saves count at once, also
 * while the calendar has not read them yet, so moving something twice in quick succession is never refused.
 */
export const createHeld = (items: () => readonly CalendarItem[], dateConfig?: DateContext) => {
  let clock = 0;
  let last = { at: 0, items: items() };
  const saves: Save[] = [];
  let doubt = { at: 0, shown: new WeakSet<CalendarItem>() };
  const { idOf, at, changing, moved, alone } = createIds(items, dateConfig);
  const newerThan = ({ item, at }: Held) => saves.filter((save) => save.at > at || save.shown.has(item));
  const repeatsIn = (item: CalendarItem, among: readonly CalendarItem[]): Repetition | undefined => {
    const series = seriesIdOf(item);
    const teller = item.recurrence || !series ? item : among.find((other) => seriesIdOf(other) === series && other.recurrence);
    return teller && teller.recurrence;
  };

  /** Where the entry is after this person's own saves. */
  const current = (held: Held): Current => {
    const before = asCurrent(held.item);
    const own = newerThan(held);
    const entry = own.reduce((now, save) => save.apply(now), before);
    if (!entry.recurrenceId || entry.recurrenceId === before.recurrenceId) return entry;
    // Its series moved. The calendar may have read the new date already, which counts more than a reckoned one. What it
    // showed before that save still has the old date.
    const read = items().find((item) => idOf(item) === idOf(held.item) && !own.some((save) => save.shown.has(item)));
    return { ...entry, recurrenceId: read?.recurrenceId ?? entry.recurrenceId };
  };

  return {
    idOf,
    moved,
    alone,
    /** Something is pressed. What the calendar shows now is what the person sees. */
    take: () => {
      last = { at: ++clock, items: items() };
    },
    /**
     * The entry with this id as the calendar showed it when it was taken. If this person's own move of its series was read
     * in the meantime, they see where it is now, and that counts.
     */
    find: (id: string): Held | undefined => {
      const [before, now] = [last.items, items()].map((list) => list.find((item) => idOf(item) === id));
      if (before && before !== now) {
        const repeats = repeatsIn(before, last.items);
        const rules = [ruleOf(repeats), now && ruleOf(repeatsIn(now, items()))];
        const isSame = now && (rules[0] && rules[1] ? sameRecurrence(rules[0], rules[1], dateConfig) : rules[0] === rules[1]);
        if (!isSame) return { item: before, at: last.at, repeats };
      }
      return now && { item: now, at: now === before ? last.at : ++clock, repeats: repeatsIn(now, items()) };
    },
    /** How the item or the series repeats as far as this person knows: from their own last save, else as it was shown. */
    repeats: (held: Held, itemId: string): Repetition | undefined => {
      const own = newerThan(held).findLast((save) => save.repeats.has(itemId));
      return own ? own.repeats.get(itemId) : held.repeats;
    },
    current,
    /** Whether someone else moved the entry since, as far as the calendar has read: its date can be the one of another event now. */
    isMoved: (held: Held): boolean => {
      const { itemId, seriesId, recurrenceId, follows } = current(held);
      if (!seriesId || !recurrenceId) return false;
      if (follows) return (at(seriesId, recurrenceId) ?? idOf(held.item)) !== idOf(held.item);
      const own = newerThan(held);
      const read = items().find((item) => item.id === itemId && !own.some((save) => save.shown.has(item)));
      return (
        read !== undefined &&
        (seriesIdOf(read) !== seriesId || !read.recurrenceId || Date.parse(read.recurrenceId) !== Date.parse(recurrenceId))
      );
    },
    /** The server has taken a change. */
    saved: (repeats: ReadonlyMap<string, Repetition>, apply: Save["apply"] = (entry) => entry) =>
      void saves.push({ at: ++clock, shown: new WeakSet(items()), repeats, apply }),
    /** Nobody knows what became of a change of a series: it failed, or a read may have shown it before its answer. */
    doubted: () => {
      doubt = { at: ++clock, shown: new WeakSet(items()) };
    },
    /** Whether the entry is from before such a change, so that its date can be the one of another event now. */
    isDoubtful: ({ item, at }: Held): boolean => doubt.at > at || doubt.shown.has(item),
    /** Changes what the calendar shows of an entry until it reads again. It stays the entry that it was. */
    show: (id: string, change: (itemId: string) => void) => {
      const before = items().find((item) => idOf(item) === id);
      if (!before) return;
      changing(before.id, id, () => change(before.id));
      const after = items().find((item) => item.id === before.id);
      if (!after) return;
      for (const save of saves) if (save.shown.has(before)) save.shown.add(after);
    },
  };
};
export type HeldEntries = ReturnType<typeof createHeld>;
