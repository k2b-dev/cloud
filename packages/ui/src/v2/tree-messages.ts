import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/**
 * The words of trees in v2 (the navigation tree and Table's tree rows), of a Table's selection and of its rows that
 * unfold. They live apart from the shared catalog so a part that imports only a small component never carries them.
 */
const treeMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      loadMore: ({ count }: { count: number | undefined }) =>
        count === undefined ? "Load more" : `Load ${count.toLocaleString("en")} more`,
      loadMoreFailed: "Couldn't load more. Try again",
      deedsHint: "Actions: long press or Shift+F10",
      clearSelection: "Clear selection",
      rowDetails: ({ name }: { name: string }) => (name ? `Details of ${name}` : "Details"),
    },
    de: {
      loadMore: ({ count }) => (count === undefined ? "Weitere laden" : `Weitere ${count.toLocaleString("de")} laden`),
      loadMoreFailed: "Weitere konnten nicht geladen werden. Erneut versuchen",
      deedsHint: "Aktionen: lange drücken oder Umschalt+F10",
      clearSelection: "Auswahl aufheben",
      rowDetails: ({ name }) => (name ? `Details zu ${name}` : "Details"),
    },
  },
});

export type TreeMessages = ReturnType<(typeof treeMessages)["resolve"]>["t"];

export const useTreeMessages = (): (() => TreeMessages) => {
  const locale = useLocale();
  return () => treeMessages.resolve([locale()]).t;
};

export const checkTreeMessages = () => treeMessages.check();
