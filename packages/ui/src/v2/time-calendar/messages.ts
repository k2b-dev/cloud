import { i18n } from "@k2b/stdlib";
import { useLocale } from "../../intl/locale";

/**
 * The words that more than one part of the calendar uses. A view with words of its own defines them in a file beside it,
 * so that several people can work on the views at once. Names of months and days come from the language (`words.ts`).
 */
const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      calendar: "Calendar",
      untitled: "Untitled",
      day: "Day",
      week: "Week",
      weeks: ({ count }: { count: number }) => `${count} weeks`,
      month: "Month",
      year: "Year",
      steps: "Time in view",
      today: "Today",
      list: "List of upcoming events",
      previousDay: "Previous day",
      nextDay: "Next day",
      previousWeek: "Previous week",
      nextWeek: "Next week",
      previousWeeks: ({ count }: { count: number }) => `Previous ${count} weeks`,
      nextWeeks: ({ count }: { count: number }) => `Next ${count} weeks`,
      previousMonth: "Previous month",
      nextMonth: "Next month",
      previousYear: "Previous year",
      nextYear: "Next year",
      back: "Back",
      forward: "Forward",
      upcoming: "Upcoming",
      fromToday: "from today",
      weekNumber: ({ week }: { week: number }) => `Week ${week}`,
      weekNumbers: ({ from, to }: { from: number; to: number }) => `Weeks ${from}–${to}`,
      days: ({ count }: { count: number }) => (count === 1 ? "1 day" : `${count} days`),
      more: ({ count }: { count: number }) => `+${count} more`,
      moreOn: ({ count, day }: { count: number; day: string }) =>
        count === 1 ? `1 more event on ${day}` : `${count} more events on ${day}`,
      events: ({ count }: { count: number }) => (count === 1 ? "1 event" : `${count} events`),
      due: ({ when }: { when: string }) => `due ${when}`,
      until: ({ day }: { day: string }) => `until ${day}`,
      newEvent: "New event",
      newTask: "New task",
      loading: "loading …",
      notLoaded: "Not loaded",
      retry: "Retry",
      open: "Open",
    },
    de: {
      calendar: "Kalender",
      untitled: "Ohne Titel",
      day: "Tag",
      week: "Woche",
      weeks: ({ count }) => `${count} Wochen`,
      month: "Monat",
      year: "Jahr",
      steps: "Wie viel Zeit zu sehen ist",
      today: "Heute",
      list: "Liste der nächsten Termine",
      previousDay: "Voriger Tag",
      nextDay: "Nächster Tag",
      previousWeek: "Vorige Woche",
      nextWeek: "Nächste Woche",
      previousWeeks: ({ count }) => `Vorige ${count} Wochen`,
      nextWeeks: ({ count }) => `Nächste ${count} Wochen`,
      previousMonth: "Voriger Monat",
      nextMonth: "Nächster Monat",
      previousYear: "Voriges Jahr",
      nextYear: "Nächstes Jahr",
      back: "Zurück",
      forward: "Weiter",
      upcoming: "Nächste Termine",
      fromToday: "ab heute",
      weekNumber: ({ week }) => `KW ${week}`,
      weekNumbers: ({ from, to }) => `KW ${from}–${to}`,
      days: ({ count }) => (count === 1 ? "1 Tag" : `${count} Tage`),
      more: ({ count }) => (count === 1 ? "+1 weiterer" : `+${count} weitere`),
      moreOn: ({ count, day }) => (count === 1 ? `1 weiterer Termin am ${day}` : `${count} weitere Termine am ${day}`),
      events: ({ count }) => (count === 1 ? "1 Termin" : `${count} Termine`),
      due: ({ when }) => `fällig ${when}`,
      until: ({ day }) => `bis ${day}`,
      newEvent: "Neuer Termin",
      newTask: "Neue Aufgabe",
      loading: "lädt …",
      notLoaded: "Nicht geladen",
      retry: "Erneut",
      open: "Öffnen",
    },
  },
});

export type TimeCalendarMessages = ReturnType<(typeof messages)["resolve"]>["t"];

export const timeCalendarMessages = (locale: string): TimeCalendarMessages => messages.resolve([locale]).t;

export const useTimeCalendarMessages = (): (() => TimeCalendarMessages) => {
  const locale = useLocale();
  return () => timeCalendarMessages(locale());
};

export const checkTimeCalendarMessages = () => messages.check();
