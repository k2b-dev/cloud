import { i18n } from "@k2b/stdlib";

// Apart from `messages.ts`, which the mobile app loads. Only capabilities say these sentences.
const catalog = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      deletedSeries: ({ title }: { title: string }) => `Deleted the series “${title}” with all its events.`,
      deletedOccurrence: ({ title }: { title: string }) => `Deleted one event of the series “${title}”. The other events stay.`,
      deletedFollowing: ({ title }: { title: string }) => `Deleted this and the following events of the series “${title}”.`,
      occurrenceAlreadyDeleted: ({ title }: { title: string }) => `Nothing changed: this event of “${title}” was already deleted.`,
      reviewDeleteSeries: ({ title }: { title: string }) =>
        `Permanently delete the series ${title} with all its events, also the ones that were changed on their own.`,
      reviewDeleteOccurrence: ({ title, date }: { title: string; date: string }) =>
        `Permanently delete only the event on ${date} of the series ${title}. The other events stay.`,
      reviewDeleteFollowing: ({ title, date }: { title: string; date: string }) =>
        `Permanently delete the event on ${date} of the series ${title} and all following events, also changed ones.`,
    },
    de: {
      deletedSeries: ({ title }) => `Serie „${title}“ mit allen Terminen gelöscht.`,
      deletedOccurrence: ({ title }) => `Einen Termin der Serie „${title}“ gelöscht. Die anderen Termine bleiben.`,
      deletedFollowing: ({ title }) => `Diesen und die folgenden Termine der Serie „${title}“ gelöscht.`,
      occurrenceAlreadyDeleted: ({ title }) => `Nichts geändert: Dieser Termin von „${title}“ war schon gelöscht.`,
      reviewDeleteSeries: ({ title }) => `Serie ${title} mit allen Terminen endgültig löschen, auch den einzeln geänderten.`,
      reviewDeleteOccurrence: ({ title, date }) =>
        `Nur den Termin am ${date} der Serie ${title} endgültig löschen. Die anderen Termine bleiben.`,
      reviewDeleteFollowing: ({ title, date }) =>
        `Den Termin am ${date} der Serie ${title} und alle folgenden Termine endgültig löschen, auch geänderte.`,
    },
  },
});

export const seriesDeleteMessages = (locale?: string | null) => catalog.resolve(locale ? [locale] : []).t;
