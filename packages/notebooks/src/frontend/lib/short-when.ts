import { type DateContext, dates } from "@k2b/stdlib";

const dayOf = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

/**
 * When something happened, as short as it stands beside a row: today by its elapsed time ("vor 2 Std."), then
 * "gestern", then the day ("27. Nov."), with the year only in another one. Days follow the reader's time zone.
 */
export const shortWhen = (value: string, context: DateContext & { base?: string | Date } = {}): string => {
  const at = new Date(value);
  const base = context.base ? new Date(context.base) : new Date();
  const locale = context.locale ?? "en";
  const timeZone = context.timeZone ?? "UTC";
  const day = dayOf(at, timeZone);
  const today = dayOf(base, timeZone);
  const days = Math.round((Date.parse(today) - Date.parse(day)) / 86_400_000);
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  const minutes = Math.floor((base.getTime() - at.getTime()) / 60_000);
  if (days === 0 && minutes >= 0) {
    if (minutes < 1) return relative.format(0, "second");
    return minutes < 60 ? relative.format(-minutes, "minute") : relative.format(-Math.floor(minutes / 60), "hour");
  }
  if (days === 1) return relative.format(-1, "day");
  if (day.slice(0, 4) !== today.slice(0, 4)) return dates.formatDate(at, { locale, timeZone });
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone }).format(at);
};
