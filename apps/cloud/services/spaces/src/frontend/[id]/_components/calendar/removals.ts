import type { ShowToast } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount } from "solid-js";
import type { CalendarItem } from "@/contracts";
import { ChangedMeanwhileError } from "../../../lib/response";
import type { useSpaceMessages } from "../../messages";
import { onOwnChangesNeeded, ownChange } from "../shared/own-changes";

/** How long Undo stands. The entries are deleted only after that, because the server cannot bring them back. */
const UNDO_TIME = 6000;

type Removal = {
  /** The item or the series that it changes. */
  readonly rootId: string;
  /** Whether an entry goes away with it. */
  readonly takes: (item: CalendarItem) => boolean;
  readonly remove: () => Promise<void>;
};

/**
 * Deletes entries with Undo. They leave the calendar at once, and the server hears of it when Undo has gone, or when the
 * person leaves the page before that.
 */
export const createRemovals = (params: {
  t: ReturnType<typeof useSpaceMessages>;
  toast: ShowToast;
  /** The entries are gone for good, or a refusal brought them back. */
  settled: () => Promise<void>;
}) => {
  const [hiding, setHiding] = createSignal<readonly Removal[]>([]);
  const waiting = new Map<Removal, () => void>();
  const show = (removal: Removal) => setHiding((current) => current.filter((other) => other !== removal));

  const start = (removal: Removal) => {
    setHiding((current) => [...current, removal]);
    const commit = async () => {
      if (!waiting.delete(removal)) return;
      clearTimeout(timer);
      params.toast.dismiss(toast);
      try {
        await removal.remove();
      } catch (error) {
        params.toast(error instanceof Error ? error.message : params.t.deleteItemFailed, {
          status: "bad",
          // Another try would name the same series, which is another one now.
          retry: error instanceof ChangedMeanwhileError ? undefined : () => start({ ...removal }),
        });
      }
      await params.settled();
      show(removal);
    };
    const toast = params.toast(params.t.itemDeleted, {
      status: "ok",
      keep: true,
      undo: () => {
        clearTimeout(timer);
        if (waiting.delete(removal)) show(removal);
      },
    });
    const timer = setTimeout(() => void ownChange(commit()), UNDO_TIME);
    waiting.set(removal, () => void ownChange(commit()));
  };
  /** Sends what waits, of one item or series or altogether. */
  const flush = (rootId?: string) => {
    for (const [removal, commit] of [...waiting]) if (rootId === undefined || removal.rootId === rootId) commit();
  };
  const leave = () => flush();
  onMount(() => {
    window.addEventListener("pagehide", leave);
    const forget = onOwnChangesNeeded(flush);
    onCleanup(() => {
      forget();
      window.removeEventListener("pagehide", leave);
      flush();
    });
  });
  return {
    start,
    flush,
    isHidden: (item: CalendarItem) => hiding().some((removal) => removal.takes(item)),
    isAny: () => hiding().length > 0,
  };
};
