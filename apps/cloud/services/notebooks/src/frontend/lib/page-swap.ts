import { swapPage } from "@k2b/ssr/nav";
import { onCleanup } from "solid-js";

/**
 * Page changes for one island. A page change disposes the island; an action that finishes later must not move the
 * person away from the page they went to, so its calls then do nothing. Call it while the island renders.
 */
export const usePageSwap = () => {
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  return {
    /** A search or filter replaces this entry only when its rows arrive. */
    showChanges: (href: string): Promise<void> => (disposed ? Promise.resolve() : swapPage(href, { replace: true, scroll: "preserve" })),
  };
};
