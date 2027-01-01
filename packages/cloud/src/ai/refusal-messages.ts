import { i18n } from "@k2b/stdlib";

/** Why Cloud refused what a person asked of their chat. The server says it in the language of the request, so no browser bundle carries it. */
export const aiRefusalMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      queueWaiting: "Other messages are waiting in this chat. Send or remove them first.",
      draftFileChanged: ({ path }: { path: string }) => `The file “${path}” was changed or deleted in the meantime.`,
    },
    de: {
      queueWaiting: "In diesem Chat warten noch andere Nachrichten. Sende oder entferne sie zuerst.",
      draftFileChanged: ({ path }) => `Die Datei „${path}“ wurde inzwischen geändert oder gelöscht.`,
    },
  },
});
