import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** The words of the icon picker beside those it shares with the older field (inputs/icon-messages.ts). */
const iconPickerMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      recentIcons: "Recently used",
      moreIcons: ({ count }: { count: string }) => `More icons (${count})`,
      iconsCut: ({ shown, total }: { shown: string; total: string }) => `${shown} of ${total}. “All icons” shows the rest.`,
      allIcons: "All icons",
      backToSuggestions: "Back to the suggestions",
      noIcons: "No icon matches. Try another word, such as “truck”.",
      iconsLoading: "Loading more icons…",
      iconsFailed: "The other icons could not be loaded.",
    },
    de: {
      recentIcons: "Zuletzt benutzt",
      moreIcons: ({ count }: { count: string }) => `Weitere Symbole (${count})`,
      iconsCut: ({ shown, total }: { shown: string; total: string }) => `${shown} von ${total}. „Alle Symbole“ zeigt den Rest.`,
      allIcons: "Alle Symbole",
      backToSuggestions: "Zurück zu den Vorschlägen",
      noIcons: "Kein Symbol passt. Versuche ein anderes Wort, auch auf Englisch, etwa „truck“.",
      iconsLoading: "Weitere Symbole werden geladen…",
      iconsFailed: "Die weiteren Symbole konnten nicht geladen werden.",
    },
  },
});

export const useIconPickerMessages = () => {
  const locale = useLocale();
  return () => iconPickerMessages.resolve([locale()]).t;
};

export const checkIconPickerMessages = () => iconPickerMessages.check();
