import { i18n } from "@k2b/stdlib";

// Apart from `messages.ts`, which the mobile app loads. Only capabilities say these sentences.
const catalog = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      deletedSeries: ({ title }: { title: string }) => `Deleted the series “${title}” with all its events.`,
      deletedOccurrence: ({ title }: { title: string }) => `Deleted the event “${title}” from its series. The other events stay.`,
      deletedFollowing: ({ title }: { title: string }) => `Deleted “${title}” and the following events of its series.`,
      occurrenceAlreadyDeleted: ({ title }: { title: string }) => `Nothing changed: this event of “${title}” was already deleted.`,
      reviewDeleteSeries: ({ title }: { title: string }) =>
        `Permanently delete the series ${title} with all its events, also the ones that were changed on their own.`,
      reviewDeleteOccurrence: ({ title, date }: { title: string; date: string }) =>
        `Permanently delete only the event “${title}” on ${date} from its series. The other events stay.`,
      reviewDeleteFollowing: ({ title, date }: { title: string; date: string }) =>
        `Permanently delete “${title}” on ${date} and all following events of its series, also changed ones.`,
    },
    de: {
      deletedSeries: ({ title }) => `Serie „${title}“ mit allen Terminen gelöscht.`,
      deletedOccurrence: ({ title }) => `Den Termin „${title}“ aus seiner Serie gelöscht. Die anderen Termine bleiben.`,
      deletedFollowing: ({ title }) => `„${title}“ und die folgenden Termine der Serie gelöscht.`,
      occurrenceAlreadyDeleted: ({ title }) => `Nichts geändert: Dieser Termin von „${title}“ war schon gelöscht.`,
      reviewDeleteSeries: ({ title }) => `Serie ${title} mit allen Terminen endgültig löschen, auch den einzeln geänderten.`,
      reviewDeleteOccurrence: ({ title, date }) =>
        `Nur den Termin „${title}“ am ${date} aus seiner Serie endgültig löschen. Die anderen Termine bleiben.`,
      reviewDeleteFollowing: ({ title, date }) =>
        `„${title}“ am ${date} und alle folgenden Termine der Serie endgültig löschen, auch geänderte.`,
    },
  },
});

export const seriesDeleteMessages = (locale?: string | null) => catalog.resolve(locale ? [locale] : []).t;
