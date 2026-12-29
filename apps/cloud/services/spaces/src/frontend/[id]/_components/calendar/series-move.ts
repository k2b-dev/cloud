import { type DateContext, dates } from "@k2b/stdlib";
import type { CalendarEventTimeChange } from "@k2b/ui";
import type { CalendarItem, SpaceItem } from "@/contracts";
import { sameRecurrence } from "@/presentation/recurrence";
import { instantFromLocalDateTime } from "../shared/item-form/date";
import type { OwnSeriesChange, SeriesState } from "../workspace/workspace-events";
import { calendarEventTimes } from "./first-picture";

/**
 * What a person knows of a series when they take one of its entries: how it repeats and when it starts as the calendar
 * draws it, and the same after their own last save, which the calendar may not have read yet.
 */
export type KnownSeries = { drawn: SeriesState; saved: SeriesState };

const MINUTE = 60_000;
/** The time on the clock, as a number to count with: a day later is a day more, also across a change of the clocks. */
const onClock = (at: string | Date, dateConfig?: DateContext): number => {
  const time = new Date(at);
  return Date.parse(`${dates.formatDateKey(time, dateConfig)}T${dates.formatTime(time, dateConfig)}Z`) + (time.getTime() % MINUTE);
};
const fromClock = (time: number, dateConfig?: DateContext): string => {
  const [day, clock] = new Date(time).toISOString().split("T") as [string, string];
  return new Date(Date.parse(instantFromLocalDateTime(day, clock.slice(0, 5), dateConfig)) + (time % MINUTE)).toISOString();
};
/** A date of the series after this person's own last save, also when the calendar has not read it yet. */
const dateNow = (recurrenceId: string, { drawn, saved }: KnownSeries, dateConfig?: DateContext): string => {
  if (!drawn?.dtstart || !saved?.dtstart) return recurrenceId;
  const moved = onClock(saved.dtstart, dateConfig) - onClock(drawn.dtstart, dateConfig);
  return fromClock(onClock(recurrenceId, dateConfig) + moved, dateConfig);
};

/** Whether two states of a series are the same one. A state without a start fits every start. */
const sameSeries = (one: SeriesState, other: SeriesState, dateConfig?: DateContext) =>
  sameRecurrence(one, other, dateConfig) && (!one?.dtstart || !other?.dtstart || Date.parse(one.dtstart) === Date.parse(other.dtstart));

/** How an item repeats, with the start that counts for a series stored without one of its own. */
export const seriesOf = (item: Pick<SpaceItem, "recurrence" | "startsAt">): SeriesState =>
  item.recurrence && { ...item.recurrence, dtstart: item.recurrence.dtstart ?? item.startsAt };

/**
 * The person's own save of a series counts as seen; a save of a state they did not see changes nothing. A changed event
 * does not say how its series repeats, so the first own save says it.
 */
export const withOwnChange = (item: CalendarItem, known: KnownSeries, change: OwnSeriesChange, dateConfig?: DateContext): KnownSeries => {
  if ((item.recurringEventId ?? item.id) !== change.itemId) return known;
  const unknown = !item.recurrence && item.recurringEventId && !known.drawn;
  if (!unknown && !sameSeries(known.saved, change.was, dateConfig)) return known;
  return { drawn: known.drawn?.dtstart ? known.drawn : change.was, saved: change.now };
};

/** The entry that says how the series of `entry` repeats: a changed event does not, so another one of its series does. */
export const seriesEntry = (entry: CalendarItem, items: readonly CalendarItem[]): CalendarItem | undefined =>
  entry.recurrence || !entry.recurringEventId
    ? entry
    : items.find((item) => item.recurringEventId === entry.recurringEventId && item.recurrence);

/**
 * What a series that was read when the entry was dropped says for the calendar, which did not draw its start. Null when
 * it repeats in another way than the calendar drew, or got a start of its own since.
 */
export const seriesAtDrop = (drawn: SeriesState, read: SpaceItem, dateConfig?: DateContext): SeriesState =>
  !drawn || (!read.recurrence?.dtstart && sameRecurrence(drawn, read.recurrence, dateConfig)) ? seriesOf(read) : null;

export const seriesChanged = (known: KnownSeries, series: SpaceItem, dateConfig?: DateContext) =>
  !sameSeries(known.saved, seriesOf(series), dateConfig);

/**
 * Whether the entry that a person took is no longer what they saw, or the changed events are out of their series. Without
 * the repetition a changed event is a single one, also after the same repetition was set again, which the series does not
 * tell. The changed event of the first date is gone then, because the series took its place. `read` gives an event as it
 * is now, or null when it is gone; `repeats` says whether the series still makes the event of a date itself.
 */
export const leftSeries = async (params: {
  entry: CalendarItem;
  items: readonly CalendarItem[];
  known: KnownSeries;
  series: SpaceItem;
  read: (itemId: string) => Promise<SpaceItem | null>;
  repeats: (recurrenceId: string) => Promise<boolean>;
  dateConfig?: DateContext;
}): Promise<boolean> => {
  const { entry, items, known, series, dateConfig } = params;
  if (!entry.recurrenceId) return true;
  const date = dateNow(entry.recurrenceId, known, dateConfig);
  if (entry.recurrence && !(await params.repeats(date))) return true;
  const changed = entry.recurrence ? items.filter((item) => item.recurringEventId === entry.recurringEventId && !item.recurrence) : [entry];
  for (const event of changed) {
    const now = await params.read(event.id);
    if (!now && (event === entry || seriesChanged(known, series, dateConfig))) return true;
    // Somebody deleted this event alone, which says nothing about the others.
    if (!now) continue;
    if (now.recurringEventId !== series.id) return true;
    if (event !== entry) return false;
    // A changed event moves as far as its date does.
    const along = Date.parse(date) - Date.parse(entry.recurrenceId);
    return Date.parse(now.startsAt ?? "") !== Date.parse(event.startsAt ?? "") + along;
  }
  return false;
};

/**
 * The time of a whole series after one of its entries was dropped at `next`, or null when nobody saw how it repeats, or
 * this person ended it themselves. It counts from the start the calendar drew, and the save names the one the person knows, so the entry lands where it was
 * dropped or the server refuses. `series` was read later and gives only the length, which a move keeps. `shown` is where
 * the entry stood when the person took it, also after a change that the calendar has not read yet.
 */
export const movedSeries = (params: {
  entry: CalendarItem;
  known: KnownSeries;
  series: SpaceItem;
  shown: { start: Date; end: Date };
  next: CalendarEventTimeChange;
  change: "move" | "resize";
  dateConfig?: DateContext;
}): { startsAt: string; endsAt: string; allDay: boolean; expectedRecurrence: SeriesState } | null => {
  const { entry, known, series, shown, next, dateConfig } = params;
  const between = (start: string | Date, end: string | Date) => onClock(end, dateConfig) - onClock(start, dateConfig);
  if (!known.drawn?.dtstart || !known.saved || !series.startsAt || !series.endsAt) return null;
  const start = onClock(known.drawn.dtstart, dateConfig) + between(calendarEventTimes(entry, dateConfig).start, next.start);
  const length = between(next.start, next.end);
  const longer = length - between(shown.start, shown.end);
  // An event that was changed on its own may have another length than its series, so only the difference counts.
  const stretched = params.change === "resize" && entry.recurrence && !next.allDay;
  const end = start + (stretched ? length : between(series.startsAt, series.endsAt) + longer);
  return {
    startsAt: fromClock(start, dateConfig),
    endsAt: fromClock(end, dateConfig),
    allDay: next.allDay ?? false,
    expectedRecurrence: known.saved,
  };
};
