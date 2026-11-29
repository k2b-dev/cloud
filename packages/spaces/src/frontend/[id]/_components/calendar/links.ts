import type { DateContext } from "@k2b/stdlib";
import { dates as calendar } from "@k2b/stdlib";
import type { CalendarItem } from "@/contracts";
import { type CalendarFilter, writeCalendarFilter } from "./filter";
import type { CalendarView } from "./types";

/** The calendar's address for a view, a day and its filter, and an open item (and occurrence) if any. */
export const buildCalendarHref = (
  baseUrl: string,
  view: CalendarView,
  date: Date,
  filter: CalendarFilter,
  item?: string,
  occurrence?: string,
  dateConfig?: DateContext,
) => {
  const url = new URL(baseUrl, "http://spaces.local");
  url.searchParams.set("view", "calendar");
  url.searchParams.set("cv", view);
  url.searchParams.set("cd", calendar.formatDateKey(date, dateConfig));
  writeCalendarFilter(url, filter);
  if (item) {
    url.searchParams.set("item", item);
    if (occurrence) url.searchParams.set("occurrence", occurrence);
    else url.searchParams.delete("occurrence");
  } else {
    url.searchParams.delete("item");
    url.searchParams.delete("occurrence");
  }
  return `${url.pathname}?${url.searchParams.toString()}`;
};

/**
 * The calendar lists open items only, so a box is always unchecked: a task with a deadline, or one planned into a time
 * slot that keeps its deadline. A recurring or blocked task has none; it completes in its detail.
 */
export const calendarCheckable = (item: CalendarItem) =>
  Boolean(item.deadline) && !item.recurrence && !item.recurringEventId && !item.isRecurringInstance && item.activeBlockerCount === 0;
