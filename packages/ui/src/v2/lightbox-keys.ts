import { keyboardPlatform } from "../intl/shortcut";
import { useLightboxMessages } from "./lightbox-frame-messages";

/** The tooltips of the viewer name the key that does the same: "Close (Esc)", "Find in document (Ctrl+F)". */
export const useKeyTips = () => {
  const t = useLightboxMessages();
  return {
    tip: (words: string, key: string | undefined) => (key ? `${words} (${key})` : words),
    /** A key together with Ctrl, or Command on an Apple keyboard. */
    command: (key: string) => (keyboardPlatform() === "apple" ? `⌘${key}` : `${t().ctrl}+${key}`),
  };
};
