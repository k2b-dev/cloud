import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

const periodMessages = /* @__PURE__ */ i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      choose: ({ label }: { label: string }) => `Choose ${label}`,
      filter: ({ label, value }: { label: string; value: string }) => (value ? `Edit ${label} filter: ${value}` : `Filter by ${label}`),
      presets: "Presets",
      select: "Choose a preset or the first day on the calendar",
      selectDay: "Choose the first day on the calendar",
      pickFrom: "Choose a start date",
      pickTo: "Choose an end date",
      week: "Week",
      quarter: ({ number, year }: { number: number; year: string }) => `Q${number} ${year}`,
      days: ({ count }: { count: number }) => (count === 1 ? "1 day" : `${count} days`),
      limit: ({ count }: { count: number }) => (count === 1 ? "at most 1 day" : `at most ${count} days`),
      tooLong: ({ count, max }: { count: number; max: number }) => `At most ${max === 1 ? "1 day" : `${max} days`}. You selected ${count}.`,
      latest: ({ date }: { date: string }) => `Choose a date on or before ${date}.`,
      invalid: ({ example }: { example: string }) => `Invalid date. Try ${example}.`,
      invalidRange: "This period is unavailable. Choose a different period.",
      swapped: "Start and end dates swapped",
      open: "open",
      noStart: "Open, no start",
      noEnd: "Open, no end",
      clearFrom: "Clear From, leave the start open",
      clearTo: "Clear To, leave the end open",
      startOpen: "start open",
      endOpen: "end open",
      month: "Choose a month",
      calendar: "Back to the calendar",
      previousYear: "Previous year",
      nextYear: "Next year",
      dayPattern: "DD",
      monthPattern: "MM",
      yearPattern: "YYYY",
    },
    de: {
      choose: ({ label }) => `${label} wählen`,
      filter: ({ label, value }) => (value ? `Filter ${label} ändern: ${value}` : `Nach ${label} filtern`),
      presets: "Vorgaben",
      select: "Vorgabe wählen oder im Kalender den ersten Tag",
      selectDay: "Im Kalender den ersten Tag wählen",
      pickFrom: "Von wählen",
      pickTo: "Bis wählen",
      week: "Woche",
      quarter: ({ number, year }) => `${number}. Quartal ${year}`,
      days: ({ count }) => (count === 1 ? "1 Tag" : `${count} Tage`),
      limit: ({ count }) => (count === 1 ? "höchstens 1 Tag" : `höchstens ${count} Tage`),
      tooLong: ({ count, max }) => `Höchstens ${max === 1 ? "1 Tag" : `${max} Tage`}. Gewählt sind ${count}.`,
      latest: ({ date }) => `Spätestens ${date}.`,
      invalid: ({ example }) => `Datum nicht lesbar. Beispiel: ${example}.`,
      invalidRange: "Dieser Zeitraum ist nicht verfügbar. Bitte einen anderen wählen.",
      swapped: "Von und Bis getauscht",
      open: "offen",
      noStart: "Offen, ohne Anfang",
      noEnd: "Offen, ohne Ende",
      clearFrom: "Von leeren, Anfang offen",
      clearTo: "Bis leeren, Ende offen",
      startOpen: "Anfang offen",
      endOpen: "Ende offen",
      month: "Monat wählen",
      calendar: "Zurück zum Kalender",
      previousYear: "Vorjahr",
      nextYear: "Folgejahr",
      dayPattern: "TT",
      monthPattern: "MM",
      yearPattern: "JJJJ",
    },
  },
});

export const periodWords = (locale: string) => periodMessages.resolve([locale]).t;

export const usePeriodMessages = () => {
  const locale = useLocale();
  return () => periodWords(locale());
};

export const checkPeriodMessages = () => periodMessages.check();
