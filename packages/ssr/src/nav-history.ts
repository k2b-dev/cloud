import type { EnhancedNavigateOptions, PopStateNavigationEvent, ScrollSnapshot } from "./nav";
import { cancelIntent, cancelPreparation, type NavigationIntent, startIntent } from "./nav-intent";

const SCROLL_PRESERVE_SELECTOR = "[data-scroll-preserve]";

/**
 * How refreshCurrentPath() ended: `refreshed` in place; `deferred` because unsaved work would be lost or could move into
 * another record (nav refreshes again by itself once the work no longer stands in the way); `loaded` for a document
 * load, a swap to another page after a redirect, or a newer navigation that took over.
 */
export type RefreshOutcome = "refreshed" | "deferred" | "loaded";

/** Where an installed page swap keeps its per-document state (see nav-swap.ts). */
export const swapKey = Symbol.for("@k2b/ssr/nav-swap");

type SharedSwap = typeof globalThis & {
  [swapKey]?: {
    active?: AbortController;
    started: number;
    ownsEntry?: () => boolean;
    decide?: (event: PopStateEvent) => "page" | "nav";
    stopRestore?: () => void;
    deferScrollRestore?: (event: PopStateEvent) => () => void;
    /** The departing scroll a history helper captured before the island changed the page, for the next push. */
    departure?: ScrollSnapshot;
    refresh?: () => Promise<RefreshOutcome> | undefined;
    deferred?: { stop: () => void };
  };
};

/** Any newer navigation wins over a pending page swap and a pending reload scroll replay. Without an installed swap this does nothing. */
export const cancelPageSwap = (): void => {
  const shared: SharedSwap = globalThis;
  shared[swapKey]?.stopRestore?.();
  shared[swapKey]?.active?.abort();
  // A refresh waiting for unsaved work must not start after the person went on.
  shared[swapKey]?.deferred?.stop();
};

/**
 * Returns a check that turns true once a page swap starts after this call: that swap is the newer navigation, so
 * deferred work of this one must not change history. Without an installed swap the check stays false.
 */
export const swapOvertakes = (): (() => boolean) => {
  const shared: SharedSwap = globalThis;
  const swap = shared[swapKey];
  const started = swap?.started;
  return () => swap !== undefined && swap.started !== started;
};

type ViewTransitionDocument = Document & {
  startViewTransition?: (callback: () => void | Promise<void>) => { ready?: Promise<unknown>; skipTransition?: () => void } | undefined;
};

/**
 * Longest a transition may hold back its navigation's update, measured from the start. A browser that takes longer to
 * capture the old state, as WebKit does on a busy device, skips the transition, and the update runs without it.
 */
export const VIEW_TRANSITION_UPDATE_BUDGET_MS = 200;

/**
 * Returns the current URL path + query, without the hash.
 */
export const currentPathWithQuery = (): string => {
  const url = new URL(window.location.href);
  return `${url.pathname}${url.search}`;
};

/**
 * Shows the current page again from the server. With an installed page swap and the page in its scope, this is a soft
 * refresh: the column updates in place and keeps scroll, focus, open dialogs and unsaved input. Otherwise it is a full
 * reload of the current document. The promise settles once the page shows the server's state, or the
 * document load started, with how it ended.
 */
export const refreshCurrentPath = (): Promise<RefreshOutcome> => {
  const shared: SharedSwap = globalThis;
  const soft = shared[swapKey]?.refresh?.();
  if (soft) return soft;
  cancelIntent();
  cancelPageSwap();
  // Reload the same entry even with a fragment. Assigning the path can just move the anchor
  // or start a cross-document view transition while the current document is still updating.
  window.location.reload();
  return Promise.resolve("loaded");
};

/**
 * Navigates with a full document navigation.
 */
export const navigateTo = (href: string): void => {
  cancelIntent();
  cancelPageSwap();
  window.location.assign(href);
};

/** A menu in a portal can live outside the shell that opened it. */
export const captureEnabled = (link?: Element) =>
  (link?.closest("[data-nav-transition]") ?? document.querySelector("[data-nav-shell][data-nav-transition]"))?.getAttribute(
    "data-nav-transition",
  ) !== "none";

export const startViewTransition = (callback: () => void | Promise<void>): void => {
  const doc = document as ViewTransitionDocument;
  // Reduced motion shows no transition, and capturing the old state for none would still delay the navigation.
  if (!doc.startViewTransition || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    void callback();
    return;
  }
  let updated = false;
  let budget: ReturnType<typeof setTimeout> | undefined;
  // A newer navigation skips this transition, and `ready` then rejects with an AbortError nobody waits for. The
  // navigation itself still runs; its own errors reject `updateCallbackDone`, which stays unobserved here.
  const transition = doc.startViewTransition(() => {
    updated = true;
    clearTimeout(budget);
    return callback();
  });
  void transition?.ready?.catch(() => {});
  // An animation never delays its navigation noticeably: skipping still runs the update, only without the animation.
  budget = setTimeout(() => {
    if (!updated) transition?.skipTransition?.();
  }, VIEW_TRANSITION_UPDATE_BUDGET_MS);
};

const restoreRegionScroll = (snapshot: ScrollSnapshot): void => {
  for (const region of snapshot.regions) {
    const selector = `[data-scroll-preserve="${CSS.escape(region.key)}"]`;
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) continue;
    el.scrollLeft = region.x;
    el.scrollTop = region.y;
  }
};

/**
 * Captures window scroll and keyed `[data-scroll-preserve]` regions.
 */
