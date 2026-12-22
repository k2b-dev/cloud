import { getOwner, onCleanup } from "solid-js";
import { swapPage } from "./nav-swap";
import { type BeforeLeaveEvent, registerLeaveCheck } from "./nav-veto";

export type UnsavedInputOptions = {
  /** Whether leaving now would lose input. Read on every way out. */
  dirty: () => boolean;
  /**
   * Asks the person before a page swap leaves; `true` leaves, `false` or `undefined` (a dismissed dialog) stays.
   * A document load (reload, closed tab, link to another scope, or a swap that fell back) asks the browser's own
   * dialog instead.
   */
  confirm: (url: URL) => boolean | undefined | Promise<boolean | undefined>;
  /**
   * Back and Forward between the entries of one page reach its islands unasked, because most keep the input: a tab, a
   * filter, a closing dialog. Return `true` for an address of this page that would replace the input. Then the same
   * question comes first, and `listenPopState` handlers see the traversal only once the person confirmed it.
   */
  leaves?: (url: URL) => boolean;
};

/** The address `delta` entries ahead. A question that is a history-backed dialog replaced the forward entries. */
const entryAhead = (delta: number): string | null | undefined => {
  const navigation = window.navigation;
  return navigation?.entries()[(navigation.currentEntry?.index ?? Number.NaN) + delta]?.url;
};

/**
 * Protects unsaved input on every way out of the calling island's page, so a page swap asks the same question as a
 * document load: `confirm` before a swap, the browser's `beforeunload` dialog before a document load.
 *
 * One question at a time: navigations while it is open stay vetoed, and the answer applies to the newest of them.
 * A confirmed navigation passes this guard once, also when it falls back to a document load. If another guard
 * vetoes it, or a newer navigation replaces it, the input is protected again. Nothing happens after disposal.
 * A declined Back or Forward returns to the entry it left, so the history before and after it stays.
 * Call it while the island renders or in onMount; it ends with the island's owner or the returned function.
 */
export function protectUnsavedInput(options: UnsavedInputOptions): () => void {
  if (typeof window === "undefined") return () => {};
  let disposed = false;
  /** The navigation the person confirmed, on its way out; `delta` only for a repeated Back or Forward. */
  let passing: { href: string; delta?: number } | undefined;
  /** The newest vetoed navigation while a question is open; the answer applies to it. */
  let waiting: BeforeLeaveEvent | undefined;
  const unload = (event: BeforeUnloadEvent) => {
    if (!passing && options.dirty()) event.preventDefault();
  };
  window.addEventListener("beforeunload", unload);
  const ask = async (): Promise<void> => {
    // Ask once history is back on this page.
    await waiting?.restored;
    if (disposed || !waiting) return;
    const leave = await options.confirm(new URL(waiting.url.href));
    const chosen = waiting;
    waiting = undefined;
    if (disposed || !leave) return;
    // A navigation vetoed while the question was open may still be rolling back.
    await chosen.restored;
    if (disposed || waiting) return;
    const { delta } = chosen;
    if (delta !== undefined && (delta < 0 || entryAhead(delta) === chosen.url.href)) {
      passing = { href: chosen.url.href, delta };
      window.history.go(delta);
    } else {
      passing = { href: chosen.url.href };
      void swapPage(chosen.url.href);
    }
  };
  const stopLeave = registerLeaveCheck(
    (event, inPage) => {
      const confirmed = passing;
      passing = undefined;
      if (confirmed?.href === event.url.href && confirmed.delta === event.delta) {
        // The island outlives a traversal within its page, and so does its protection.
        if (inPage) return;
        // Let the confirmed navigation pass. `restored` resolves only when some guard vetoed it: protect again then.
        passing = confirmed;
        void event.restored.then(() => {
          if (passing === confirmed) passing = undefined;
        });
        return;
      }
      if ((inPage && !options.leaves?.(event.url)) || !options.dirty()) return;
      event.preventDefault();
      const open = waiting !== undefined;
      waiting = event;
      if (!open)
        void ask().catch((error: unknown) => {
          // A question that failed is no answer: the input stays, and the next way out asks again.
          waiting = undefined;
          globalThis.reportError(error);
        });
    },
    () => !disposed && options.dirty(),
  );
  const dispose = () => {
    disposed = true;
    waiting = undefined;
    stopLeave();
    window.removeEventListener("beforeunload", unload);
  };
  if (getOwner()) onCleanup(dispose);
  return dispose;
}
