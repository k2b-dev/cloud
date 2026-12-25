import type { Tool } from "../tool";
import LoremIpsumGenerator from "./LoremIpsumGenerator.island";

export const lorem: Tool = {
  id: "lorem",
  icon: "align-left",
  category: "text",
  text: {
    de: { name: "Blindtext", description: "Blindtext als Wörter, Sätze oder Absätze erzeugen." },
    en: { name: "Placeholder text", description: "Generate placeholder words, sentences, and paragraphs." },
  },
  keywords: ["placeholder", "words", "sentences", "paragraphs", "platzhalter", "blindtext", "wörter", "sätze", "absätze"],
  page: (site) => <LoremIpsumGenerator site={site} />,
};
