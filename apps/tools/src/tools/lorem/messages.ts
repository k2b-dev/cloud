import { i18n } from "@k2b/stdlib";

export const loremMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      paragraphs: "Paragraphs",
      sentences: "Sentences",
      words: "Words",
      count: "Count",
      countDescriptionParagraphs: "Number of paragraphs to generate",
      countDescriptionSentences: "Number of sentences to generate",
      countDescriptionWords: "Number of words to generate",
      regenerate: "Generate again",
      copyText: "Copy text",
    },
    de: {
      paragraphs: "Absätze",
      sentences: "Sätze",
      words: "Wörter",
      count: "Anzahl",
      countDescriptionParagraphs: "Absätze pro Durchlauf",
      countDescriptionSentences: "Sätze pro Durchlauf",
      countDescriptionWords: "Wörter pro Durchlauf",
      regenerate: "Neu erzeugen",
      copyText: "Text kopieren",
    },
  },
});
