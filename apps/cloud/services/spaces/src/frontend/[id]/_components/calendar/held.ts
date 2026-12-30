import { type DateContext, dates } from "@k2b/stdlib";
import type { CalendarItem, SpaceItem } from "@/contracts";
import { sameRecurrence } from "@/presentation/recurrence";

/** How an item repeats and since when, as a save compares it. `null` is an item that does not repeat. */
export type Repetition = { rrule: string; dtstart?: string | null } | null;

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

/** How an item that the server gave repeats. */
export const repetitionOf = (item: Pick<SpaceItem, "recurrence" | "startsAt">): Repetition =>
  item.recurrence && { rrule: item.recurrence.rrule, dtstart: item.recurrence.dtstart ?? item.startsAt };
/** Whether both repeat alike from the same moment on. A start that nobody named is no other one. */
export const sameRepetition = (one: Repetition, other: Repetition, dateConfig?: DateContext): boolean =>
  sameRecurrence(one, other, dateConfig) && (!one?.dtstart || !other?.dtstart || Date.parse(one.dtstart) === Date.parse(other.dtstart));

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

/** An event of a series, or an event that was changed on its own, after its series moved from one time to another. */
export const movedWith = (entry: Current, from: string, to: Date, dateConfig?: DateContext): Current => {
  const move = (time: string | null) => time && movedAlong(time, from, to, dateConfig);
  return { ...entry, recurrenceId: move(entry.recurrenceId), startsAt: move(entry.startsAt), endsAt: move(entry.endsAt) };
};
/** A change of the clock can put an event one hour beside where it was reckoned to be. */
const NEAR = 2 * 60 * MINUTE;

/** How a series repeats, without the date it begins and ends at: moving it changes both. */
const ruleOf = (repeats: Repetition | undefined) =>
  repeats && {
    rrule: repeats.rrule
      .split(";")
      .filter((part) => !/^(UNTIL|COUNT)=/iu.test(part))
      .join(";"),
  };
const DAY = 24 * 60 * MINUTE;
const monthOf = (wall: number) => new Date(wall).getUTCFullYear() * 12 + new Date(wall).getUTCMonth();
/** The same day and time some months later, at the latest on the last day of that month. */
const monthsAfter = (wall: number, months: number) => {
  const [date, month] = [new Date(wall), monthOf(wall) + months];
  const day = Math.min(date.getUTCDate(), new Date(Date.UTC(0, (month % 12) + 1, 0)).getUTCDate());
  return Date.UTC(Math.floor(month / 12), month % 12, day) + (((wall % DAY) + DAY) % DAY);
};

/** What the ids of the events of a series go by. */
type Names = {
  /** The series they are named after, and the date of its first event. That one has the id of the series alone. */
  source: string;
  first: string | undefined;
  /** How far the series has moved since, on the clock. */
  by: number;
  /** The series as it was read last: its title, where it begins, its excluded dates and its rule. */
  title: string;
  start: string | undefined;
  excluded: readonly string[];
  rrule: string;
};
const readNames = ({ title, recurrence }: CalendarItem): Pick<Names, "title" | "start" | "excluded" | "rrule"> => ({
  title,
  start: recurrence?.dtstart ?? undefined,
  excluded: [...(recurrence?.exdate ?? [])].sort(),
  rrule: recurrence?.rrule ?? "",
});

const weekdaysOf = (rrule: string) => /BYDAY=([^;]*)/iu.exec(rrule)?.[1];

/**
 * The ids of the entries in the calendar. The server names the events of a series by their dates, so all of them have
 * other ids once the series moves, and a daily one that moves by a day even gives an id to another event. Here an event
 * keeps its id: whatever someone holds, presses or reads goes on with it, whoever moved the series. That comes from the
 * entries alone. The date of an event goes back as far as its series has moved, and that is its name.
 */
