import { i18n } from "@k2b/stdlib";

/**
 * The words of the workspace and its navigation, including the notice when a part fails to load. They
 * stay out of the shared catalog, so an island that renders no workspace (a PWA part's count) never carries them, and
 * this module imports no Solid, so the frame entry (`attachWorkspaces`) carries neither Solid nor the shared catalog.
 */
const workspaceMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      running: "Running",
      showSidebar: "Show sidebar",
      nothingSelected: "Nothing selected",
      controlsFailed: "This part of the page could not be loaded.",
      width: ({ px }: { px: number }) => `${px} px`,
      reloadPage: "Reload page",
      retry: "Retry",
      close: "Close",
    },
    de: {
      running: "Läuft",
      showSidebar: "Seitenleiste zeigen",
      nothingSelected: "Nichts ausgewählt",
      controlsFailed: "Dieser Teil der Seite konnte nicht geladen werden.",
      width: ({ px }: { px: number }) => `${px} px`,
      reloadPage: "Seite neu laden",
      retry: "Erneut versuchen",
      close: "Schließen",
    },
  },
});

export type WorkspaceMessages = ReturnType<(typeof workspaceMessages)["resolve"]>["t"];

/** The words in `locale`, or in the page's language (`<html lang>`) for code that runs outside a component. */
export const resolveWorkspaceMessages = (locale?: string): WorkspaceMessages =>
  workspaceMessages.resolve([locale ?? (typeof document === "undefined" ? workspaceMessages.baseLocale : document.documentElement.lang)]).t;

export const checkWorkspaceMessages = () => workspaceMessages.check();
