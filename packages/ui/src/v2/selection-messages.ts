import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/**
 * The words of the `SelectionBar`. They stay out of the shared catalog, so an island without the bar never carries
 * them.
 */
const selectionMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      region: "Selection",
      chosen: ({ count }: { count: string }) => `${count} selected`,
      all: ({ count }: { count: string }) => `All ${count} selected`,
      selectAll: ({ count }: { count: string }) => `Select all ${count}`,
      more: "More actions",
      clearSelection: "Clear selection",
      clearTip: "Clear selection (Esc)",
      retry: "Try again",
    },
    de: {
      region: "Auswahl",
      chosen: ({ count }: { count: string }) => `${count} ausgewählt`,
      all: ({ count }: { count: string }) => `Alle ${count} ausgewählt`,
      selectAll: ({ count }: { count: string }) => `Alle ${count} wählen`,
      more: "Weitere Aktionen",
      clearSelection: "Auswahl aufheben",
      clearTip: "Auswahl aufheben (Esc)",
      retry: "Erneut versuchen",
    },
  },
});

export type SelectionMessages = ReturnType<(typeof selectionMessages)["resolve"]>["t"];

export const useSelectionMessages = (): (() => SelectionMessages) => {
  const locale = useLocale();
  return () => selectionMessages.resolve([locale()]).t;
};

export const checkSelectionMessages = () => selectionMessages.check();
