import { i18n } from "@k2b/stdlib";
import type { Placeholder, PlaceholderContext, PlaceholderName } from "../../../../lib/placeholders";

/** The placeholders of a template in a person's language. The text holds their English names, whoever writes it. */
export const placeholderMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      name: ({ name }: { name: PlaceholderName }) =>
        ({ date: "Date", time: "Time", week: "Week", month: "Month", year: "Year", author: "Author" })[name],
      dateAndDays: ({ sign, days }: { sign: string; days: number }) => `Date ${sign} ${days} ${days === 1 ? "day" : "days"}`,
      placeholders: "Placeholders",
      typingHint: "You can also type {{ in the text.",
      filledIn: "Filled in when a note is made",
      changePlaceholder: "Change placeholder",
      changeNamed: ({ name }: { name: string }) => `${name}: change placeholder`,
      days: "Days",
      dateAnd: "Date +",
      daysHint: "A number with a minus counts back.",
      daysInvalid: ({ max }: { max: number }) => `Enter a whole number from −${max} to ${max}.`,
      insert: "Insert",
      change: "Change",
      remove: "Remove placeholder",
      gone: "The placeholder could not be changed because the text has changed; open it again.",
      notInserted: "The placeholder could not be inserted because the template is not connected; try again in a moment.",
    },
    de: {
      name: ({ name }) => ({ date: "Datum", time: "Uhrzeit", week: "Kalenderwoche", month: "Monat", year: "Jahr", author: "Autor" })[name],
      dateAndDays: ({ sign, days }) => `Datum ${sign} ${days} ${days === 1 ? "Tag" : "Tage"}`,
      placeholders: "Platzhalter",
      typingHint: "Beim Schreiben geht auch {{.",
      filledIn: "Wird beim Anlegen ausgefüllt",
      changePlaceholder: "Platzhalter ändern",
      changeNamed: ({ name }) => `${name}: Platzhalter ändern`,
      days: "Tage",
      dateAnd: "Datum +",
      daysHint: "Eine Zahl mit Minus zählt zurück.",
      daysInvalid: ({ max }) => `Gib eine ganze Zahl von −${max} bis ${max} ein.`,
      insert: "Einfügen",
      change: "Ändern",
      remove: "Platzhalter entfernen",
      gone: "Der Platzhalter konnte nicht geändert werden, weil sich der Text geändert hat; öffne ihn noch einmal.",
      notInserted: "Der Platzhalter konnte nicht eingefügt werden, weil die Vorlage nicht verbunden ist; versuche es gleich noch einmal.",
    },
  },
});

/** The clock, zone and language of this browser, as the server has them for the same person. */
export const browserContext = (locale: string, author: string): PlaceholderContext => ({
  now: new Date(),
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  locale,
  author,
});

export const placeholderLabel = ({ name, days }: Placeholder, locale: string): string => {
  const { t } = placeholderMessages.resolve([locale]);
  return days === 0 ? t.name({ name }) : t.dateAndDays({ sign: days < 0 ? "−" : "+", days: Math.abs(days) });
};

const ICONS: Record<PlaceholderName, string> = {
  date: "calendar",
  time: "clock",
  week: "calendar-week",
  month: "calendar-month",
  year: "calendar-stats",
  author: "user",
};
export const placeholderIcon = ({ name, days }: Placeholder): string => (days === 0 ? ICONS[name] : "calendar-plus");

/** The days a list proposes first: two weeks, as in a deadline. */
export const PROPOSED_DAYS = 14;
