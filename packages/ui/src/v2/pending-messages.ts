import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** The words of `Pending`; out of the shared catalog, so an island without it carries none. `{n}` stands for the number. */
const pendingMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { more: "Show {n} more", less: "Show less", clear: "Clear filter" },
    de: { more: "{n} weitere anzeigen", less: "Weniger anzeigen", clear: "Filter aufheben" },
  },
});

export const usePendingMessages = () => {
  const locale = useLocale();
  return () => pendingMessages.resolve([locale()]).t;
};

export const checkPendingMessages = () => pendingMessages.check();
