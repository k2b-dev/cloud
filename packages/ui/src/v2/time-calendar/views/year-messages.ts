import { i18n } from "@k2b/stdlib";

/** The words of the year. */
const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { openMonth: ({ month }: { month: string }) => `${month}, open month` },
    de: { openMonth: ({ month }) => `${month}, Monat öffnen` },
  },
});

export const yearMessages = (locale: string) => messages.resolve([locale]).t;
export const checkYearMessages = () => messages.check();
