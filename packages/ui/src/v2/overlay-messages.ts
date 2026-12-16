import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** The words of Menu, Popover and Toast, resolved from the inherited render locale. */
const overlayMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      moreActions: "More actions",
      moreInBar: "More in this bar",
      stateOn: "On",
      stateOff: "Off",
      undo: "Undo",
      retry: "Try again",
      close: "Close",
      failed: "That did not work.",
      retryOver: "This cannot be tried again here now.",
      actionsFor: ({ name }: { name: string }) => `Actions for ${name}`,
      backTo: ({ name }: { name: string }) => `Back to ${name}`,
    },
    de: {
      moreActions: "Weitere Aktionen",
      moreInBar: "Mehr in dieser Leiste",
      stateOn: "Ein",
      stateOff: "Aus",
      undo: "Rückgängig",
      retry: "Erneut versuchen",
      close: "Schließen",
      failed: "Das hat nicht geklappt.",
      retryOver: "Das lässt sich hier jetzt nicht wiederholen.",
      actionsFor: ({ name }: { name: string }) => `Aktionen für ${name}`,
      backTo: ({ name }: { name: string }) => `Zurück zu ${name}`,
    },
  },
});

export type OverlayMessages = ReturnType<(typeof overlayMessages)["resolve"]>["t"];

export const useOverlayMessages = (): (() => OverlayMessages) => {
  const locale = useLocale();
  return () => overlayMessages.resolve([locale()]).t;
};

export const checkOverlayMessages = () => overlayMessages.check();
