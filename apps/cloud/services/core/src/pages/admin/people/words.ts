import type { PeopleEntry, PeopleNeed } from "@k2b/cloud/contracts";
import { dates } from "@k2b/stdlib";
import { daysToLastDay } from "../../last-day";
import type { PeopleMessages } from "./messages";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The moment and place the words are written for; the server's on the first picture, so both renders agree. */
export type Clock = { now: string; locale: string; timeZone: string };

/** The calendar day of a moment (`YYYY-MM-DD`) in a time zone. */
export const dayIn = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
/** A calendar day as words; the day is a name already, so no time zone moves it. */
const dayText = (day: string, locale: string) => dates.formatDate(`${day}T00:00:00Z`, { locale, timeZone: "UTC", style: "numeric" });

/** The day some months after the later of today and the current last day, as the calendar of the browser counts them. */
export const extendedDay = (lastDay: string, today: string, months: number): string => {
  const date = new Date(`${[lastDay, today].sort().at(-1)}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 10);
};

/** The last day of an account, in UTC. Its end is the end of that day; an older account may end at a time during it. */
const lastDay = (iso: string) => dayIn(iso, "UTC");
/** Today for the figures about last days: in UTC too. The day of the reader may already be the next one. */
export const accountToday = (now: string) => dayIn(now, "UTC");

/** When someone was last here: today, yesterday, within a month in days, else the day. */
export const seenWords = (iso: string | null, t: PeopleMessages, clock: Clock): string => {
  if (!iso) return t.neverSeen;
  const day = dayIn(iso, clock.timeZone);
  const ago = Math.max(0, daysBetween(day, dayIn(clock.now, clock.timeZone)));
  return ago < 30 ? new Intl.RelativeTimeFormat(clock.locale, { numeric: "auto" }).format(-ago, "day") : dayText(day, clock.locale);
};

/** The last day of an account as words. */
export const lastDayText = (iso: string, clock: Clock): string => dayText(lastDay(iso), clock.locale);

/** When something was last used: as `seenWords`, today with the time. */
export const usedWords = (iso: string, t: PeopleMessages, clock: Clock): string => {
  const seen = seenWords(iso, t, clock);
  if (dayIn(iso, clock.timeZone) !== dayIn(clock.now, clock.timeZone)) return seen;
  const time = new Intl.DateTimeFormat(clock.locale, { timeZone: clock.timeZone, hour: "2-digit", minute: "2-digit" }).format(
    new Date(iso),
  );
  return `${seen}, ${time}`;
};

const endWords = (iso: string, t: PeopleMessages, clock: Clock): { text: string; tone: "warn" | "bad" } => {
  const day = lastDay(iso);
  const left = daysToLastDay(iso, clock.now);
  if (left < 0) return { text: t.ended, tone: "bad" };
  if (left === 0) return { text: t.endsToday, tone: "bad" };
  if (left === 1) return { text: t.endsTomorrow, tone: "bad" };
  const name =
    left < 7
      ? new Intl.DateTimeFormat(clock.locale, { weekday: "short", timeZone: "UTC" })
          .format(new Date(`${day}T00:00:00Z`))
          .replace(/\.?$/, clock.locale.startsWith("de") ? "." : "")
      : new Intl.DateTimeFormat(clock.locale, { day: "numeric", month: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
  return { text: t.endsOn({ day: clock.locale.startsWith("de") && left >= 7 ? `am ${name}` : name }), tone: "warn" };
};

const needWords = (need: PeopleNeed, t: PeopleMessages, clock: Clock): { text: string; tone: "warn" | "bad" } => {
  if (need.reason === "ends") return endWords(need.at, t, clock);
  const days = Math.max(0, daysBetween(dayIn(need.at, clock.timeZone), dayIn(clock.now, clock.timeZone)));
  if (need.reason === "key")
    return { text: t.keyEnds({ days: daysBetween(dayIn(clock.now, clock.timeZone), dayIn(need.at, clock.timeZone)) }), tone: "warn" };
  return { text: need.reason === "admin" ? t.adminAway({ days }) : t.invitedFor({ days }), tone: "warn" };
};

/** What the list says about an account's state: why it needs someone, that it is locked, or until when it lasts. */
export const stateWords = (entry: PeopleEntry, t: PeopleMessages, clock: Clock): { text: string; tone?: "warn" | "bad" | "dot" } | null =>
  entry.need
    ? needWords(entry.need, t, clock)
    : entry.locked
      ? { text: t.locked, tone: "dot" }
      : entry.expires
        ? { text: t.until({ day: dayText(lastDay(entry.expires), clock.locale) }) }
        : null;

/** The day the strip of ending accounts closes with, short. */
export const stripEnd = (clock: Clock, days: number): string => {
  const last = new Date(Date.parse(`${accountToday(clock.now)}T00:00:00Z`) + (days - 1) * DAY_MS);
  return new Intl.DateTimeFormat(clock.locale, { day: "2-digit", month: "2-digit", timeZone: "UTC" }).format(last);
};

/** What a record says about why it needs an administrator. */
export const needNotice = (
  entry: Pick<PeopleEntry, "need">,
  t: PeopleMessages,
  clock: Clock,
): { title: string; text: string; tone: "warn" | "bad"; icon: string } | null => {
  const { need } = entry;
  if (!need) return null;
  if (need.reason === "ends") {
    const day = lastDay(need.at);
    const left = daysToLastDay(need.at, clock.now);
    return {
      title: left < 0 ? t.deletesNow : left === 0 ? t.endsTodayTitle : left === 1 ? t.endsTomorrowTitle : t.endsInTitle({ days: left }),
      text: t.endsText({ day: dayText(day, clock.locale) }),
      tone: left <= 1 ? "bad" : "warn",
      icon: "alert-triangle",
    };
  }
  const day = dayText(dayIn(need.at, clock.timeZone), clock.locale);
  const days = Math.max(0, daysBetween(dayIn(need.at, clock.timeZone), dayIn(clock.now, clock.timeZone)));
  if (need.reason === "key") return { title: t.keyEndsTitle({ day }), text: t.keyEndsText, tone: "warn", icon: "key" };
  return need.reason === "admin"
    ? { title: t.adminAwayTitle({ days }), text: t.adminAwayText, tone: "warn", icon: "shield-exclamation" }
    : { title: t.invitedTitle({ days }), text: t.invitedText({ day }), tone: "warn", icon: "mail" };
};
