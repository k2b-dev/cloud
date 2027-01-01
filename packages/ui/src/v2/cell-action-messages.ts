import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** The table's own words in a cell that holds actions; every other word there comes from the application. */
const catalog = /* @__PURE__ */ i18n.define({
  baseLocale: "en",
  messages: {
    en: { undo: "Undo", retry: "Try again" },
    de: { undo: "Rückgängig", retry: "Erneut versuchen" },
  },
});

export const useCellActionMessages = () => {
  const locale = useLocale();
  return () => catalog.resolve([locale()]).t;
};

export const checkCellActionMessages = () => catalog.check();
