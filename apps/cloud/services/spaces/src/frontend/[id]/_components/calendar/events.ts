import type { DateContext } from "@k2b/stdlib";
import type { TimeCalendarEvent } from "@k2b/ui/v2";
import type { CalendarItem, SpaceColumn } from "@/contracts";
import { deadlineDayKey } from "@/presentation/deadline";
import { calendarItemColors, isCalendarFlagged, isCalendarTask } from "./colors";
import { type CalendarFilter, writeCalendarFilter } from "./filter";
import { calendarEventTimes } from "./first-picture";
import { calendarCheckable } from "./links";

/** The item an entry opens: a generated occurrence opens its series, at its own time. */
export const openedItem = (item: CalendarItem) => ({
  itemId: item.isRecurringInstance ? (item.recurringEventId ?? item.id) : item.id,
  occurrenceId: item.recurrenceId ?? undefined,
});

/** One occurrence of a series, whether it still follows the series or was changed on its own. */
export const isOccurrence = (item: CalendarItem) => Boolean(item.recurrenceId);

type Look = {
  /** The id an entry has in the calendar (`held.ts`). */
  idOf: (item: CalendarItem) => string;
  /** The Space's own address, without a query. */
  spaceHref: string;
  filter: CalendarFilter;
  columns: readonly SpaceColumn[];
  canWrite: boolean;
  dateConfig?: DateContext;
  words: { urgent: string; high: string };
};

/**
 * An entry's page: the calendar at the entry's own day with the entry open beside it. It names no step, so the calendar
 * opens as the person left it, and it does not change while the calendar rolls.
 */
const entryHref = (item: CalendarItem, look: Look) => {
  const url = new URL(look.spaceHref, "http://spaces.local");
  url.searchParams.set("view", "calendar");
  const start = item.startsAt ?? item.deadline;
  if (start) url.searchParams.set("cd", deadlineDayKey(start, look.dateConfig));
  writeCalendarFilter(url, look.filter);
  const { itemId, occurrenceId } = openedItem(item);
  url.searchParams.set("item", itemId);
  if (occurrenceId) url.searchParams.set("occurrence", occurrenceId);
  return `${url.pathname}${url.search}`;
};

const eventOf = (item: CalendarItem, look: Look): TimeCalendarEvent => {
  const task = isCalendarTask(item);
  const checkable = calendarCheckable(item);
  const { color, extra } = calendarItemColors(item, look.filter.colorBy, look.columns);
  const times = calendarEventTimes(item, look.dateConfig);
  const flagged = isCalendarFlagged(item);
  return {
    id: look.idOf(item),
    title: item.title,
    start: times.start,
    ...(task ? {} : { end: times.end }),
    allDay: times.allDay,
    kind: task ? "task" : "event",
    ...(task || checkable ? { done: Boolean(item.completedAt) } : {}),
    ...(item.location ? { lines: [item.location] } : {}),
    color,
    ...(extra.length > 0 ? { dots: extra } : {}),
    ...(flagged
      ? { flag: { label: item.priority === "urgent" ? look.words.urgent : look.words.high, high: item.priority === "high" } }
      : {}),
    href: entryHref(item, look),
    repeats: Boolean(item.recurrence || item.recurrenceId),
    can: { move: look.canWrite, resize: look.canWrite && !task, check: look.canWrite && checkable },
  };
};

/**
 * The calendar's events of a Space's items. An item that did not change keeps its event, so a refresh of three thousand
 * entries draws only what is new. Make a new one when the filter, the columns or the language change.
 */
export const eventsOf = (look: Look) => {
  const known = new WeakMap<CalendarItem, TimeCalendarEvent>();
  return (item: CalendarItem): TimeCalendarEvent => {
    const found = known.get(item);
    if (found) return found;
    const event = eventOf(item, look);
    known.set(item, event);
    return event;
  };
};
