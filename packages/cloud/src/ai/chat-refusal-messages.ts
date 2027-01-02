import { i18n } from "@k2b/stdlib";

/** Why Core does not create, copy or archive a chat, or rate an answer. Only the server needs these texts, so no page or app carries them. */
const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      newChatDeleted: "This chat was deleted. No new one was created.",
      newChatNoPerson: "A service account has no chats of its own. Only people talk to an agent.",
      privateChatCopy: "You cannot copy a private chat.",
      mainChatKept: "This is the main chat of the agent. You cannot archive it.",
      foreignAnswer: "You can only rate answers to your own messages.",
    },
    de: {
      newChatDeleted: "Dieser Chat wurde gelöscht. Es wurde kein neuer angelegt.",
      newChatNoPerson: "Ein Dienstkonto hat keine eigenen Chats. Nur Menschen sprechen mit einem Agenten.",
      privateChatCopy: "Einen privaten Chat kannst du nicht kopieren.",
      mainChatKept: "Das ist der Hauptchat des Agenten. Du kannst ihn nicht archivieren.",
      foreignAnswer: "Du kannst nur Antworten auf deine eigenen Nachrichten bewerten.",
    },
  },
});

export const chatRefusalMessages = (locale: string) => messages.resolve([locale]).t;
