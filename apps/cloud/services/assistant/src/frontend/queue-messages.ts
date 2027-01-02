import type { AiSenderRefusal } from "@k2b/cloud/ai/browser";
import { i18n } from "@k2b/stdlib";

/** The texts for a sender who may not go on (`AiSenderRefusal`). The same sender cannot send again, so only the person can. */
const SENDER_REFUSALS = {
  sender_blocked: "senderBlocked",
  sender_account_ended: "senderAccountEnded",
  sender_key_ended: "senderKeyEnded",
} as const satisfies Record<AiSenderRefusal, string>;

export const senderRefusal = (error: string | null | undefined): (typeof SENDER_REFUSALS)[AiSenderRefusal] | null =>
  error && Object.hasOwn(SENDER_REFUSALS, error) ? SENDER_REFUSALS[error as AiSenderRefusal] : null;

/** Texts of the queued messages, loaded only with the queue so the chat's own bundle does not carry them. */
export const queueMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      queued: "Queued",
      queuedMessages: "Queued messages",
      sending: "Sending…",
      sendNow: "Send now",
      retrySendNow: "Send again",
      remove: "Remove",
      notSent: "Not sent",
      retrying: "Retrying soon",
      dispatchRetrying: "Could not start. Retrying shortly.",
      dispatchFailed: "Could not start. Please retry or remove.",
      senderBlocked: "Not sent: your account could not use Cloud when it was this message’s turn. Edit it to send it again.",
      senderAccountEnded:
        "Not sent: Cloud could not confirm that the program that sent it may still act for you. Edit it to send it yourself.",
      senderKeyEnded: "Not sent: the API key it was sent with has ended. Edit it to send it yourself.",
      showAllShort: "Show all",
      showAll: ({ count }: { count: number }) =>
        i18n.plural(count, "en", { one: "Show the queued message", other: `Show all ${count} queued messages` }),
      fromAutomation: ({ name }: { name: string }) => `Code “${name}”`,
      fromUnnamedAutomation: "Code",
      fromWakeup: ({ name }: { name: string }) => `Alarm “${name}”`,
      fromChat: ({ name }: { name: string }) => `Chat “${name}”`,
      announce: ({ text }: { text: string }) => `Queued: ${text}`,
      edit: "Edit",
      replaceDraft: "Replace the current draft with this queued message?",
      stillQueued: "Cloud could not take the message out. It is still queued.",
      staysQueued: "The message is still queued.",
      alreadySent: "This message has already been sent.",
      removalUnknown: "Cloud did not answer. The message may still be queued.",
      movedUnknown: "Cloud did not answer, so this page does not know where the message is now. Reload the page when Cloud answers again.",
    },
    de: {
      queued: "Vorgemerkt",
      queuedMessages: "Vorgemerkte Nachrichten",
      sending: "Wird gesendet …",
      sendNow: "Jetzt senden",
      retrySendNow: "Erneut senden",
      remove: "Entfernen",
      notSent: "Nicht gesendet",
      retrying: "Neuer Versuch folgt",
      dispatchRetrying: "Start fehlgeschlagen. Neuer Versuch folgt.",
      dispatchFailed: "Start fehlgeschlagen. Bitte erneut versuchen oder entfernen.",
      senderBlocked:
        "Nicht gesendet: Dein Konto durfte Cloud nicht nutzen, als diese Nachricht an der Reihe war. Bearbeite sie, um sie erneut zu senden.",
      senderAccountEnded:
        "Nicht gesendet: Cloud konnte nicht bestätigen, dass das Programm, das sie gesendet hat, noch für dich handeln darf. Bearbeite sie, um sie selbst zu senden.",
      senderKeyEnded:
        "Nicht gesendet: Der API Key, mit dem sie gesendet wurde, ist abgelaufen oder widerrufen. Bearbeite sie, um sie selbst zu senden.",
      showAllShort: "Alle zeigen",
      showAll: ({ count }) =>
        i18n.plural(count, "de", { one: "Vorgemerkte Nachricht zeigen", other: `Alle ${count} vorgemerkten Nachrichten zeigen` }),
      fromAutomation: ({ name }) => `Code „${name}“`,
      fromUnnamedAutomation: "Code",
      fromWakeup: ({ name }) => `Wecker „${name}“`,
      fromChat: ({ name }) => `Chat „${name}“`,
      announce: ({ text }) => `Vorgemerkt: ${text}`,
      edit: "Bearbeiten",
      replaceDraft: "Den aktuellen Entwurf durch diese vorgemerkte Nachricht ersetzen?",
      stillQueued: "Cloud konnte die Nachricht nicht herausnehmen. Sie ist noch vorgemerkt.",
      staysQueued: "Die Nachricht ist noch vorgemerkt.",
      alreadySent: "Diese Nachricht wurde schon gesendet.",
      removalUnknown: "Cloud hat nicht geantwortet. Die Nachricht ist vielleicht noch vorgemerkt.",
      movedUnknown:
        "Cloud hat nicht geantwortet, deshalb weiß diese Seite nicht, wo die Nachricht jetzt ist. Lade die Seite neu, sobald Cloud wieder antwortet.",
    },
  },
});
