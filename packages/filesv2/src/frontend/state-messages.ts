import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";

/** The sentence with the one way on of an empty or a failed place. `{action}` is where the underlined words stand. */
export const stateMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      again: "try again",
      againText: "You can {action}.",
      againFilters: "You can {action} with the same filters.",
      can: "You can {action}.",
      clearSearch: "clear the search",
      resetFilters: "reset the filters",
      resetKeepsSearch: "You can {action} and keep your search.",
    },
    de: {
      again: "erneut versuchen",
      againText: "Du kannst es {action}.",
      againFilters: "Du kannst es mit denselben Filtern {action}.",
      can: "Du kannst {action}.",
      clearSearch: "die Suche leeren",
      resetFilters: "die Filter zurücksetzen",
      resetKeepsSearch: "Du kannst {action} und deine Suche behalten.",
    },
  },
});
export const useStateMessages = () => {
  const locale = useLocale();
  return () => stateMessages.resolve([locale()]).t;
};
