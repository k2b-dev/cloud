import type { ShowToast } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount } from "solid-js";
import type { CalendarItem } from "@/contracts";
import type { useSpaceMessages } from "../../messages";

/** How long Undo stands. The entry is deleted only after that, because the server cannot bring one back. */
const UNDO_TIME = 6000;

/**
 * Deletes an entry with Undo. It leaves the calendar at once, and the server hears of it when Undo has gone, or when the
 * person leaves the page before that.
 */
export const createRemovals = (params: {
  t: ReturnType<typeof useSpaceMessages>;
  toast: ShowToast;
  remove: (itemId: string) => Promise<void>;
  /** The entry is gone for good, or a refusal brought it back. */
  settled: () => Promise<void>;
}) => {
  const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
  const waiting = new Map<string, () => void>();
  const show = (id: string) => setHidden((current) => new Set([...current].filter((other) => other !== id)));

  const start = (item: CalendarItem) => {
    const { id } = item;
    if (waiting.has(id)) return;
    setHidden((current) => new Set(current).add(id));
    const commit = async () => {
      if (!waiting.delete(id)) return;
      clearTimeout(timer);
      params.toast.dismiss(toast);
      try {
        await params.remove(id);
        await params.settled();
      } catch (error) {
        params.toast(error instanceof Error ? error.message : params.t.deleteItemFailed, { status: "bad", retry: () => start(item) });
      }
      show(id);
    };
    const toast = params.toast(params.t.itemDeleted, {
      status: "ok",
      keep: true,
      undo: () => {
        clearTimeout(timer);
        if (waiting.delete(id)) show(id);
      },
    });
    const timer = setTimeout(() => void commit(), UNDO_TIME);
    waiting.set(id, () => void commit());
  };
  const flush = () => {
    for (const commit of [...waiting.values()]) commit();
  };
  onMount(() => {
    window.addEventListener("pagehide", flush);
    onCleanup(() => {
      window.removeEventListener("pagehide", flush);
      flush();
    });
  });
  return { start, hidden };
};
