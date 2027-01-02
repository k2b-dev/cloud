import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** The words of a record's pager (`RecordHead pager`); they come along with the head that pages. */
const pagerMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      pager: "Records",
      previous: "Previous",
      next: "Next",
      above: "Previous (↑)",
      below: "Next (↓)",
      ofTotal: ({ total }: { total: number }) => `of ${total.toLocaleString("en")}`,
      toList: ({ index, total }: { index: number; total: number }) =>
        `${index.toLocaleString("en")} of ${total.toLocaleString("en")}, to the list`,
    },
    de: {
      pager: "Datensätze",
      previous: "Vorheriger",
      next: "Nächster",
      above: "Vorheriger (↑)",
      below: "Nächster (↓)",
      ofTotal: ({ total }) => `von ${total.toLocaleString("de")}`,
      toList: ({ index, total }) => `${index.toLocaleString("de")} von ${total.toLocaleString("de")}, zur Liste`,
    },
  },
});

export type PagerMessages = ReturnType<(typeof pagerMessages)["resolve"]>["t"];

export const usePagerMessages = (): (() => PagerMessages) => {
  const locale = useLocale();
  return () => pagerMessages.resolve([locale()]).t;
};

export const checkPagerMessages = () => pagerMessages.check();
