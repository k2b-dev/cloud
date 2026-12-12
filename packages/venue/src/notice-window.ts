import { dates } from "@k2b/stdlib";

/** Reminders go out about this long before a shift, and gaps are reported for shifts starting within it. */
export const NOTICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export type NoticeWindow = { from: Date; to: Date };

/** The shifts a scan at `now` looks at: those that start after `now` and at most 24 hours later. */
export const noticeWindow = (now: Date): NoticeWindow => ({ from: now, to: new Date(now.getTime() + NOTICE_WINDOW_MS) });

export const isInNoticeWindow = (startsAt: string, window: NoticeWindow): boolean => {
  const time = Date.parse(startsAt);
  return time > window.from.getTime() && time <= window.to.getTime();
};

const dayNumber = (dateKey: string): number => Date.parse(`${dateKey}T00:00:00Z`) / 86_400_000;

/**
 * The local days of the venue that the window touches, for the slot computation. A window that crosses a
 * short night, when clocks move forward, can touch three days.
 */
export const noticeWindowDays = (window: NoticeWindow, timezone: string): { startDate: string; days: number } => {
  const startDate = dates.formatDateKey(window.from, { timeZone: timezone });
  const endDate = dates.formatDateKey(window.to, { timeZone: timezone });
  return { startDate, days: dayNumber(endDate) - dayNumber(startDate) + 1 };
};
