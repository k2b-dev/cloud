import { type DateContext, dates } from "@k2b/stdlib";
import type { CalendarRange } from "./range";

/** When an entry is, in milliseconds. A moment ends where it starts. */
export type EntrySpan = { start: number; end: number; allDay: boolean };

/** The days of `range` an entry stands on, from its start to the last moment it covers. */
export const spanDays = ({ start, end }: Omit<EntrySpan, "allDay">, range: CalendarRange, dateConfig?: DateContext): string[] => {
  const last = end > start ? (end === dates.startOfDay(new Date(end), dateConfig).getTime() ? end - 1 : end) : start;
  const days: string[] = [];
  for (let day = dates.startOfDay(new Date(Math.max(start, Date.parse(range.from))), dateConfig); day.getTime() <= last; ) {
    if (day.getTime() >= Date.parse(range.to)) break;
    days.push(dates.formatDateKey(day, dateConfig));
    day = dates.addDays(day, 1, dateConfig);
  }
  return days;
};

/** Entries a day of the month can show at most, in a cell of the tallest window. "+n more" counts the others. */
const MONTH_DAY_ENTRIES = 16;
const DAY_MS = 24 * 3_600_000;
const isBar = ({ start, end, allDay }: EntrySpan) => allDay || end - start >= DAY_MS;

/** The days a month draws an entry on: a bar on each of its days, and what takes less than a day only on its first. */
export const monthDaysOf = (span: EntrySpan, range: CalendarRange, dateConfig?: DateContext): string[] => {
  if (isBar(span)) return spanDays(span, range, dateConfig);
  return span.start < Date.parse(range.from) ? [] : spanDays(span, range, dateConfig).slice(0, 1);
};

/**
 * What of a month its first HTML carries (#4487, #6092): of a crowded day only the entries its cell can draw, with the
 * rest counted per day for "+n more". The `chosen` day stays whole, because the phone lists all of it below the month,
 * and so does every entry that `keep` names.
 */
export const trimMonth = <T>(params: {
  items: readonly T[];
  span: (item: T) => EntrySpan;
  range: CalendarRange;
  chosen: string;
  keep?: ReadonlySet<T>;
  dateConfig?: DateContext;
}): { items: T[]; omittedByDay?: Record<string, number> } => {
  const placed = params.items
    .map((item) => {
      const span = params.span(item);
      return { item, start: span.start, bar: isBar(span), days: monthDaysOf(span, params.range, params.dateConfig) };
    })
    // Bars stand first in a cell, then what has a time.
    .sort((a, b) => Number(b.bar) - Number(a.bar) || a.start - b.start);
  const kept = new Set<T>();
  const drawn = new Map<string, number>();
  const omittedByDay: Record<string, number> = {};
  for (const { item, days } of placed) {
    const full = days.length > 0 && days.every((day) => (drawn.get(day) ?? 0) >= MONTH_DAY_ENTRIES);
    if (full && !days.includes(params.chosen) && !params.keep?.has(item)) {
      for (const day of days) omittedByDay[day] = (omittedByDay[day] ?? 0) + 1;
      continue;
    }
    kept.add(item);
    for (const day of days) drawn.set(day, (drawn.get(day) ?? 0) + 1);
  }
  return {
    items: params.items.filter((item) => kept.has(item)),
    ...(Object.keys(omittedByDay).length > 0 ? { omittedByDay } : {}),
  };
};
