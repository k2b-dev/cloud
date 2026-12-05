import type { ShowToast } from "@k2b/ui/v2";
import { onCleanup } from "solid-js";

/** The toast rail shows at most three toasts; older ones are closed as new ones arrive. */
const LIVE_TOASTS = 3;

export type RetryToast = (message: string, retry: () => unknown, options?: RetryToastOptions) => void;
export type RetryToastOptions = {
  /** Keeps the toast until it is closed; use it when Retry carries input that would otherwise be lost. */
  keep?: boolean;
};

/**
 * Creates the error toasts with "Try again" for one component, in the page's v2 toast; call it while the component is
 * set up. A toast closes when its Retry starts, so a second failure shows a fresh one. Every toast closes with the
 * component, and a failure that arrives after it is gone shows none, so a Retry never runs against a view that no
 * longer exists.
 */
export const createRetryToasts = (toast: ShowToast): RetryToast => {
  const notices = new Set<string>();
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    for (const id of notices) toast.dismiss(id);
    notices.clear();
  });
  return (message, retry, options) => {
    if (disposed) return;
    const id = toast(message, {
      status: "bad",
      keep: options?.keep,
      retry: () => {
        notices.delete(id);
        return retry();
      },
    });
    notices.add(id);
    // Only the newest toasts can still be open; keeping the rest would grow with every failure.
    for (const older of notices) {
      if (notices.size <= LIVE_TOASTS) break;
      toast.dismiss(older);
      notices.delete(older);
    }
  };
};
