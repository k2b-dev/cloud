import { i18n } from "@k2b/stdlib";

export const geoUiMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      ownEntry: ({ text }: { text: string }) => `Use “${text}” as typed`,
      ownEntryDetail: "You fill in street, postal code, and city yourself",
      noMatch: "No matching address found.",
      noMatchDetail: "Enter it yourself. It is saved exactly as you write it.",
      unavailable: "Suggestions are unavailable right now. You can enter the address yourself.",
      budgetPerson: ({ time }: { time: string }) => `Suggestions are used up for today, back at ${time}.`,
      budgetCloud: ({ date }: { date: string }) => `Suggestions are used up until ${date}.`,
      budgetDetail: "You can enter the address yourself.",
      keyboardHint: "↑↓ choose · Enter accepts",
    },
    de: {
      ownEntry: ({ text }) => `„${text}“ so übernehmen`,
      ownEntryDetail: "Straße, PLZ und Ort selbst eintragen",
      noMatch: "Keine passende Adresse gefunden.",
      noMatchDetail: "Die Adresse von Hand eintragen. Sie wird genau wie eingegeben gespeichert.",
      unavailable: "Vorschläge gerade nicht verfügbar. Die Adresse lässt sich von Hand eintragen.",
      budgetPerson: ({ time }) => `Vorschläge heute aufgebraucht, ab ${time} Uhr wieder.`,
      budgetCloud: ({ date }) => `Vorschläge bis ${date} aufgebraucht.`,
      budgetDetail: "Die Adresse lässt sich von Hand eintragen.",
      keyboardHint: "↑↓ wählen · Enter übernehmen",
    },
  },
});
