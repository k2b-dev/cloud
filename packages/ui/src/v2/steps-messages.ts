import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/**
 * The states of `Steps` in words, for assistive technology: each step's mark says its state, so a partly done step
 * never sounds like one still to come. They live apart from the shared catalog, so a page without steps never carries
 * them.
 */
const stepsMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      done: "Done",
      now: "Running",
      next: "To come",
      partial: "Partly done",
      late: "Late",
      ended: "Ended",
      failed: "Failed",
      skipped: "Skipped",
    },
    de: {
      done: "Erledigt",
      now: "Läuft",
      next: "Kommt noch",
      partial: "Teilweise erledigt",
      late: "Verspätet",
      ended: "Beendet",
      failed: "Fehlgeschlagen",
      skipped: "Übersprungen",
    },
  },
});

export type StepsMessages = ReturnType<(typeof stepsMessages)["resolve"]>["t"];

export const useStepsMessages = (): (() => StepsMessages) => {
  const locale = useLocale();
  return () => stepsMessages.resolve([locale()]).t;
};

export const checkStepsMessages = () => stepsMessages.check();
