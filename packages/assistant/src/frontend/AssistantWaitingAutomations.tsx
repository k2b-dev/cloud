import { i18n } from "@k2b/stdlib";

/** Texts of the section; only the Waiting for you page carries them. */
export const automationMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      heading: "Automations",
      chooseChat: "Choose a chat …",
      restoreChat: "Restore chat",
      restoreFailedTitle: "Chat not restored",
      restoreFailed: "The chat could not be restored. Try again or choose another chat.",
      restoredTitle: "Chat restored",
      restored: ({ title }: { title: string }) => `The chat “${title}” is restored.`,
      chat_missing_archived: "It writes nothing until you choose a chat or restore this one.",
      view: "View",
      label: ({ action, title }: { action: string; title: string }) => `${action}: ${title}`,
      failed: "Automations that need you could not be loaded.",
      retry: "Try again",
      chat_missing: "It writes nothing until you choose a chat.",
      secret: "It runs again once its secret is set.",
      mandate: "It runs again once you confirm it.",
      access: "It lacks access to one of its targets.",
    },
    de: {
      heading: "Automationen",
      chooseChat: "Chat wählen …",
      restoreChat: "Chat wiederherstellen",
      restoreFailedTitle: "Chat nicht wiederhergestellt",
      restoreFailed: "Der Chat konnte nicht wiederhergestellt werden. Versuch es erneut oder wähle einen anderen Chat.",
      restoredTitle: "Chat wiederhergestellt",
      restored: ({ title }) => `Der Chat „${title}“ ist wiederhergestellt.`,
      chat_missing_archived: "Sie schreibt nichts, bis du einen Chat wählst oder diesen wiederherstellst.",
      view: "Ansehen",
      label: ({ action, title }) => `${action}: ${title}`,
      failed: "Automationen, die dich brauchen, konnten nicht geladen werden.",
      retry: "Erneut versuchen",
      chat_missing: "Sie schreibt nichts, bis du einen Chat wählst.",
      secret: "Sie läuft erst wieder, wenn ihr Secret gesetzt ist.",
      mandate: "Sie läuft erst wieder, wenn du sie bestätigst.",
      access: "Ihr fehlt Zugriff auf eines ihrer Ziele.",
    },
  },
});
