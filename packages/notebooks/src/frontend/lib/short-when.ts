import { type DateContext, dates } from "@k2b/stdlib";

const create = (locale: string, timeZone: string) => ({
  key: new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }),
  relative: new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" }),
  day: new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone }),
});
const CACHE_SIZE = 32;
const cache = new Map<string, ReturnType<typeof create>>();
/** A list formats many times with few formats: they are made once per locale and time zone. */
const formats = (locale: string, timeZone: string) => {
  const key = `${locale}|${timeZone}`;
  let found = cache.get(key);
  if (!found) {
    if (cache.size >= CACHE_SIZE) cache.clear();
    found = create(locale, timeZone);
    cache.set(key, found);
  }
  return found;
};

/**
 * When something happened, as short as it stands beside a row: today by its elapsed time ("vor 2 Std."), then
 * "gestern", then the day ("27. Nov."), with the year only in another one. Days follow the reader's time zone.
 */
export const shortWhen = (value: string, context: DateContext & { base?: string | Date } = {}): string => {
  const at = new Date(value);
  const base = context.base ? new Date(context.base) : new Date();
  const locale = context.locale ?? "en";
  const timeZone = context.timeZone ?? "UTC";
  const { key, relative, day: short } = formats(locale, timeZone);
  const day = key.format(at);
  const today = key.format(base);
  const days = Math.round((Date.parse(today) - Date.parse(day)) / 86_400_000);
  const minutes = Math.floor((base.getTime() - at.getTime()) / 60_000);
  if (days === 0 && minutes >= 0) {
    if (minutes < 1) return relative.format(0, "second");
    return minutes < 60 ? relative.format(-minutes, "minute") : relative.format(-Math.floor(minutes / 60), "hour");
  }
  if (days === 1) return relative.format(-1, "day");
  if (day.slice(0, 4) !== today.slice(0, 4)) return dates.formatDate(at, { locale, timeZone });
  return short.format(at);
};

/**
 * The day and the time of something that stays on the page as it was read ("20. Nov., 12:00"), with the year only in
 * another one. It does not count, so it stays true while the page is open.
 */
export const dayAndTime = (value: string, context: DateContext & { base?: string | Date } = {}): string => {
  const at = new Date(value);
  const base = context.base ? new Date(context.base) : new Date();
  const locale = context.locale ?? "en";
  const timeZone = context.timeZone ?? "UTC";
  const { key, day } = formats(locale, timeZone);
  const sameYear = key.format(at).slice(0, 4) === key.format(base).slice(0, 4);
  return `${sameYear ? day.format(at) : dates.formatDate(at, { locale, timeZone })}, ${dates.formatTime(at, { timeZone })}`;
};
