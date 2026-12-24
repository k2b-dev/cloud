import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** The words of Calendar, DatePicker, DateInput and Heat; month and weekday names come from the locale itself. */
const dateMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      calendar: "Calendar",
      moreEvents: ({ count }: { count: number }) => `+${count} more`,
      noEvents: "No events",
      previousMonth: "Previous month",
      nextMonth: "Next month",
      previousWeeks: "Six weeks back",
      nextWeeks: "Six weeks ahead",
      time: "Time",
      day: "Day",
      apply: "Apply",
      clear: "Clear",
      openCalendar: "Open calendar",
      unreadable: ({ example }: { example: string }) => `Not a date. Type it as on the calendar, such as ${example}.`,
      empty: "Empty",
      timeUnreadable: ({ example }: { example: string }) => `Not a time. Write it like ${example}.`,
      dayMissing: "Enter a day too.",
      timeMissing: "Enter a time too.",
      heatDay: ({ what, day }: { what: string; day: string }) => `${day} · ${what}`,
      heatLess: "Less",
      heatMore: "More",
    },
    de: {
      calendar: "Kalender",
      moreEvents: ({ count }) => `+${count} weitere`,
      noEvents: "Keine Termine",
      previousMonth: "Vorheriger Monat",
      nextMonth: "Nächster Monat",
      previousWeeks: "Sechs Wochen zurück",
      nextWeeks: "Sechs Wochen weiter",
      time: "Uhrzeit",
      day: "Tag",
      apply: "Übernehmen",
      clear: "Leeren",
      openCalendar: "Kalender öffnen",
      unreadable: ({ example }) => `Kein gültiges Datum. Bitte im Kalenderformat eingeben, etwa ${example}.`,
      empty: "leer",
      timeUnreadable: ({ example }: { example: string }) => `Keine gültige Uhrzeit. Beispiel: ${example}.`,
      dayMissing: "Bitte auch einen Tag eingeben.",
      timeMissing: "Bitte auch eine Uhrzeit eingeben.",
      heatDay: ({ what, day }: { what: string; day: string }) => `${day} · ${what}`,
      heatLess: "weniger",
      heatMore: "mehr",
    },
  },
});

export type DateMessages = ReturnType<(typeof dateMessages)["resolve"]>["t"];

export const useDateMessages = (): (() => DateMessages) => {
  const locale = useLocale();
  return () => dateMessages.resolve([locale()]).t;
};

export const checkDateMessages = () => dateMessages.check();
