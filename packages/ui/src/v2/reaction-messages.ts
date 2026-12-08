import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** The words of reactions and their picker, in the inherited render locale. */
const reactionMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      add: "Add reaction",
      emoji: "Emoji",
      search: "Search emoji",
      loading: "Loading emoji…",
      failed: "Emoji could not be loaded.",
      empty: "No emoji found.",
    },
    de: {
      add: "Reaktion hinzufügen",
      emoji: "Emoji",
      search: "Emoji suchen",
      loading: "Emoji werden geladen…",
      failed: "Emoji konnten nicht geladen werden.",
      empty: "Keine Emoji gefunden.",
    },
  },
});

export const useReactionMessages = () => {
  const locale = useLocale();
  return () => reactionMessages.resolve([locale()]).t;
};

export const checkReactionMessages = () => reactionMessages.check();
