import { type DateContext, dates, i18n } from "@k2b/stdlib";

// ==========================
// Placeholders of a template: their names, how they stand in the text, and what each one says. Pure and without a
// Markdown parser, so the editor draws and lists them from here. `fill-placeholders.ts` puts the values into a text.
// ==========================

export const PLACEHOLDER_NAMES = ["date", "time", "week", "month", "year", "author"] as const;
export type PlaceholderName = (typeof PLACEHOLDER_NAMES)[number];

/** A placeholder in the text. Only a date has days to add; they are 0 everywhere else. */
export type Placeholder = { name: PlaceholderName; days: number };

/** Whom and when a template is filled in for. The clock comes in as a value, so nothing here reads it. */
export type PlaceholderContext = {
  now: Date;
  /** The person's time zone: their day decides, not the server's. */
  timeZone: string;
  locale: string;
  /** Empty when nobody is known. */
  author: string;
};

/** More days than this stay as text: four digits reach 27 years. */
export const PLACEHOLDER_MAX_DAYS = 9999;
const PATTERN = String.raw`\{\{[ \t]*(?:(date)[ \t]*(?:([+-])[ \t]*(\d{1,4}))?|(time|week|month|year|author))[ \t]*\}\}`;

export const mayHavePlaceholders = (text: string): boolean => text.includes("{{");

/** Every placeholder in a text, code or not; anything else in `{{…}}` is text. */
export const placeholdersIn = (text: string): { from: number; to: number; placeholder: Placeholder }[] =>
  mayHavePlaceholders(text)
    ? Array.from(text.matchAll(new RegExp(PATTERN, "g")), (match) => ({
        from: match.index,
        to: match.index + match[0].length,
        placeholder: {
          name: (match[1] ?? match[4]) as PlaceholderName,
          days: match[3] ? Number(match[3]) * (match[2] === "-" ? -1 : 1) : 0,
        },
      }))
    : [];

/** The placeholder as it stands in the text. */
export const placeholderSource = ({ name, days }: Placeholder): string =>
  `{{${name}${name === "date" && days !== 0 ? (days > 0 ? `+${days}` : days) : ""}}}`;

const weekWords = i18n.define({
  baseLocale: "en",
  messages: { en: { week: ({ week }: { week: number }) => `Week ${week}` }, de: { week: ({ week }) => `KW ${week}` } },
});

const DAY = 86_400_000;
/** The person's calendar day as midnight UTC. Counting days there knows no change to summer time. */
const calendarDay = ({ now, timeZone }: PlaceholderContext): Date => new Date(`${dates.formatDateKey(now, { timeZone })}T00:00:00Z`);

/** ISO 8601: weeks start on Monday, and a week belongs to the year that holds its Thursday. */
const isoWeek = (day: Date): number => {
  const thursday = new Date(day.getTime() + (4 - (day.getUTCDay() || 7)) * DAY);
  return Math.ceil(((thursday.getTime() - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / DAY + 1) / 7);
};

/** The value in a place that computers read, such as a date property or a date column: `2026-12-26`. */
export const placeholderData = (placeholder: Placeholder, context: PlaceholderContext): string =>
  placeholder.name === "date"
    ? new Date(calendarDay(context).getTime() + placeholder.days * DAY).toISOString().slice(0, 10)
    : placeholderText(placeholder, context);

/** The value as a person reads it: a date is written out in their language. */
export const placeholderText = (placeholder: Placeholder, context: PlaceholderContext): string => {
  const day = calendarDay(context);
  const utc: DateContext = { locale: context.locale, timeZone: "UTC" };
  switch (placeholder.name) {
    case "date":
      return dates.formatDate(new Date(day.getTime() + placeholder.days * DAY), utc);
    case "time":
      return dates.formatTime(context.now, { timeZone: context.timeZone });
    case "week":
      return weekWords.resolve([context.locale]).t.week({ week: isoWeek(day) });
    case "month":
      return new Intl.DateTimeFormat(context.locale, { month: "long", timeZone: "UTC" }).format(day);
    case "year":
      return String(day.getUTCFullYear());
    case "author":
      return context.author.replace(/\s+/g, " ").trim();
  }
};
