import { type RefreshOutcome, refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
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
    /**
     * Shows this page again after a change, where it was: the column updates in place and keeps scroll, focus, open
     * dialogs and unsaved input. Resolves with how it ended; when unsaved work defers it, the shell shows that newer
     * data is waiting, and the page refreshes by itself once the work is saved or discarded.
     */
    showChanges: (): Promise<RefreshOutcome | undefined> => (disposed ? Promise.resolve(undefined) : refreshCurrentPath()),
    /**
     * Opens another Accounts page, such as a filtered list or the list after a deletion, in the content column. With
     * `replace`, the new address takes the current entry's place, so Back skips a state that is gone (a closed dialog).
     */
    openPage: (href: string, options?: { replace?: boolean }): Promise<void> =>
      disposed ? Promise.resolve() : options?.replace ? swapPage(href, { replace: true }) : swapPage(href),
  };
};
