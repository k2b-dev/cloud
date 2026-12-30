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
const asCurrent = (item: CalendarItem): Current => ({
  itemId: item.id,
  seriesId: seriesIdOf(item),
  recurrenceId: item.recurrenceId,
  startsAt: item.startsAt,
  endsAt: item.endsAt,
  follows: Boolean(item.isRecurringInstance),
});

/** An event of a series, or an event that was changed on its own, after its series moved from one time to another. */
export const movedWith = (entry: Current, from: string, to: Date, dateConfig?: DateContext): Current => {
  const move = (time: string | null) => time && movedAlong(time, from, to, dateConfig);
  return { ...entry, recurrenceId: move(entry.recurrenceId), startsAt: move(entry.startsAt), endsAt: move(entry.endsAt) };
};
/** A change of the clock can put an event one hour beside where it was reckoned to be. */
const NEAR = 2 * 60 * MINUTE;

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
export const createHeld = (items: () => readonly CalendarItem[]) => {
  let clock = 0;
  let last = { at: 0, items: items() };
  const saves: Save[] = [];
  /** How often this person moved a series, and the ids of the entries as they were read. */
  const moves = new Map<string, number>();
  const ids = new WeakMap<CalendarItem, string>();
  /**
   * The id of an entry in the calendar. The calendar keeps a moved event where it was dropped until its id has other times
   * or is gone. The events of a series are named by their dates, so when a daily one moves by a day, the date of the moved
   * event comes back with the times it had. What is read after such a move therefore has other ids.
   */
  const idOf = (item: CalendarItem): string => {
    const known = ids.get(item);
    if (known !== undefined) return known;
    const count = item.isRecurringInstance && moves.get(rootOf(item));
    const id = count ? `${item.id}#${count}` : item.id;
    ids.set(item, id);
    return id;
  };
  const newerThan = ({ item, at }: Held) => saves.filter((save) => save.at > at || save.shown.has(item));

  return {
    idOf,
    /** Something is pressed. What the calendar shows now is what the person sees. */
    take: () => {
      last = { at: ++clock, items: items() };
    },
    /** The entry with this id in the calendar as it was shown then, or as it is now if it came later. */
    find: (id: string): Held | undefined => {
      const before = last.items.find((item) => idOf(item) === id);
      const [item, among, at] = before ? [before, last.items, last.at] : [items().find((other) => idOf(other) === id), items(), ++clock];
      if (!item) return undefined;
      const series = seriesIdOf(item);
      const teller = item.recurrence || !series ? item : among.find((other) => seriesIdOf(other) === series && other.recurrence);
      return {
        item,
        at,
        repeats: teller && (teller.recurrence ? { rrule: teller.recurrence.rrule, dtstart: teller.recurrence.dtstart } : null),
      };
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
    /** The server has taken a change. `moved` is a series that begins at another time now. */
    saved: (repeats: ReadonlyMap<string, Repetition>, apply: Save["apply"] = (entry) => entry, moved?: string) => {
      if (moved !== undefined) {
        // What shows now keeps its id.
        for (const item of items()) idOf(item);
        moves.set(moved, (moves.get(moved) ?? 0) + 1);
      }
      saves.push({ at: ++clock, shown: new WeakSet(items()), repeats, apply });
    },
  };
};
export type HeldEntries = ReturnType<typeof createHeld>;
