import { dates } from "@k2b/stdlib";
import type { ApiKeyState } from "../../contracts/shared";
import type { ServiceAccountWords } from "./messages";

// When a key ends and when it was last used, in the words, the format and the time zone of the person. Knows a key and
// nothing of the account's owner.

const DAY_MS = 24 * 60 * 60 * 1000;
/** A key that ends within this time is marked. */
const SOON_DAYS = 30;

/** The server says with `state` whether a key works. The clock of the person's device can be wrong, so nothing here decides it. */
export type KeyTime = { state: ApiKeyState; createdAt: string; expiresAt: string | null; lastUsedAt: string | null };
export type TimeContext = {
  t: ServiceAccountWords;
  locale: string;
  now?: Date;
  /** The person's time zone, for a page that the server renders first. */
  timeZone?: string;
};

/** Without the zone of the page: the browser runs in the time zone of the person. */
export const zoneOf = ({ timeZone }: Pick<TimeContext, "timeZone">) => timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
export const personDay = (value: string, context: Pick<TimeContext, "locale" | "timeZone">) =>
  dates.formatDate(value, { locale: context.locale, timeZone: zoneOf(context) });

/** Whether a key ends so soon after it was made that the day of its end does not say enough. */
export const endsWithinADay = (createdAt: string | Date, expiresAt: string) =>
  Date.parse(expiresAt) - new Date(createdAt).getTime() < DAY_MS;
/** The end of a key that was made at `createdAt`, everywhere one is named: its day, and for a short key also its time of day. */
export const endWhen = (createdAt: string | Date, expiresAt: string, context: Pick<TimeContext, "locale" | "timeZone">) =>
  endsWithinADay(createdAt, expiresAt)
    ? dates.formatDateTime(expiresAt, { locale: context.locale, timeZone: zoneOf(context) })
    : personDay(expiresAt, context);

export const keyEndLine = (key: KeyTime, context: TimeContext): string => {
  if (!key.expiresAt) return context.t.keyForever;
  const date = endWhen(key.createdAt, key.expiresAt, context);
  return key.state === "expired" ? context.t.keyEnded({ date }) : context.t.keyUntil({ date });
};

/** The calendar day of the person as a number, so two of them say how many days lie between. */
const dayNumber = (value: string | Date, context: Pick<TimeContext, "timeZone">) =>
  Date.parse(dates.formatDateKey(value, { timeZone: zoneOf(context) })) / DAY_MS;

/** "today at 09:40", "yesterday at 16:02", "on 22 Dec 2026", by the calendar days of the person. */
export const usedWhen = (lastUsedAt: string, context: TimeContext): string => {
  const { t, locale, now = new Date() } = context;
  const time = dates.formatTime(new Date(lastUsedAt), { locale, timeZone: zoneOf(context) });
  const days = dayNumber(now, context) - dayNumber(lastUsedAt, context);
  if (days === 0) return t.today({ time });
  return days === 1 ? t.yesterday({ time }) : t.onDay({ date: personDay(lastUsedAt, context) });
};

/** What a mark at the account says about the end of its key, in calendar days like its date, or null while there is nothing to do. */
export const keyEndMark = (key: KeyTime, context: TimeContext): { label: string; status: "warn" | "bad" } | null => {
  const { t, now = new Date() } = context;
  if (!key.expiresAt) return null;
  if (key.state === "expired") return { label: t.ended, status: "bad" };
  const left = Date.parse(key.expiresAt) - now.getTime();
  // An end before now although the key works: the device has the wrong time, so it cannot count the days.
  if (left >= SOON_DAYS * DAY_MS || left < 0) return null;
  const days = dayNumber(key.expiresAt, context) - dayNumber(now, context);
  // "In 1 day" would be wrong for a key that ends a few minutes after midnight.
  return { label: days === 0 ? t.endsToday : days === 1 ? t.endsTomorrow : t.endsIn({ days }), status: "warn" };
};

/** How long a new key works, in the order of the field. `date` means through a day that the person chooses. */
export const KEY_VALIDITIES = ["15m", "1h", "30", "90", "365", "date", "never"] as const;
export type KeyValidity = (typeof KEY_VALIDITIES)[number];

/**
 * The last moment of a day (a date key) in a zone: the one before the next day starts. A clock change can skip 23:59 or
 * midnight, and the end is never on the next day.
 */
const endOfDay = (day: string, timeZone: string) => {
  const next = new Date(Date.parse(day) + DAY_MS).toISOString().slice(0, 10);
  return new Date(Date.parse(dates.zonedDateTimeToInstant(`${next}T00:00`, timeZone, { disambiguation: "compatible" })) - 1);
};

/** A complete date key (`YYYY-MM-DD`) of a day that the calendar has. */
export const isDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(Date.parse(day) || 0).toISOString().startsWith(day);

/** The end of 31 December 9999 can lie in a year that no request can carry, and a typed offset can pass that year. */
export const dayTooLate = (day: string) => day.length > 10 || day >= "9999-12-31";

/**
 * The end of a key that is made `now`, or null for none. Call it when the request goes out. Undefined for a chosen day
 * that is missing, no day of the calendar,
 * over in the zone of the person or too late.
 */
export const validUntil = (
  validity: KeyValidity,
  { now, day, timeZone }: { now: Date; day?: string; timeZone?: string },
): string | null | undefined => {
  if (validity === "never") return null;
  if (validity === "date") {
    const end = day && isDay(day) && !dayTooLate(day) ? endOfDay(day, zoneOf({ timeZone })) : undefined;
    return end && end.getTime() > now.getTime() ? end.toISOString() : undefined;
  }
  const length = validity === "15m" ? DAY_MS / 96 : validity === "1h" ? DAY_MS / 24 : Number(validity) * DAY_MS;
  return new Date(now.getTime() + length).toISOString();
};
