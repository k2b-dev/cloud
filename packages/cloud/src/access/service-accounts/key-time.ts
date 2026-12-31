import { dates } from "@k2b/stdlib";
import type { ApiKeyState } from "../../contracts/shared";
import type { ServiceAccountWords } from "./messages";

// When a key ends and when it was last used, in the words, the format and the time zone of the person. Knows a key and
// nothing of the account's owner.

const DAY_MS = 24 * 60 * 60 * 1000;
/** A key that ends within this time is marked. */
const SOON_DAYS = 30;

/** The server says with `state` whether a key works. The clock of the person's device can be wrong, so nothing here decides it. */
export type KeyTime = { state: ApiKeyState; expiresAt: string | null; lastUsedAt: string | null };
export type TimeContext = {
  t: ServiceAccountWords;
  locale: string;
  now?: Date;
  /** The person's time zone, for a page that the server renders first. */
  timeZone?: string;
};

/** Without the zone of the page: the browser runs in the time zone of the person. */
const zoneOf = ({ timeZone }: Pick<TimeContext, "timeZone">) => timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
export const personDay = (value: string, context: Pick<TimeContext, "locale" | "timeZone">) =>
  dates.formatDate(value, { locale: context.locale, timeZone: zoneOf(context) });

export const keyEndLine = (key: KeyTime, context: TimeContext): string => {
  if (!key.expiresAt) return context.t.keyForever;
  const date = personDay(key.expiresAt, context);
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
  return { label: days === 0 ? t.endsToday : t.endsIn({ days }), status: "warn" };
};

export const KEY_VALIDITIES = ["30", "90", "365", "never"] as const;
export type KeyValidity = (typeof KEY_VALIDITIES)[number];
export const validUntil = (validity: KeyValidity, now: Date): string | null =>
  validity === "never" ? null : new Date(now.getTime() + Number(validity) * DAY_MS).toISOString();
