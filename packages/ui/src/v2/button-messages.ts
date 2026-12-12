import { i18n } from "@k2b/stdlib";

/** The Button's own words, apart from the common catalog, so a page with buttons alone does not load all of it. */
const buttonMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { assistant: "Assistant" },
    de: { assistant: "Assistent" },
  },
});

/** Whose deed an `ai` button is, for assistive technology, in the given locale. */
export const assistantWord = (locale: string): string => buttonMessages.resolve([locale]).t.assistant;

export const checkButtonMessages = () => buttonMessages.check();
