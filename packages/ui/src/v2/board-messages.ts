import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

type Named = { name: string };

/** The words of `Board`, resolved from the inherited render locale. */
const boardMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      tile: "tile",
      open: ({ name }: Named) => `Open: ${name}`,
      grip: ({ name }: Named) => `Move ${name}: drag, or Space and the arrow keys`,
      size: ({ name }: Named) => `Size of ${name}`,
      small: "Small",
      medium: "Medium",
      large: "Large",
      settings: "Settings",
      settingsOf: ({ name }: Named) => `Settings: ${name}`,
      forward: ({ name }: Named) => `Move ${name} forward`,
      back: ({ name }: Named) => `Move ${name} back`,
      remove: ({ name }: Named) => `Remove ${name}`,
    },
    de: {
      tile: "Kachel",
      open: ({ name }: Named) => `Öffnen: ${name}`,
      grip: ({ name }: Named) => `${name} verschieben: ziehen, oder Leertaste und Pfeiltasten`,
      size: ({ name }: Named) => `Größe von ${name}`,
      small: "Klein",
      medium: "Mittel",
      large: "Groß",
      settings: "Einstellen",
      settingsOf: ({ name }: Named) => `Einstellen: ${name}`,
      forward: ({ name }: Named) => `${name} nach vorn`,
      back: ({ name }: Named) => `${name} nach hinten`,
      remove: ({ name }: Named) => `${name} entfernen`,
    },
  },
});

export type BoardMessages = ReturnType<(typeof boardMessages)["resolve"]>["t"];

export const useBoardMessages = (): (() => BoardMessages) => {
  const locale = useLocale();
  return () => boardMessages.resolve([locale()]).t;
};

export const checkBoardMessages = () => boardMessages.check();
