import { type DateContext, dates } from "@k2b/stdlib";

export const isDateOnlyDeadline = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value);

export const deadlineDayKey = (deadline: string, dateConfig?: DateContext): string =>
  isDateOnlyDeadline(deadline) ? deadline : dates.formatDateKey(deadline, { weekStartsOn: 1, ...dateConfig });

/**
 * Calendar days from `now` to the deadline's day in the viewer's time zone; 0 is today. It changes at midnight, never at
 * the minute the deadline names.
 */
export const daysUntilDeadline = (deadline: string, now: Date, dateConfig?: DateContext): number => {
  const day = (key: string) => Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));
  return Math.round((day(deadlineDayKey(deadline, dateConfig)) - day(deadlineDayKey(now.toISOString(), dateConfig))) / 86_400_000);
};

/** Calendar dates are formatted on a neutral clock built from their parts, never interpreted as instants. */
export const formatDeadline = (
  deadline: string,
  dateConfig?: DateContext,
  /** `now`: the moment the year is judged by, when an answer is given for one; otherwise the clock. */
  options: { weekday?: boolean; now?: Date } = {},
): string => {
  const context: DateContext = { weekStartsOn: 1, ...dateConfig };
  const allDay = isDateOnlyDeadline(deadline);
  const key = deadlineDayKey(deadline, context);
  const [year = 1970, month = 1, day = 1] = key.split("-").map(Number);
  const currentYear = dates.formatDateKey(options.now ?? dates.today(context), context).slice(0, 4);
  const date = allDay ? new Date(Date.UTC(year, month - 1, day, 12)) : new Date(deadline);
  const label = new Intl.DateTimeFormat(context.locale ?? "en", {
    ...(options.weekday === false ? {} : { weekday: "short" as const }),
    day: "numeric",
    month: "short",
    ...(key.slice(0, 4) !== currentYear ? { year: "numeric" as const } : {}),
    timeZone: allDay ? "UTC" : context.timeZone,
  }).format(date);
  return allDay ? label : `${label}, ${dates.formatTime(date, context)}`;
};

/** The day a task is due, without its time (a board card: "Mon, Nov 30"), in the viewer's time zone. */
export const formatDueDay = (deadline: string, dateConfig?: DateContext): string =>
  formatDeadline(deadlineDayKey(deadline, dateConfig), dateConfig);

/**
 * When an entry runs, for a row: an entry that starts today shows its time span ("08:00–09:30"), one on another day
 * its day and start ("Tue, Oct 21, 08:00"), whose end the item itself shows; a task without a start shows its deadline.
 */
export const formatEntryTime = (
  entry: { startsAt: string | null; endsAt: string | null; deadline: string | null },
  dateConfig?: DateContext,
): string | undefined => {
  if (!entry.startsAt) return entry.deadline ? formatDeadline(entry.deadline, dateConfig) : undefined;
  const context: DateContext = { weekStartsOn: 1, ...dateConfig };
  const today = dates.formatDateKey(dates.today(context), context);
  if (dates.formatDateKey(entry.startsAt, context) !== today) return formatDeadline(entry.startsAt, context);
  const start = dates.formatTime(entry.startsAt, context);
  return entry.endsAt && dates.formatDateKey(entry.endsAt, context) === today
    ? `${start}–${dates.formatTime(entry.endsAt, context)}`
    : start;
};