export const captureScroll = (selector = SCROLL_PRESERVE_SELECTOR): ScrollSnapshot => ({
  window: { x: window.scrollX, y: window.scrollY },
  regions: Array.from(document.querySelectorAll<HTMLElement>(selector))
    .map((el) => ({
      key: el.dataset.scrollPreserve ?? "",
      x: el.scrollLeft,
      y: el.scrollTop,
    }))
    .filter((region) => region.key.length > 0),
});

/**
 * Restores a captured scroll snapshot.
 */
export const restoreScroll = (snapshot: ScrollSnapshot, options: { window?: boolean } = {}): void => {
  restoreRegionScroll(snapshot);
  if (options.window === false) return;
  window.scrollTo(snapshot.window.x, snapshot.window.y);
};

/**
 * Subscribes to browser Back/Forward within the shown page when page swaps are installed.
 *
 * The application remains responsible for reconciling its island state with
 * the URL. This helper intentionally does not perform route matching.
 */
export const listenPopState = (handler: (navigation: PopStateNavigationEvent) => void): (() => void) => {
  const listener = (event: PopStateEvent) => {
    const shared: SharedSwap = globalThis;
    if (shared[swapKey]?.decide?.(event) === "nav") return;
    handler({
      event,
      beginNavigation: () => startIntent({ fromHistory: true }),
      url: new URL(window.location.href),
      state: event.state,
      deferScrollRestore: () => shared[swapKey]?.deferScrollRestore?.(event) ?? (() => {}),
    });
  };

  window.addEventListener("popstate", listener);
  return () => window.removeEventListener("popstate", listener);
};

export const resolveNavigationUrl = (href: string): URL => new URL(href, document.baseURI || window.location.href);

/** For a query whose source the island changes itself. Finish when that source is shown or the change fails. */
export function beginNavigation(): NavigationIntent {
  cancelPreparation();
  cancelPageSwap();
  return startIntent();
}

// Back and Forward move history before the next column loads. The departing islands can still receive
// a scroll, a debounced query or a response until the swap disposes them.
const ownsEntry = (): boolean => {
  const shared: SharedSwap = globalThis;
  return shared[swapKey]?.ownsEntry?.() ?? true;
};

export const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && [Object.prototype, null].includes(Object.getPrototypeOf(value));

/** Merge plain data into the shown page's entry without navigating. Leave another page's entry untouched. */
export function savePageState(fields: Record<string, unknown>): void {
  if (!ownsEntry()) return;
  const state: unknown = window.history.state;
  if (state != null && !plain(state)) return;
  window.history.replaceState({ ...state, ...fields }, "");
}

/** Reflect already applied search or filter state. This is not a new navigation and cannot change pages. */
export function replaceUrl(href: string | URL): void {
  if (!ownsEntry()) return;
  const current = new URL(window.location.href);
  const target = new URL(href, current);
  if (target.origin !== current.origin || target.pathname !== current.pathname || target.username || target.password) {
    throw new TypeError("replaceUrl only changes the query and fragment of the current page");
  }
  if (target.href !== current.href) window.history.replaceState(window.history.state, "", target.href);
}

/**
 * Updates browser history without a document reload.
 *
 * Use this after the current island has already updated its UI or when it is
 * intentionally preserving the current DOM. It does not match routes, load
 * data, or re-render server pages.
 */
export const navigate = (href: string, options: EnhancedNavigateOptions = {}): void => {
  cancelIntent();
  cancelPageSwap();
  commitHistory(href, options);
};

export const commitHistory = (href: string, options: EnhancedNavigateOptions): void => {
  const overtaken = swapOvertakes();
  const url = resolveNavigationUrl(href);
  if (url.origin !== window.location.origin) {
    documentNavigate(url.href, { replace: options.replace });
    return;
  }

  const scroll = options.scroll ?? "top";
  const snapshot = scroll === "manual" ? null : (options.scrollSnapshot ?? captureScroll());
  const target = `${url.pathname}${url.search}${url.hash}`;

  const commit = () => {
    // A view transition defers this commit; a swap started meanwhile is the newer navigation.
    if (overtaken()) return;
    const hasExplicitState = Object.prototype.hasOwnProperty.call(options, "state");
    const state = hasExplicitState ? options.state : options.replace ? window.history.state : null;

    if (options.replace) window.history.replaceState(state, "", target);
    else {
      const shared: SharedSwap = globalThis;
      const swap = shared[swapKey];
      // Manual scrolling only skips the arrival scroll; a supplied snapshot still records the departure.
      const departure = options.scrollSnapshot ?? snapshot;
      if (swap && departure) swap.departure = departure;
      try {
        window.history.pushState(state, "", target);
      } finally {
        if (swap) swap.departure = undefined;
      }
    }

    if (!snapshot) return;
    restoreRegionScroll(snapshot);
    if (scroll === "preserve") {
      window.scrollTo(snapshot.window.x, snapshot.window.y);
      return;
    }
    window.scrollTo(0, 0);
  };

  if (!(options.viewTransition ?? captureEnabled())) {
    commit();
    return;
  }
  const intent = startIntent();
  startViewTransition(() => {
    try {
      if (!intent.signal.aborted) commit();
    } finally {
      intent.finish();
    }
  });
};

export const documentNavigate = (href: string, options: { replace?: boolean } = {}): void => {
  cancelIntent();
  cancelPageSwap();
  if (options.replace) window.location.replace(href);
  else window.location.assign(href);
};
