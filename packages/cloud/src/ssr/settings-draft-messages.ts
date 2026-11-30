import { i18n } from "@k2b/stdlib";

/** The question before a way out of a settings form with an unsaved draft. */
export const settingsDraftMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      leaveTitle: "Leave without saving?",
      lost: ({ count }: { count?: number }) =>
        count === undefined ? "Your changes will be lost." : count === 1 ? "1 change will be lost." : `${count} changes will be lost.`,
      leave: "Leave",
    },
    de: {
      leaveTitle: "Seite ohne Speichern verlassen?",
      lost: ({ count }: { count?: number }) =>
        count === undefined
          ? "Deine Änderungen gehen verloren."
          : count === 1
            ? "1 Änderung geht verloren."
            : `${count} Änderungen gehen verloren.`,
      leave: "Verlassen",
    },
  },
});
