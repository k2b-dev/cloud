import { type Accessor, createEffect, onCleanup } from "solid-js";

/** A user-initiated change inside an island. Refreshes and prefetches don't own the address. */
export type NavigationIntent = {
  /** Aborted when a different link, navigation, traversal or full page takes over. */
  readonly signal: AbortSignal;
  /** Release the pending indication after the island has committed or reported a failure. */
  finish(): void;
  /** Give up the change without committing it. */
  cancel(): void;
};

// Independently bundled islands in this document must agree on which intent owns history.
const key = Symbol.for("@k2b/ssr/nav-intent");
const progress = Symbol.for("@k2b/ssr/nav-progress");
const preparation = Symbol.for("@k2b/ssr/nav-preparation");
type Owner = Document & { [key]?: NavigationIntent & { traverse(): void }; [progress]?: number; [preparation]?: AbortController };

/** An overlay may need to pop its own entry. Only a new explicit action can interrupt that wait. */
export function prepareIntent(): AbortController {
  const owner: Owner = document;
  owner[preparation]?.abort();
  const controller = new AbortController();
  owner[preparation] = controller;
  // Closing a sheet can take a full traversal. Show progress from the click,
  // but leave this entry's Back to the sheet until it has finished closing.
  const end = indicate(owner);
  const stop = () => controller.abort();
  const options = { capture: true, signal: controller.signal };
  window.addEventListener("pagehide", stop, options);
  document.addEventListener("click", stop, options);
  controller.signal.addEventListener(
    "abort",
    () => {
      end();
      if (owner[preparation] === controller) delete owner[preparation];
    },
    { once: true },
  );
  return controller;
}

export function cancelPreparation() {
  const owner: Owner = document;
  owner[preparation]?.abort();
}

function indicate(owner: Owner) {
  owner[progress] = (owner[progress] ?? 0) + 1;
  if (owner[progress] === 1) owner.documentElement.setAttribute("data-nav-pending", "");
  return () => {
    const remaining = (owner[progress] ?? 1) - 1;
    if (remaining > 0) {
      owner[progress] = remaining;
      return;
    }
    delete owner[progress];
    owner.documentElement.removeAttribute("data-nav-pending");
  };
}

/**
 * Show user navigation already coordinated by the island, such as a filter and an independent
 * detail pane. Pass only their explicit pending state, never a query's background refresh.
 */
export function trackNavigation(pending: Accessor<boolean>): void {
  createEffect(() => {
    if (pending()) onCleanup(indicate(document));
  });
}

export const hasIntent = (): boolean => {
  const owner: Owner = document;
  return owner[progress] !== undefined;
};

export const cancelIntent = (traversal = false) => {
  cancelPreparation();
  const owner: Owner = document;
  if (traversal) owner[key]?.traverse();
  else owner[key]?.cancel();
};

export function startIntent(options?: { fromHistory: true; onLeave?: () => void }): NavigationIntent {
  const owner: Owner = document;
  const previous = owner[key];
  const controller = new AbortController();
  const end = indicate(owner);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    end();
    window.removeEventListener("pagehide", cancel);
    window.removeEventListener("popstate", traverse, true);
    if (owner[key] !== intent) return;
    delete owner[key];
  };
  const cancel = () => {
    finish();
    controller.abort();
  };
  const traverse = () => {
    options?.onLeave?.();
    cancel();
  };
  const intent = { signal: controller.signal, finish, cancel, traverse };
  owner[key] = intent;
  window.addEventListener("pagehide", cancel);
  window.addEventListener("popstate", traverse, true);
  // An abort listener may start a third navigation. Install this one before notifying the old owner.
  // Chromium can call a window popstate listener before a later capture listener.
  // An arriving query still leaves the previous entry, even at the same address.
  if (options?.fromHistory) previous?.traverse();
  else previous?.cancel();
  return intent;
}
