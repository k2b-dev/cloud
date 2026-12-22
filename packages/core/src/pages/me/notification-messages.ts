import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui/v2";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      search: "Search topics",
      app: "App",
      noMatches: "No matches",
      tryAgain: "Search all apps or try another term.",
      clear: "Clear filters",
      refreshFailed: "Your changes were saved. The list could not be refreshed.",
      retry: "Try again",
      allow: "Allow notifications",
      enabled: "Enabled on this device",
      enableHint: "Turn on delivery for this device.",
      inactive: "Your choices are saved. This browser is not receiving notifications.",
      pauseHint: "Pauses browser notifications only.",
      halfHour: "For 30 minutes",
      pauseAndHours: "Quiet hours and pause",
      quiet: "Quiet hours",
      quietHint: "Schedule times when your browser stays quiet.",
      setup: "Set up quiet hours",
      quietZone: ({ zone }: { zone: string }) => `Quiet hours apply to browser notifications in the ${zone} time zone.`,
      required: "Required notifications",
      lockHint: "You can’t turn off channels marked with a lock.",
    },
    de: {
      search: "Themen suchen",
      app: "App",
      noMatches: "Keine Treffer",
      tryAgain: "Suche in allen Apps oder versuche einen anderen Begriff.",
      clear: "Filter löschen",
      refreshFailed: "Deine Änderungen sind gespeichert. Die Liste konnte nicht aktualisiert werden.",
      retry: "Erneut versuchen",
      allow: "Hinweise erlauben",
      enabled: "Auf diesem Gerät aktiviert",
      enableHint: "Schalte die Zustellung für dieses Gerät ein.",
      inactive: "Deine Auswahl bleibt erhalten. Du erhältst hier gerade keine Browserhinweise.",
      pauseHint: "Pausiert nur Browserhinweise.",
      halfHour: "Für 30 Minuten",
      pauseAndHours: "Ruhezeit und Pause",
      quiet: "Ruhezeit",
      quietHint: "Plane feste Zeiten, in denen der Browser still bleibt.",
      setup: "Ruhezeit einrichten",
      quietZone: ({ zone }) => `Die Ruhezeit gilt für Browserhinweise in der Zeitzone ${zone}.`,
      required: "Pflichtmeldungen",
      lockHint: "Kanäle mit Schloss kannst du nicht ausschalten.",
    },
  },
});

export const useNotificationMessages = () => {
  const locale = useLocale();
  return () => messages.resolve([locale()]).t;
};
