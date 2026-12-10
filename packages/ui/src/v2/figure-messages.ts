import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** Direction describes change without assigning success or failure. */
const figureMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { figureUp: "increasing", figureDown: "decreasing" },
    de: { figureUp: "steigend", figureDown: "fallend" },
  },
});

export const useFigureMessages = () => {
  const locale = useLocale();
  return () => figureMessages.resolve([locale()]).t;
};

export const checkFigureMessages = () => figureMessages.check();
