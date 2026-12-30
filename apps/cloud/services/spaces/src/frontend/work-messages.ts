import { i18n } from "@k2b/stdlib";

/** The names and empty states of a person's own work, which the web overview and the mobile app share. */
export const workMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      workLoadFailed: "Could not load work",
      retry: "Retry",
      nothingAssigned: "Nothing assigned to you",
      nothingToday: "Nothing due today",
      nothingUpcoming: "No upcoming work",
      loadingWork: "Loading work",
      workView: "Spaces work view",
      forMe: "For me",
      today: "Today",
      upcoming: "Upcoming",
    },
    de: {
      workLoadFailed: "Aufgaben konnten nicht geladen werden",
      retry: "Erneut versuchen",
      nothingAssigned: "Dir ist nichts zugewiesen",
      nothingToday: "Heute ist nichts fällig",
      nothingUpcoming: "Keine anstehenden Aufgaben oder Termine",
      loadingWork: "Aufgaben werden geladen",
      workView: "Ansicht für meine Arbeit",
      forMe: "Für mich",
      today: "Heute",
      upcoming: "Anstehend",
    },
  },
});
