import { i18n } from "@k2b/stdlib";

/** Why Cloud refused what a person asked of their chat. The server says it in the language of the request, so no browser bundle carries it. */
export const aiRefusalMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      queueWaiting: "Other messages are waiting in this chat. Send or remove them first.",
      queueHeld: "This chat was stopped. Send a message to go on.",
      messageGone: "This message can no longer be answered again. Send it as a new message.",
      chatChanged: "This chat has newer messages. They stay, and this message was not answered again.",
    },
    de: {
      queueWaiting: "In diesem Chat warten noch andere Nachrichten. Sende oder entferne sie zuerst.",
      queueHeld: "Dieser Chat wurde gestoppt. Mit deiner nächsten Nachricht geht er weiter.",
      messageGone: "Diese Nachricht lässt sich nicht mehr neu beantworten. Sende sie als neue Nachricht.",
      chatChanged: "In diesem Chat gibt es neuere Nachrichten. Sie bleiben, und diese Nachricht wurde nicht neu beantwortet.",
    },
  },
});
