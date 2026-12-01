import { calendarKey, itemKey, type SourcedCalendarItem } from "./calendar-model";
import { snapshotItem } from "./calendar-snapshot";

/**
 * The layout-owned selection Spaces needs from @k2b/ui: identities are CalendarEvent.id (itemKey), days are the
 * YYYY-MM-DD cells the library draws. The library must select against its real month lane budget and bar layout.
 */
export type MonthSnapshotPlan = {
  shownIds: readonly string[];
  omitted: readonly { id: string; days: readonly string[] }[];
};

/**
 * Spaces' projection of a month layout plan. Not wired to the page until Calendar has both a public snapshot planner
 * and a full-day load hook for its +N popover. Enabling only the cut would make that list incomplete (#4996).
 */
export const projectMonthSnapshot = (items: readonly SourcedCalendarItem[], plan: MonthSnapshotPlan) => {
  const shown = new Set(plan.shownIds);
  const byId = new Map(items.map((item) => [itemKey(item), item]));
  const omittedByDay: Record<string, number> = {};
  // Keep the owner of the counts so unticking a calendar cannot leave its omitted entries in +N.
  const omittedByCalendar: Record<string, Record<string, number>> = {};
  const counted = new Set<string>();
  for (const entry of plan.omitted) {
    const item = byId.get(entry.id);
    // A bar sent because it fits on one day is present on every day it covers; never also count it as omitted.
    if (!item || shown.has(entry.id)) continue;
    const key = calendarKey(item.appId, item.calendarId);
    omittedByCalendar[key] ??= {};
    const counts = omittedByCalendar[key];
    for (const day of entry.days) {
      const identity = JSON.stringify([entry.id, day]);
      if (counted.has(identity)) continue;
      counted.add(identity);
      omittedByDay[day] = (omittedByDay[day] ?? 0) + 1;
      counts[day] = (counts[day] ?? 0) + 1;
    }
  }
  return {
    snapshot: [...byId].filter(([id]) => shown.has(id)).map(([, item]) => snapshotItem(item)),
    omittedByDay,
    omittedByCalendar,
  };
};
