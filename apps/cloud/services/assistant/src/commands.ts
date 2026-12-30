import { i18n } from "@k2b/stdlib";
import { z } from "zod";
export const ChatComposeInputSchema = z.object({}).strict();
export const assistantCommandMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      chats: "Chats",
      atPlaces: "At places",
      app: "App",
      chat: "Chat",
      message: "Message",
      newChatDescription: "Start a conversation with Gustav.",
      searchChatsDescription: "Find titles and messages in your Gustav chats.",
      searchChatDescription: ({ title }: { title: string }) => `Find messages in “${title}”.`,
      userRequired: "Chat search requires a user account.",
      invalidSearchScope: "This search context is not supported.",
      messageUnavailable: "This message is no longer available in the chat.",
      doneDescription: ({ title }: { title: string }) => `Move “${title}” out of your active chats.`,
      reopenDescription: ({ title }: { title: string }) => `Return “${title}” to your active chats.`,
      done: "Mark chat as done",
      reopen: "Reopen chat",
      failed: "The chat could not be created.",
    },
    de: {
      chats: "Chats",
      atPlaces: "An Orten",
      app: "App",
      chat: "Chat",
      message: "Nachricht",
      newChatDescription: "Eine Unterhaltung mit Gustav beginnen.",
      searchChatsDescription: "Titel und Nachrichten in deinen Gustav-Chats finden.",
      searchChatDescription: ({ title }) => `Nachrichten in „${title}“ finden.`,
      userRequired: "Die Chatsuche benötigt ein Benutzerkonto.",
      invalidSearchScope: "Dieser Suchkontext wird nicht unterstützt.",
      messageUnavailable: "Diese Nachricht ist im Chat nicht mehr verfügbar.",
      doneDescription: ({ title }) => `„${title}“ aus den aktiven Chats entfernen.`,
      reopenDescription: ({ title }) => `„${title}“ wieder in den aktiven Chats anzeigen.`,
      done: "Chat als fertig markieren",
      reopen: "Chat wieder öffnen",
      failed: "Der Chat konnte nicht erstellt werden.",
    },
  },
});
