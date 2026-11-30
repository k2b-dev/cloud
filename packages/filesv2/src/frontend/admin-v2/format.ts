import { formatBytes } from "@k2b/cloud/shared";
import { type DateContext, dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui/v2";

/** The page's moment and time zone, the same on the server and in the browser. */
export type AdminClock = { now: string; dateConfig: DateContext };

const WORDS = {
  de: { today: "heute", yesterday: "gestern" },
  en: { today: "today", yesterday: "yesterday" },
} as const;

/** Counts, sizes and moments in the words of the page: "1.284.330", "412 GB", "heute, 04:10", "27.11.2026, 03:00". */
export const useAdminFormat = (clock: () => AdminClock) => {
  const locale = useLocale();
  const words = () => (locale().startsWith("de") ? WORDS.de : WORDS.en);
  const day = (iso: string | Date) => dates.formatDateKey(iso, clock().dateConfig);
  return {
    count: (value: number) => new Intl.NumberFormat(locale()).format(value),
    bytes: (value: number | null | undefined) => formatBytes(value, { locale: locale() }),
    when: (iso: string) => {
      const today = day(clock().now);
      const yesterday = day(new Date(Date.parse(clock().now) - 86_400_000));
      const time = dates.formatTime(iso, clock().dateConfig);
      if (day(iso) === today) return `${words().today}, ${time}`;
      if (day(iso) === yesterday) return `${words().yesterday}, ${time}`;
      return dates.formatDateTime(iso, clock().dateConfig);
    },
    /** A moment in a list column: today and yesterday by their words, else the day alone ("28.11."; with the year when not this one). */
    short: (iso: string) => {
      const today = day(clock().now);
      const yesterday = day(new Date(Date.parse(clock().now) - 86_400_000));
      if (day(iso) === today) return `${words().today}, ${dates.formatTime(iso, clock().dateConfig)}`;
      if (day(iso) === yesterday) return words().yesterday;
      const sameYear = day(iso).slice(0, 4) === today.slice(0, 4);
      return new Intl.DateTimeFormat(locale(), {
        day: "numeric",
        month: "numeric",
        ...(sameYear ? {} : { year: "numeric" }),
        timeZone: clock().dateConfig.timeZone,
      }).format(new Date(iso));
    },
    /** A moment ahead in whole days, such as "in 6 Tagen" or "morgen"; today by its time. */
    until: (iso: string) => {
      const days = Math.round((Date.parse(day(iso)) - Date.parse(day(clock().now))) / 86_400_000);
      if (days <= 0) return `${words().today}, ${dates.formatTime(iso, clock().dateConfig)}`;
      return new Intl.RelativeTimeFormat(locale(), { numeric: "auto" }).format(days, "day");
    },
    date: (iso: string) => dates.formatDate(iso, clock().dateConfig),
    time: (iso: string) => dates.formatTime(iso, clock().dateConfig),
    day,
  };
};

/** The initials of a name as a face shows them: the first letters of its first and last word. */
export const initials = (name: string) => {
  const words = name.split(/\s+/).filter(Boolean);
  const lead = (word: string | undefined) => Array.from(word ?? "")[0] ?? "";
  return (lead(words[0]) + (words.length > 1 ? lead(words.at(-1)) : "")).toUpperCase();
};