const createIds = (items: () => readonly CalendarItem[], dateConfig?: DateContext) => {
  const zone = dateConfig?.timeZone ?? "UTC";
  const ids = new WeakMap<CalendarItem, string>();
  const series = new Map<string, Names>();
  /** What has an item of its own keeps the id it had first: an event that was changed alone, and what was a series once. */
  const own = new Map<string, string>();
  let seen: readonly CalendarItem[] = [];

  /** The names after the date `from` of a series became the date `to`. */
  const moved = (names: Names, from: string, to: string, next: ReturnType<typeof readNames>): Names => {
    const [before, after] = [wallOf(from, zone), wallOf(to, zone)];
    const days = Math.floor(after / DAY) - Math.floor(before / DAY);
    // A series that names its weekdays keeps them, so there an event of the same day is the same one.
    const weekdays = weekdaysOf(next.rrule);
    const stays = days % 7 !== 0 && weekdays !== undefined && weekdays === weekdaysOf(names.rrule);
    return { ...names, ...next, by: names.by + after - before - (stays ? days * DAY : 0) };
  };
  const nameOf = ({ source, first, by, start, rrule }: Names, date: string): string => {
    let name = new Date(date).toISOString();
    if (by !== 0) {
      const wall = wallOf(date, zone);
      const begins = start === undefined ? wall : wallOf(start, zone);
      // The next event is a month or a year later, however many days that is.
      const isMonths = /FREQ=(MONTHLY|YEARLY)/iu.test(rrule);
      name = instantOf(isMonths ? monthsAfter(begins - by, monthOf(wall) - monthOf(begins)) : wall - by, zone);
    }
    return name === first ? source : `${source}:${name}`;
  };
  /**
   * Whether a new series is the later part of one that ends now, as after "This and following". It goes on from the first
   * event that the other one lost.
   */
  const cutOff = (event: CalendarItem, before: readonly CalendarItem[], list: readonly CalendarItem[]): Names | undefined => {
    const next = readNames(event);
    if (!next.start || before.length === 0) return undefined;
    for (const [id, names] of series) {
      if (names.title !== next.title || !sameRecurrence(ruleOf(names) ?? null, ruleOf(next) ?? null, dateConfig)) continue;
      const dates = (from: readonly CalendarItem[]) =>
        from.flatMap((item) => (item.recurrenceId && rootOf(item) === id ? [Date.parse(item.recurrenceId)] : []));
      const [had, has] = [dates(before), dates(list)];
      const lost = Math.min(...had.filter((date) => !has.includes(date)));
      if (!Number.isFinite(lost) || has.some((date) => date > lost)) continue;
      // Nothing of the other one is left and this began before all of it, so the cut can lie before what was shown. Then nobody
      // can tell which of its events was which.
      if (has.length === 0 && Date.parse(next.start) < Math.min(...had)) continue;
      return moved(names, new Date(lost).toISOString(), next.start, next);
    }
  };
  /** Names what a read has brought. */
  const follow = () => {
    const list = items();
    if (list === seen) return;
    const before = seen;
    seen = list;
    const fresh = list.filter((item) => !ids.has(item));
    const tellers = new Map(fresh.flatMap((item) => (item.isRecurringInstance ? [[rootOf(item), item] as const] : [])));
    for (const [id, event] of tellers) {
      const [names, next] = [series.get(id), readNames(event)];
      if (!names) series.set(id, cutOff(event, before, list) ?? { ...next, source: id, first: next.start, by: 0 });
      else if (!names.start || !next.start || names.start === next.start) series.set(id, { ...names, ...next });
      else {
        // Without its first events a series begins at a later one, but its excluded dates go exactly as far as it does.
        const alike = names.excluded.length > 0 && names.excluded.length === next.excluded.length;
        const [from, to] = alike ? [names.excluded.at(-1)!, next.excluded.at(-1)!] : [names.start, next.start];
        series.set(id, moved(names, from, to, next));
      }
    }
    const taken = new Set(list.flatMap((item) => ids.get(item) ?? []));
    const name = (item: CalendarItem, wanted: string) => {
      let id = wanted;
      while (taken.has(id)) id += "+";
      taken.add(id);
      ids.set(item, id);
      if (!item.isRecurringInstance && series.has(rootOf(item))) own.set(item.id, id);
    };
    const rest = fresh.filter((item) => {
      const id = own.get(item.id);
      if (id !== undefined) name(item, id);
      return id === undefined;
    });
    for (const item of rest) {
      const [names, date] = [series.get(rootOf(item)), item.recurrenceId ?? item.startsAt];
      if (names && date) name(item, nameOf(names, date));
      else name(item, item.recurrenceId ? `${rootOf(item)}:${item.recurrenceId}` : item.id);
    }
  };
  const idOf = (item: CalendarItem): string => {
    follow();
    return ids.get(item) ?? item.id;
  };
  return idOf;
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
  const idOf = createIds(items, dateConfig);
  const newerThan = ({ item, at }: Held) => saves.filter((save) => save.at > at || save.shown.has(item));
  const repeatsIn = (item: CalendarItem, among: readonly CalendarItem[]): Repetition | undefined => {
    const series = seriesIdOf(item);
    const teller = item.recurrence || !series ? item : among.find((other) => seriesIdOf(other) === series && other.recurrence);
    return teller && (teller.recurrence ? { rrule: teller.recurrence.rrule, dtstart: teller.recurrence.dtstart } : null);
  };

  return {
    idOf,
    /** Something is pressed. What the calendar shows now is what the person sees. */
    take: () => {
      last = { at: ++clock, items: items() };
    },
    /**
     * The entry with this id as the calendar showed it when it was taken. If its series only moved in the meantime, the
     * person sees where it is now, and that counts.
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
    /** Where the entry is after this person's own saves. */
    current: (held: Held): Current => {
      const before = asCurrent(held.item);
      const own = newerThan(held);
      const entry = own.reduce((now, save) => save.apply(now), before);
      if (!entry.recurrenceId || entry.recurrenceId === before.recurrenceId) return entry;
      // Its series moved. The calendar may have read the new date already, which counts more than a reckoned one. What it
      // showed before that save still has the old date.
      const wanted = Date.parse(entry.recurrenceId);
      const away = (item: CalendarItem) => Math.abs(Date.parse(item.recurrenceId ?? "") - wanted);
      const read = items().filter(
        (item) =>
          !own.some((save) => save.shown.has(item)) &&
          (entry.follows
            ? item.isRecurringInstance && item.recurringEventId === entry.seriesId && away(item) < NEAR
            : item.id === entry.itemId),
      );
      const nearest = read.sort((one, other) => away(one) - away(other))[0];
      return { ...entry, recurrenceId: nearest?.recurrenceId ?? entry.recurrenceId };
    },
    /** The server has taken a change. */
    saved: (repeats: ReadonlyMap<string, Repetition>, apply: Save["apply"] = (entry) => entry) =>
      void saves.push({ at: ++clock, shown: new WeakSet(items()), repeats, apply }),
    /** Changes what the calendar shows of an entry until it reads again. It stays the entry that it was. */
    show: (id: string, change: (itemId: string) => void) => {
      const before = items().find((item) => idOf(item) === id);
      if (!before) return;
      change(before.id);
      const after = items().find((item) => item.id === before.id);
      if (!after) return;
      for (const save of saves) if (save.shown.has(before)) save.shown.add(after);
    },
  };
};
export type HeldEntries = ReturnType<typeof createHeld>;
