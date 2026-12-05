import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/**
 * The name of a password's eye (Input `reveal`), apart from the control messages: every Input carries this one word in
 * two languages, not the whole control catalog.
 */
const revealMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { showPassword: "Show password" },
    de: { showPassword: "Passwort anzeigen" },
  },
});

export type RevealMessages = ReturnType<(typeof revealMessages)["resolve"]>["t"];

export const useRevealMessages = (): (() => RevealMessages) => {
  const locale = useLocale();
  return () => revealMessages.resolve([locale()]).t;
};

export const checkRevealMessages = () => revealMessages.check();
