import { i18n } from "@k2b/stdlib";

/** The words of the list. */
const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      tomorrow: "Tomorrow",
      openDay: ({ day }: { day: string }) => `${day}, open`,
      nothing: "Nothing is planned from today on.",
      nothingUntil: ({ day }: { day: string }) => `Nothing is planned until ${day}.`,
      end: "Nothing is planned after this.",
      endUntil: ({ day }: { day: string }) => `Nothing more is planned until ${day}.`,
      further: "Look further",
      notLoaded: "The next days did not load.",
    },
    de: {
      tomorrow: "Morgen",
      openDay: ({ day }) => `${day}, öffnen`,
      nothing: "Ab heute ist nichts geplant.",
      nothingUntil: ({ day }) => `Bis ${day} ist nichts geplant.`,
      end: "Danach ist nichts mehr geplant.",
      endUntil: ({ day }) => `Bis ${day} ist nichts mehr geplant.`,
      further: "Weiter suchen",
      notLoaded: "Die nächsten Tage wurden nicht geladen.",
    },
  },
});

export const listMessages = (locale: string) => messages.resolve([locale]).t;
export const checkListMessages = () => messages.check();
