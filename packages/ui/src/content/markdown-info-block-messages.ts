import { i18n } from "@k2b/stdlib";

const markdownInfoBlockMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      note: "Note",
      info: "Info",
      success: "Success",
      warning: "Warning",
      danger: "Danger",
      tip: "Tip",
      important: "Important",
      caution: "Caution",
    },
    de: {
      note: "Notiz",
      info: "Info",
      success: "Erfolg",
      warning: "Warnung",
      danger: "Gefahr",
      tip: "Tipp",
      important: "Wichtig",
      caution: "Vorsicht",
    },
  },
});

export type MarkdownInfoBlockMessages = ReturnType<(typeof markdownInfoBlockMessages)["resolve"]>["t"];

/** Imperative UI inherits the document locale when no locale is supplied. */
export const resolveMarkdownInfoBlockMessages = (locale?: string): MarkdownInfoBlockMessages =>
  markdownInfoBlockMessages.resolve([
    locale ?? (typeof document === "undefined" ? markdownInfoBlockMessages.baseLocale : document.documentElement.lang),
  ]).t;

export const checkMarkdownInfoBlockMessages = () => markdownInfoBlockMessages.check();
