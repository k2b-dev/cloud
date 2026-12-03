import { i18n } from "@k2b/stdlib";
import { useLocale } from "../../intl/locale";

/**
 * The words that the behaviours every page with a Workspace, a Nav or a Menu loads say: a part that is loading, a
 * grip's width. They stand apart from the other behaviours' announcements (`messages.ts`: sorting, moving, lists,
 * trees), so such a page does not carry those.
 */
const coreBehaviorMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      loading: "Loading",
      width: ({ px }: { px: number }) => `${px} px`,
    },
    de: {
      loading: "Wird geladen",
      width: ({ px }: { px: number }) => `${px} px`,
    },
  },
});

export type CoreBehaviorMessages = ReturnType<(typeof coreBehaviorMessages)["resolve"]>["t"];

/** Resolved from the inherited render locale. */
export const useCoreBehaviorMessages = (): (() => CoreBehaviorMessages) => {
  const locale = useLocale();
  return () => coreBehaviorMessages.resolve([locale()]).t;
};

export const checkCoreBehaviorMessages = () => coreBehaviorMessages.check();
