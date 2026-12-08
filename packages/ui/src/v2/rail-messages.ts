import { i18n } from "@k2b/stdlib";

/** The words of a sidebar's seam that narrows it to its rail; they come along with the rail, or with a server's seam. */
const railMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      sidebarSeam: "Sidebar – drag or press Enter for symbols only",
      sidebarSeamCollapsed: "Sidebar – drag or press Enter to expand",
      sidebarCollapsed: "Symbols only",
    },
    de: {
      sidebarSeam: "Seitenleiste – ziehen oder Eingabe für die Symbolleiste",
      sidebarSeamCollapsed: "Seitenleiste – ziehen oder Eingabe zum Ausklappen",
      sidebarCollapsed: "Nur Symbole",
    },
  },
});

export type RailWords = ReturnType<(typeof railMessages)["resolve"]>["t"];

export const railWords = (locale: string): RailWords => railMessages.resolve([locale]).t;

/** The words in the page's language (`<html lang>`), for code that runs outside a component. */
export const resolveRailWords = (): RailWords =>
  railWords(typeof document === "undefined" ? railMessages.baseLocale : document.documentElement.lang);

export const checkRailMessages = () => railMessages.check();
