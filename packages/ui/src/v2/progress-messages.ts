import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** The words of the ProgressTray. They live apart from the shared catalog, so a page without it carries none of them. */
const progressMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      retry: "Retry",
      retryFor: (name: string) => `Retry ${name}`,
      hide: "Hide the list",
      show: "Show the list",
      close: "Close",
    },
    de: {
      retry: "Erneut",
      retryFor: (name) => `${name} erneut versuchen`,
      hide: "Liste ausblenden",
      show: "Liste einblenden",
      close: "Schließen",
    },
  },
});

export type ProgressMessages = ReturnType<(typeof progressMessages)["resolve"]>["t"];

export const useProgressMessages = (): (() => ProgressMessages) => {
  const locale = useLocale();
  return () => progressMessages.resolve([locale()]).t;
};

export const checkProgressMessages = () => progressMessages.check();
