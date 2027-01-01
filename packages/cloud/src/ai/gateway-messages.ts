import { i18n } from "@k2b/stdlib";

/** What the gateway of a person refuses, by the code of the answer. */
const catalog = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      FORBIDDEN: "Only you, or a program that may do everything you may do, can change who uses your AI models.",
      ACCOUNT_NOT_AVAILABLE: "This service account cannot be added. It does not exist, it is disabled, or it is not one of your own.",
      ACCOUNT_USES_RIGHTS_OF_ITS_PERSON: "This service account may do everything you may do, so it can use your AI models already.",
      NOT_FOUND: "You have no such entry. Load the list again.",
      CONFLICT: "Access was changed at the same moment. Try again.",
    },
    de: {
      FORBIDDEN: "Nur du selbst oder ein Programm, das alles darf, was du darfst, kann ändern, wer deine KI-Modelle nutzt.",
      ACCOUNT_NOT_AVAILABLE:
        "Dieses Dienstkonto lässt sich nicht hinzufügen. Es existiert nicht, es ist deaktiviert oder es ist keines von deinen.",
      ACCOUNT_USES_RIGHTS_OF_ITS_PERSON: "Dieses Dienstkonto darf alles, was du darfst. Es kann deine KI-Modelle deshalb schon nutzen.",
      NOT_FOUND: "Du hast keinen solchen Eintrag. Lade die Liste neu.",
      CONFLICT: "Im selben Moment wurde ein Zugriff geändert. Versuche es noch einmal.",
    },
  },
});

export type AiGatewayRefusalCode = keyof ReturnType<typeof catalog.resolve>["t"];
export const aiGatewayMessages = (locale: string) => catalog.resolve([locale]).t;
export const checkAiGatewayMessages = () => catalog.check();
