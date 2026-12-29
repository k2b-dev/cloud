import { keyboardPlatform } from "../intl/shortcut";
import { useLightboxMessages } from "./lightbox-frame-messages";

/** The tooltips of the viewer name the key that does the same: "Close (Esc)", "Find in document (Ctrl+F)". */
export const useKeyTips = () => {
  const t = useLightboxMessages();
  return {
    /**
     * What a menu does and what it shows now: "Sheets: Costs". A tooltip keeps quiet where its words stand on the button
     * already. These words do, but the first part for a screen reader alone and the second cut where it is long; the space
     * that does not break tells them apart.
     */
    withValue: (words: string, value: string) => `${words}:\u00a0${value}`,
    tip: (words: string, key: string | undefined) => (key ? `${words} (${key})` : words),
    /** A key together with Ctrl, or Command on an Apple keyboard. */
    command: (key: string) => (keyboardPlatform() === "apple" ? `⌘${key}` : `${t().ctrl}+${key}`),
    /** A key together with Shift, by its name on the keyboard of the language. */
    shift: (key: string) => `${t().shift}+${key}`,
  };
};
