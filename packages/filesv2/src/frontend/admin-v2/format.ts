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
    date: (iso: string) => dates.formatDate(iso, clock().dateConfig),
    time: (iso: string) => dates.formatTime(iso, clock().dateConfig),
    day,
  };
};
