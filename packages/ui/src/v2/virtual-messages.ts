import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

const messages = /* @__PURE__ */ i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      failed: "Couldn't load more entries.",
      loaded: ({ count }: { count: number }) => `${count.toLocaleString("en")} more entries loaded.`,
    },
    de: {
      failed: "Weitere Einträge konnten nicht geladen werden.",
      loaded: ({ count }) => `${count.toLocaleString("de")} weitere Einträge geladen.`,
    },
  },
});

export const useVirtualMessages = () => {
  const locale = useLocale();
  return () => messages.resolve([locale()]).t;
};
