import { type DateContext, dates } from "@k2b/stdlib";
import type { CalendarItem, SpaceItem } from "@/contracts";
import { sameRecurrence } from "@/presentation/recurrence";
import { parseRecurrenceRule, type SplitRecurringEvent, splitRecurringEvent } from "@/service/recurrence";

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

/** Whether the date of an event is taken out of its series. */
const leavesOut = ({ exdate }: NonNullable<Repetition>, date: string): boolean =>
  exdate?.some((other) => Date.parse(other) === Date.parse(date)) ?? false;
/**
 * Whether a series was moved since it was seen: it begins somewhere else, or its deleted first date is an event again,
 * because the first one that was left went there with all others.
 */
const isMoved = (seen: Repetition, now: Repetition): boolean => {
  if (!seen?.dtstart || !now?.dtstart) return false;
  const { dtstart } = seen;
  return Date.parse(now.dtstart) !== Date.parse(dtstart) || (leavesOut(seen, dtstart) && !leavesOut(now, dtstart));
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

/** What a series and the later part of it are after the event of `from` went to `to` with the following ones, as the server cuts it. */
const cutAt = (item: SpaceItem, from: string, to: string, dateConfig?: DateContext): SplitRecurringEvent | null => {
  const { id, title, startsAt, endsAt, recurrence } = item;
  if (!startsAt || !endsAt || !recurrence) return null;
  const { rrule, exdate, dtstart } = recurrence;
  const event = { id, title, start: startsAt, end: endsAt, recurrence: { rrule, exdate, dtstart: dtstart ?? startsAt } };
  return splitRecurringEvent({ event, recurrenceId: from, nextStart: to, dateConfig });
};

/**
 * Whether the earlier part of a series ends right before the event of `from`. The server ends it by its number of events,
 * or by a time where the installation's zone and this person's do not have the same number before it.
 */
const endsAtCut = (rrule: string, cut: SplitRecurringEvent, from: string): boolean => {
  const { count, until } = parseRecurrenceRule(rrule);
  if (count !== undefined) return count === parseRecurrenceRule(cut.previousRrule).count;
  const before = until ? Date.parse(from) - until.getTime() : 0;
  return before > 0 && before < DAY / 2;
};

/** How a series repeats, without the date it begins and ends at: moving it changes both. */
const ruleOf = (repeats: Repetition | undefined) =>
  repeats && {
    rrule: repeats.rrule
      .split(";")
      .filter((part) => !/^(UNTIL|COUNT)=/iu.test(part))
      .join(";"),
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
  /** The series as it was read last. */
  title: string;
  repeats: NonNullable<Repetition>;
};
/** A move of a series that this person sends. */
type SeriesMove = {
  seriesId: string;
  /** What the events were called before it. */
  names: Names;
  /** The date of the first event that moves, and where it goes. */
  from: string;
  to: string;
  /** What the server leaves when it cuts the series there. */
  cut: SplitRecurringEvent | null;
  /** The entries that a read brought with it before its answer. They stand where they are now. */
  brought: WeakSet<CalendarItem>;
  isRead: boolean;
};

/** What a read has brought: an entry of each series, and the events that were there before it. */
type Read = { tellers: ReadonlyMap<string, CalendarItem>; gone: readonly CalendarItem[] };

/**
 * The ids of the entries in the calendar. The server names the events of a series by their dates, so all of them have
 * other ids once the series moves, and a daily one that moves by a day even gives an id to another event. Here an event
 * keeps its id through the moves of this person, who sees it go: the page knows from where to where. After a move of
 * someone else nobody can tell which event is which, so all of them get ids that no event had before.
 */
const createIds = (items: () => readonly CalendarItem[], dateConfig?: DateContext) => {
  const zone = dateConfig?.timeZone ?? "UTC";
  const ids = new WeakMap<CalendarItem, string>();
  const series = new Map<string, Names>();
  /** What has an item of its own keeps the id it had first: an event that was changed alone, and what was a series once. */
  const own = new Map<string, string>();
  /** What was sent and has no answer yet. A read can bring it before that. */
  const moves = new Set<SeriesMove>();
  /** The entry that shows a change before the calendar reads again. */
  let changing: { itemId: string; id: string } | undefined;
  let seen: readonly CalendarItem[] = [];
  let others = 0;

  const startsOf = (source: string, title: string, repeats: NonNullable<Repetition>): Names => {
    const first = repeats.dtstart ? new Date(repeats.dtstart).toISOString() : undefined;
    return { source, first, origin: first ? wallOf(first, zone) : 0, title, repeats };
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
  /** The series that a move left at its new place has the names from before. */
  const goAlong = ({ seriesId, names, from }: SeriesMove, id: string, repeats: NonNullable<Repetition>) => {
    series.set(id, { ...names, origin: originOf(names, from), repeats });
    const earlier = id === seriesId ? undefined : series.get(seriesId);
    if (earlier?.source === names.source) series.set(seriesId, { ...earlier, end: dateOf(names, from) });
  };
  /**
   * Whether a series is what a move without an answer has left. Someone else can have moved it to the same place from
   * another event, so the place alone says nothing: the parts have to be those of a cut at this very event.
   */
  const isLeftBy = (move: SeriesMove, id: string, title: string, repeats: NonNullable<Repetition>, read: Read): boolean => {
    const { seriesId, names, from, to, cut } = move;
    if (!repeats.dtstart || Date.parse(repeats.dtstart) !== Date.parse(to)) return false;
    if (id === seriesId) return isMoved(names.repeats, repeats) && leavesOut(repeats, to) === leavesOut(names.repeats, from);
    if (series.has(id) || title !== names.title || !cut) return false;
    if (!sameRecurrence({ rrule: cut.nextRrule, dtstart: to }, repeats, dateConfig)) return false;
    const earlier = read.tellers.get(seriesId)?.recurrence;
    if (earlier) return endsAtCut(earlier.rrule, cut, from);
    // Nothing of the earlier part was read. Then none of its events that were in the calendar can be gone.
    return read.gone.every((item) => rootOf(item) !== seriesId || !item.recurrenceId || Date.parse(item.recurrenceId) >= Date.parse(from));
  };
  /** Names what a read has brought. */
  const follow = () => {
    const list = items();
    if (list === seen) return;
    const before = seen;
    seen = list;
    const fresh = list.filter((item) => {
      if (ids.has(item)) return false;
      if (item.id !== changing?.itemId) return true;
      ids.set(item, changing.id);
      return false;
    });
    const tellers = new Map(fresh.flatMap((item) => (item.isRecurringInstance ? [[rootOf(item), item] as const] : [])));
    const listed = new Set(list);
    const read = { tellers, gone: moves.size > 0 ? before.filter((item) => item.isRecurringInstance && !listed.has(item)) : [] };
    for (const [id, { title, recurrence }] of tellers) {
      if (!recurrence) continue;
      const names = series.get(id);
      const move = [...moves].find((move) => isLeftBy(move, id, title, recurrence, read));
      if (move) {
        goAlong(move, id, recurrence);
        move.isRead = true;
      } else if (!names) series.set(id, startsOf(id, title, recurrence));
      else if (isMoved(names.repeats, recurrence)) series.set(id, startsOf(`${id}~${++others}`, title, recurrence));
      else series.set(id, { ...names, title, repeats: recurrence });
    }
    for (const { isRead, brought } of moves) if (isRead) for (const item of fresh) brought.add(item);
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
      if (names && date) name(item, nameOf(names, date));
      else name(item, item.recurrenceId ? `${rootOf(item)}:${item.recurrenceId}` : item.id);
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
    move: () => {
      let move: SeriesMove | undefined;
      const brought = new WeakSet<CalendarItem>();
      return {
        brought,
        /** Before it is sent: the event of the date `from` goes to `to`, and the later ones follow it. */
        sends: (item: SpaceItem, from: string, to: string) => {
          follow();
          const repeats = repetitionOf(item);
          const names = series.get(item.id) ?? (repeats && startsOf(item.id, item.title, repeats));
          if (!names) return;
          move = { seriesId: item.id, names, from, to, cut: cutAt(item, from, to, dateConfig), brought, isRead: false };
          moves.add(move);
        },
        /** The server has taken it. `item` is the series that begins at the new place. */
        saved: (item: SpaceItem) => {
          follow();
          const repeats = repetitionOf(item);
          if (move && repeats) goAlong(move, item.id, repeats);
        },
        /** The last read that can bring it is in. */
        ends: () => {
          follow();
          if (move) moves.delete(move);
        },
      };
    },
  };
};
/** What one save of this person changed about the entries that the calendar still shows as they were. */
type Save = {
  at: number;
  /** The items that were shown when it was saved. A read brings new ones, which already hold it. */
  shown: WeakSet<CalendarItem>;
  /** What was read with it already, before its answer. */
  brought: WeakSet<CalendarItem> | undefined;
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
  const { idOf, at, changing, move } = createIds(items, dateConfig);
  const newerThan = ({ item, at }: Held) => saves.filter((save) => !save.brought?.has(item) && (save.at > at || save.shown.has(item)));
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
    /** What this person sends for a series, so that its events keep their ids. */
    move,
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
    saved: (repeats: ReadonlyMap<string, Repetition>, apply: Save["apply"] = (entry) => entry, move?: MoveOfSeries) =>
      void saves.push({
        at: ++clock,
        shown: new WeakSet(items().filter((item) => !move?.brought.has(item))),
        brought: move?.brought,
        repeats,
        apply,
      }),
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
export type MoveOfSeries = ReturnType<ReturnType<typeof createIds>["move"]>;
