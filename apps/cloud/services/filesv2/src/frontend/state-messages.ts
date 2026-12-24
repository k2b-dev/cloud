import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";

/** The sentence with the one way on of an empty or a failed place. `{action}` is where the underlined words stand. */
export const stateMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      again: "Try again",
      noResults: (query: string) => `No results for “${query}”. You can {action}.`,
      noneFiltered: "No entry matches these filters. You can {action}.",
      clearSearch: "clear the search",
      resetFilters: "reset the filters",
    },
    de: {
      again: "Erneut versuchen",
      noResults: (query: string) => `Keine Treffer für „${query}“. Du kannst {action}.`,
      noneFiltered: "Kein Eintrag passt zu diesen Filtern. Du kannst {action}.",
      clearSearch: "die Suche leeren",
      resetFilters: "die Filter zurücksetzen",
    },
  },
});
export const useStateMessages = () => {
  const locale = useLocale();
  return () => stateMessages.resolve([locale()]).t;
};
