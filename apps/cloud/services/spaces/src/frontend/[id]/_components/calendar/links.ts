import type { CalendarItem } from "@/contracts";

/**
 * The calendar lists open items only, so a box is always unchecked: a task with a deadline, or one planned into a time
 * slot that keeps its deadline. A recurring or blocked task has none; it completes in its detail.
 */
export const calendarCheckable = (item: CalendarItem) =>
  Boolean(item.deadline) && !item.recurrence && !item.recurringEventId && !item.isRecurringInstance && item.activeBlockerCount === 0;
