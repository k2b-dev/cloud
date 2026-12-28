import { type DateContext, dates } from "@k2b/stdlib";

const nextDay = (key: string) => new Date(Date.parse(`${key}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * The days of an all-day event; `end` is the day after the last one. The old calendar stores all-day ends at
 * 23:59:59.999; imported events may use exclusive midnight.
 */
export const allDayRange = (startsAt: string | Date, endsAt: string | Date, dateConfig: DateContext): { start: string; end: string } => {
  const start = dates.formatDateKey(startsAt, dateConfig);
  const endKey = dates.formatDateKey(endsAt, dateConfig);
  const atMidnight = dates.startOfDay(endsAt, dateConfig).getTime() === new Date(endsAt).getTime();
  return { start, end: atMidnight && endKey > start ? endKey : nextDay(endKey) };
};
