import {
  disposeIslands,
  islandsPending,
  mountedProps,
  mountIslands,
  onIslandMount,
  registered,
  restoreHeading,
  serverProps,
} from "./mount";
import type { ScrollSnapshot } from "./nav";
import { captureScroll, documentNavigate, type RefreshOutcome, restoreScroll, swapKey } from "./nav-history";
import { cancelIntent, hasIntent } from "./nav-intent";
import { installPrefetch, islandOwnsLink, type LoadedPage, loadPage, type Prefetcher, readCookie } from "./nav-prefetch";
import { allowsLeave, carriedPass, guardedIslands, holdsUnsavedInput, unsavedIslands } from "./nav-veto";
import { PROPS_COMMENT } from "./props-comment";
import { composingField, composingIn, focusTypedField, swapField, typedField } from "./typed-fields";

type SwapState = {
  document: Document;
  uninstall: () => void;
  announcer: HTMLElement;
  timeout?: number;
  active?: AbortController;
  native?: { event: Event; controller?: AbortController };
  token: string;
  counter: number;
  /** Counts started swaps, so deferred history work of an older navigation can tell it was overtaken. */
  started: number;
  currentPage: string;
  currentEntry: Entry;
  /** Traversal moves history before the DOM, so its scroll still belongs to the shown entry. */
  shown: Entry;
  stopRestore: () => void;
  deferScrollRestore: (event: PopStateEvent) => () => void;
  /** The arriving entry still shows the departing island DOM until its asynchronous owner commits. */
  pendingScroll?: { snapshot: ScrollSnapshot };
  scroll: Map<string, ScrollSnapshot>;
  /** Counts pushes and URL-changing replaces through the wrapper: either supersedes a pending traversal for good. */
  moves: number;
  /** Counts every wrapper write, including same-URL replaces that must not run inside leave checks. */
  writes: number;
  decide: (event: PopStateEvent) => "page" | "nav";
  departure?: ScrollSnapshot;
  /** Where the kept head's relative links resolved: history commits move the document URL, not its loaded head. */
  headBase: string;
  fragment?: { event: MouseEvent; href: string };
  /** A vetoed traversal on its way back to the entry of `page`, the page shown at the veto. */
  rollback?: { page: string; position: number; key?: string; restored: () => void };
  prefetch?: Prefetcher;
  /** refreshCurrentPath(): shows the current page again from the server in place, or undefined outside the scope. */
  refresh: () => Promise<RefreshOutcome> | undefined;
  /** A deferred soft refresh waiting for the person's work to end. */
  deferred?: { stop: () => void };
  generationCookie?: string;
};
const documentKey = Symbol.for("@k2b/ssr/nav-document");
const shared: typeof globalThis & {
  [swapKey]?: SwapState;
  [documentKey]?: WeakMap<Document, { scroll: Map<string, ScrollSnapshot> }>;
} = globalThis;
const markerKey = "@k2b/ssr/nav";
const scrollKey = "@k2b/ssr/nav:scroll";
// Chromium and Firefox keep at most 50 session history entries.
const scrollLimit = 50;
/** WebKit throws a SecurityError past its history write budget; Chromium drops the write (HistoryLimitError). */
class HistoryLimitError extends Error {
  constructor() {
    super("The browser did not apply a history write; it limits how often a page may write history.");
  }
}
const historyLimited = (error: unknown): boolean =>
  error instanceof HistoryLimitError || (error instanceof DOMException && error.name === "SecurityError");
const loadDocument = (href: string, options: { replace?: boolean }): void => {
  try {
    documentNavigate(href, options);
  } catch (error) {
    // A browser can reject navigation itself (for example an invalid URL); the API still never rejects.
    console.error("[@k2b/ssr/nav] Document navigation failed.", error);
  }
};
// A target that differs from the current URL only by its hash must still load: assign() or replace() would only scroll.
const recover = (href: string, replace: boolean): void => {
  try {
    const url = new URL(href);
    const here = new URL(window.location.href);
    if (url.origin !== here.origin || url.pathname !== here.pathname || url.search !== here.search || !href.includes("#")) {
      loadDocument(href, { replace });
      return;
    }
    if (url.href !== here.href) {
      try {
        if (replace) window.history.replaceState(window.history.state, "", url.href);
        else window.history.pushState(window.history.state, "", url.href);
      } catch {
        // Past the browser's history budget the hash stays behind; the page itself still loads.
      }
    }
    window.location.reload();
  } catch (error) {
    // History and reload can also be refused by the browser; the API still never rejects.
    console.error("[@k2b/ssr/nav] Document navigation failed.", error);
  }
};
type Entry = { page?: string; position: number; scroll?: ScrollSnapshot };
type Marker = Entry & { page: string };
/** `key` is the Navigation API entry key: it tells entries apart even when neither carries a marker. */
type Traversal = { href: string; entry: Entry; key?: string; moves: number };
const historyKey = Symbol.for("@k2b/ssr/nav-history");
type HistoryWrites = { push: History["pushState"]; replace: History["replaceState"] };
const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const point = (value: unknown): value is { x: number; y: number } =>
  plain(value) && typeof value.x === "number" && Number.isFinite(value.x) && typeof value.y === "number" && Number.isFinite(value.y);
const scrollSnapshot = (value: unknown): value is ScrollSnapshot =>
  plain(value) &&
  point(value.window) &&
  Array.isArray(value.regions) &&
  value.regions.every((region: unknown) => plain(region) && typeof region.key === "string" && region.key.length > 0 && point(region));
const marker = (value: unknown): Marker | undefined => {
  if (!plain(value)) return;
  const entry = value[markerKey];
  if (
    plain(entry) &&
    typeof entry.page === "string" &&
    entry.page.length > 0 &&
    typeof entry.position === "number" &&
    Number.isSafeInteger(entry.position) &&
    entry.position >= 0 &&
    (entry.scroll === undefined || scrollSnapshot(entry.scroll))
  )
    return { page: entry.page, position: entry.position, ...(entry.scroll ? { scroll: entry.scroll } : {}) };
};
const mergeMarker = (value: unknown, entry: Marker): unknown =>
  value == null ? { [markerKey]: entry } : plain(value) ? { ...value, [markerKey]: entry } : value;
const basePosition = (): number => window.navigation?.currentEntry?.index ?? window.history.length - 1;
const entryKey = (entry: Entry): string => `${entry.page}:${entry.position}`;
const remember = (state: SwapState, entry: Entry, snapshot: ScrollSnapshot): void => {
  if (entry.page === undefined) return;
  const key = entryKey(entry);
  state.scroll.delete(key);
  state.scroll.set(key, snapshot);
  if (state.scroll.size > scrollLimit) state.scroll.delete(state.scroll.keys().next().value!);
};
const loadScroll = (): Map<string, ScrollSnapshot> => {
  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem(scrollKey) ?? "null");
    if (Array.isArray(stored))
      return new Map(
        stored
          .filter(
            (item): item is [string, ScrollSnapshot] =>
              Array.isArray(item) && item.length === 2 && typeof item[0] === "string" && scrollSnapshot(item[1]),
          )
          .slice(-scrollLimit),
      );
  } catch {
    // Storage can be disabled or contain malformed data; navigation must still work.
  }
  return new Map();
};
const savedScroll = (state: SwapState, entry: Entry): ScrollSnapshot | undefined => state.scroll.get(entryKey(entry)) ?? entry.scroll;
const newPage = (state: SwapState): string => `${state.token}:${++state.counter}`;
const currentEntry = (state: SwapState): Entry => marker(window.history.state) ?? state.currentEntry;
// Islands and dialogs own every entry of the shown page, including traversals hidden from nav. An entry of another
// page means a cross-page traversal has not committed, so the DOM still shows the tracked entry.
const shownEntry = (state: SwapState, current: Entry | undefined = marker(window.history.state)): Entry =>
  current?.page === state.currentPage ? current : state.shown;
// Until an asynchronous owner commits, the still-visible DOM cannot supply the arriving entry's scroll.
const captureShownScroll = (state: SwapState, snapshot = captureScroll()): ScrollSnapshot => state.pendingScroll?.snapshot ?? snapshot;
const persistScroll = (writes: HistoryWrites, entry: Marker, snapshot: ScrollSnapshot): void => {
  if (JSON.stringify(entry.scroll) === JSON.stringify(snapshot)) return;
  try {
    writes.replace.call(window.history, mergeMarker(window.history.state, { ...entry, scroll: snapshot }), "");
  } catch {
    // A scroll snapshot must never prevent the caller's own history write.
  }
};
const patchHistory = (): HistoryWrites => {
  const history: History & { [historyKey]?: HistoryWrites } = window.history;
  if (history[historyKey]) return history[historyKey];
  const writes = { push: history.pushState, replace: history.replaceState };
  Object.defineProperty(history, historyKey, { value: writes });
  history.pushState = (value: unknown, ...args: [unused: string, url?: string | URL | null]) => {
    const state = shared[swapKey];
    if (!state || state.document !== document) return writes.push.call(history, value, ...args);
    state.writes++;
    // An island moved to another entry: a refresh waiting for unsaved work belongs to the one it left.
    state.deferred?.stop();
    const departing = currentEntry(state);
    // The island may already show shorter content; a helper's earlier capture is the departing position.
    const snapshot = captureShownScroll(state, state.departure);
    state.stopRestore();
    const shown = shownEntry(state);
    // One history write per navigation: browsers rate-limit them. The departing scroll lives in the in-memory map,
    // which pagehide mirrors to sessionStorage.
    const entry = { page: state.currentPage, position: departing.position + 1 };
    writes.push.call(history, mergeMarker(value, entry), ...args);
    state.moves++;
    remember(state, shown, snapshot);
    state.pendingScroll = undefined;
    state.currentEntry = entry;
    state.shown = entry;
  };
  history.replaceState = (value: unknown, ...args: [unused: string, url?: string | URL | null]) => {
    const state = shared[swapKey];
    if (!state || state.document !== document) return writes.replace.call(history, value, ...args);
    state.writes++;
    const stored = marker(history.state);
    const [, url] = args;
    let moves = false;
    try {
      // History treats a missing, null, or empty URL as the current one.
      moves = url != null && url !== "" && new URL(url, document.baseURI).href !== window.location.href;
    } catch {
      // The original call rejects an invalid URL below.
    }
    // A new URL supersedes a pending traversal, which then never commits: the shown page owns the entry.
    const live = state.active !== undefined && !state.active.signal.aborted && !moves;
    // During rollback history still stands on a foreign entry: a same-URL replace must not claim it for the shown page.
    const rolling = state.rollback?.page === state.currentPage && !moves;
    // A loading swap also keeps the entry's page so a traversal can commit; unmarked entries stay unmarked.
    // Otherwise the shown page wrote it, also over the marker of a traversal that a newer navigation cancelled.
    const page = live || rolling ? stored?.page : state.currentPage;
    // A new address is a navigation: a refresh waiting for unsaved work belongs to the one it left.
    if (moves) state.deferred?.stop();
    if (page === undefined) {
      writes.replace.call(history, value, ...args);
      if (moves) state.moves++;
      return;
    }
    const entry = { ...(stored?.page === page ? stored : {}), page, position: stored?.position ?? state.currentEntry.position };
    writes.replace.call(history, mergeMarker(value, entry), ...args);
    if (moves) {
      state.moves++;
      state.stopRestore();
      state.pendingScroll = undefined;
    }
    // rollback() already restored these trackers to the shown entry, while history has not reached it yet.
    if (rolling) return;
    state.currentEntry = entry;
    if (!live || entryKey(entry) === entryKey(state.shown)) state.shown = entry;
  };
  return writes;
};
// Entry identity, not its state: a replace during the fetch, even one that drops the marker, keeps the same entry.
const stillCurrent = (state: SwapState, traversal: Traversal): boolean =>
  window.location.href === traversal.href && window.navigation?.currentEntry?.key === traversal.key && state.moves === traversal.moves;
const abort = (state: SwapState): void => {
  state.stopRestore();
  state.active?.abort();
  state.active = undefined;
  // An aborted swap may still wait for a module that cannot be cancelled; the page is no longer changing.
  state.document.querySelector("[data-nav-shell]")?.removeAttribute("data-nav-pending");
};
const shellContext = (doc: Document) => {
  const shells = doc.querySelectorAll<HTMLElement>("[data-nav-shell]");
  if (shells.length !== 1) return;
  const shell = shells[0]!;
  const roots = shell.querySelectorAll<HTMLElement>("[data-nav-root]");
  const scope = shell.getAttribute("data-nav-scope");
  if (roots.length !== 1 || !scope?.startsWith("/")) return;
  return { shell, root: roots[0]!, scope, excluded: shell.getAttribute("data-nav-exclude") };
};
const under = (path: string, prefix: string) => path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
const inScope = (url: URL, { scope, excluded }: { scope: string; excluded: string | null }): boolean =>
  url.origin === window.location.origin &&
  under(url.pathname, scope) &&
  !excluded?.split(/\s+/).some((prefix) => prefix.startsWith("/") && under(url.pathname, prefix));
const hashJump = (url: URL): boolean =>
  url.origin === window.location.origin &&
  url.pathname === window.location.pathname &&
  url.search === window.location.search &&
  // `href="#"` has an empty hash but still jumps natively.
  (url.hash !== "" || url.href.endsWith("#"));
const sameTabAnchor = (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  // The composed path reaches an anchor inside a shadow root, where event.target is the host.
  const anchor = event.composedPath().find((node) => node instanceof HTMLAnchorElement && node.hasAttribute("href"));
  if (!(anchor instanceof HTMLAnchorElement) || anchor.hasAttribute("download")) return;
  // An explicit target="" means this tab even under <base target>; reserved names are case-insensitive.
  const target = (
    anchor.hasAttribute("target") ? anchor.getAttribute("target") : document.querySelector("base[target]")?.getAttribute("target")
  )
    ?.trim()
    .toLowerCase();
  if (target && !["_self", "_top", "_parent"].includes(target)) return;
  return { anchor, target };
};
/** The base URL of a parsed page: its own <base href>, resolved against the response URL, as the browser would. */
const baseOf = (doc: Document, url: URL): string => new URL(doc.querySelector("base[href]")?.getAttribute("href") ?? url.href, url).href;
/** A fetched page keeps the current head, so its <base> must already match, also where it resolves to. */
const baseElement = (doc: Document): string =>
  JSON.stringify([doc.querySelector("base[href]")?.getAttribute("href"), doc.querySelector("base[target]")?.getAttribute("target")]);
const compatibleBase = (fetched: Document, url: URL): boolean =>
  baseElement(fetched) === baseElement(document) && (!fetched.querySelector("base[href]") || baseOf(fetched, url) === document.baseURI);
/** The kept head's cascade: stylesheet URLs in order, with their media. */
const stylesheets = (doc: Document, base: string): string =>
  JSON.stringify(
    [...doc.querySelectorAll('head link[rel~="stylesheet"]')].map((link) => [
      new URL(link.getAttribute("href") ?? "", base).href,
      link.getAttribute("media"),
    ]),
  );
/** The kept head still describes the page for sharing and search: take the fetched page's description. */
const syncDescription = (fetched: Document): void => {
  const arriving = fetched.querySelector('head meta[name="description"]');
  const kept = document.querySelector('head meta[name="description"]');
  if (!arriving) kept?.remove();
  else if (kept) kept.setAttribute("content", arriving.getAttribute("content") ?? "");
  else document.head.append(document.importNode(arriving));
};
const wrappers = (root: HTMLElement): HTMLElement[] => [
  ...(root.matches("solid-island,solid-client") ? [root] : []),
  ...root.querySelectorAll<HTMLElement>("solid-island,solid-client"),
];
const assetPrefix = (doc: Document): string | null | undefined =>
  doc.querySelector("script[data-ssr-assets]")?.getAttribute("data-ssr-assets");
/** Lets the browser fetch the shared modules a fetched page's loader lists, before the entries import them. */
const preloadModules = (fetched: Document): void => {
  const prefix = assetPrefix(fetched);
  if (!prefix || prefix !== assetPrefix(document)) return;
  const names = fetched.querySelector("script[data-ssr-assets]")?.getAttribute("data-ssr-preload")?.split(/\s+/).filter(Boolean) ?? [];
  const known = new Set([...document.querySelectorAll<HTMLLinkElement>('link[rel~="modulepreload"]')].map((link) => link.href));
  for (const name of names) {
    const href = new URL(`${prefix}/${name}`, document.baseURI).href;
    if (known.has(href)) continue;
    known.add(href);
    const link = document.createElement("link");
    link.rel = "modulepreload";
    link.href = href;
    document.head.append(link);
  }
};

/**
 * Why a swap gave up and loaded the document instead. Stable codes for diagnostics:
 * - `network`: the request or its body failed;
 * - `timeout`: the page and its island modules were not ready within `installPageSwap({ timeout })`;
 * - `status`: the response was not 200 (`status` names it);
 * - `content-type`: the response was not HTML;
 * - `redirect`: the final URL left the scope, or a Back/Forward target answered from another URL;
 * - `shell`: the fetched page declared another shell signature or scope;
 * - `assets`: the fetched page loads its islands from another asset version;
 * - `head`: the fetched head differs from the kept one (base, stylesheets, language or direction);
 * - `module`: an island module of the fetched column failed to load;
 * - `commit`: the column could not be replaced, or a cleanup took it away;
 * - `history`: history moved under the swap or its rollback, so only a document load matches the URL;
 * - `history-limit`: the browser refused or dropped the swap's history write, because the page wrote history too
 *   often (WebKit allows 100 writes per 10 seconds);
 * - `session`: the fetched page names another session generation than the browser's generation cookie now holds;
 * - `error`: any other unexpected failure.
 */
export type SwapFallbackReason =
  | "network"
  | "timeout"
  | "status"
  | "content-type"
  | "redirect"
  | "shell"
  | "assets"
  | "head"
  | "module"
  | "commit"
  | "history"
  | "history-limit"
  | "session"
  | "error";
/** `detail` of the `ssr:nav-fallback` window event. `url` is the requested URL: hosts must strip it before reporting. */
export type SwapFallbackDetail = { reason: SwapFallbackReason; url: string; status?: number };
/** Tells hosts right before the document load that a swap fell back, so they can count it. */
const reportFallback = (reason: SwapFallbackReason, url: string, status?: number): void => {
  window.dispatchEvent(
    new CustomEvent<SwapFallbackDetail>("ssr:nav-fallback", { detail: { reason, url, ...(status === undefined ? {} : { status }) } }),
  );
};

export type PageSwapOptions = {
  /**
   * Milliseconds a swap may take to fetch the page and load its island modules. After that it loads the document
   * instead, so a hanging request never leaves the old page pending. Unset: no limit.
   */
  timeout?: number;
  /**
   * The cookie that holds the browser's session generation. The server gives it a new value with every session
   * change and names the generation each page was rendered under in its `Nav-Generation` header. Every swap then
   * commits only while both are equal (both missing counts as equal: no session changed); otherwise it loads the
   * document once.
   */
  generationCookie?: string;
  /**
   * Starts a swappable link's request when it is pressed (mouse, pen or touch), so the click does not wait the press
   * duration for the server. Only the click of that press uses the answer, and only while the generation cookie holds
   * the generation the answer names. Needs `generationCookie`; off by default.
   */
  prefetch?: boolean;
};

/**
 * Install opt-in server HTML page swaps before islands add raw popstate listeners.
 * listenPopState is safe in either order. Repeated calls share the first installation and its cleanup.
 */
export function installPageSwap(options: PageSwapOptions = {}): () => void {
  if (typeof window === "undefined") return () => {};
  if (shared[swapKey]?.document === document) return shared[swapKey].uninstall;
  shared[swapKey]?.uninstall();
  shared[documentKey] ??= new WeakMap();
  let holder = shared[documentKey].get(document);
  const firstInstall = !holder;
  if (!holder) {
    holder = { scroll: loadScroll() };
    shared[documentKey].set(document, holder);
  }
  const announcer = document.createElement("div");
  announcer.setAttribute("data-nav-announcer", "");
  announcer.setAttribute("role", "status");
  announcer.setAttribute("aria-live", "polite");
  announcer.setAttribute("aria-atomic", "true");
  announcer.setAttribute(
    "style",
    "position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap",
  );
  const timing = window.performance.getEntriesByType("navigation")[0];
  const navigation = window.navigation;
  const writes = patchHistory();
  const initial = marker(window.history.state);
  const scrollRestoration = window.history.scrollRestoration;
  window.history.scrollRestoration = "manual";
  let stopWaiting: (() => void) | undefined;
  const inputs = ["wheel", "touchstart", "keydown", "pointerdown"];
  let retry = 0;
  let restoreEpoch = 0;
  const restorations = new WeakMap<PopStateEvent, () => () => void>();
  // Any newer navigation or user scroll ends pending restoration work.
  const stopRestore = (): void => {
    restoreEpoch++;
    if (retry) cancelAnimationFrame(retry);
    retry = 0;
    if (!stopWaiting) return;
    stopWaiting();
    stopWaiting = undefined;
  };
  // Changing the window's wheel listeners during each traversal stalls two frames in WebKit.
  // Keep the passive listeners for this installation, but cancel only a pending replay.
  const onInput = (): void => {
    if (stopWaiting) stopRestore();
  };
  const state: SwapState = {
    document,
    announcer,
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
    // Only tells this document's entries apart from a reloaded one's; crypto.randomUUID needs a secure context.
    token: Math.random().toString(36).slice(2),
    counter: 0,
    started: 0,
    // A reload keeps the entry's marker; that document then also shares history with other server pages.
    currentPage: initial?.page ?? "",
    currentEntry: initial ?? { position: basePosition() },
    shown: initial ?? { position: basePosition() },
    stopRestore,
    deferScrollRestore: (event) => restorations.get(event)?.() ?? (() => {}),
    scroll: holder.scroll,
    moves: 0,
    writes: 0,
    decide: (event) => decide(event),
    refresh: () => {
      const context = shellContext(document);
      if (!context || !inScope(new URL(window.location.href), context)) return;
      // The page changed on the server: what was prefetched before may show the old state.
      state.prefetch?.invalidate();
      // Re-rendering the old column would dispose the island that is loading the next selection.
      if (hasIntent()) return Promise.resolve("loaded");
      state.deferred?.stop();
      let outcome: RefreshOutcome = "loaded";
      return runSwap(window.location.href, {
        replace: true,
        scroll: "preserve",
        refresh: true,
        settled: (result) => {
          outcome = result;
        },
      }).then(() => outcome);
    },
    // The navigation entry keeps the URL the document loaded from, also across a reinstall after a swap.
    headBase: timing?.name || window.location.href,
    uninstall: () => {
      if (shared[swapKey] !== state) return;
      stopRestore();
      state.rollback = undefined;
      for (const input of inputs) window.removeEventListener(input, onInput, true);
      window.removeEventListener("click", captureClick, true);
      window.removeEventListener("click", click);
      window.removeEventListener("submit", submit, true);
      window.removeEventListener("submit", submitSearch);
      window.removeEventListener("popstate", popstate, { capture: true });
      window.removeEventListener("pageshow", pageshow);
      window.removeEventListener("pagehide", pagehide);
      navigation?.removeEventListener("navigate", onNavigate);
      state.prefetch?.uninstall();
      state.deferred?.stop();
      window.history.scrollRestoration = scrollRestoration;
      announcer.remove();
      abort(state);
      if (shared[swapKey] === state) delete shared[swapKey];
    },
  };
  const snapshot = initial && savedScroll(state, initial);
  if (!initial) {
    const entry = { page: newPage(state), position: basePosition() };
    state.currentPage = entry.page;
    state.currentEntry = entry;
    state.shown = entry;
    if (window.history.state == null || plain(window.history.state))
      writes.replace.call(window.history, mergeMarker(window.history.state, entry), "");
  } else if (firstInstall && timing && "type" in timing && ["reload", "back_forward"].includes(String(timing.type)) && snapshot) {
    restoreScroll(snapshot);
    if (islandsPending(document)) {
      // Mounting replaces server regions and creates client-only ones; replay once, unless the person took over
      // or history moved to another entry meanwhile.
      stopWaiting = onIslandMount(() => {
        if (entryKey(currentEntry(state)) !== entryKey(initial)) return stopRestore();
        if (islandsPending(document)) return;
        stopRestore();
        restoreScroll(snapshot);
      });
    }
  }
  const captureClick = (event: MouseEvent): void => {
    const link = sameTabAnchor(event);
    if (!link) return;
    // stopPropagation can hide a native click from the bubble listener; wait until handlers can prevent it.
    if (state.active || state.pendingScroll) state.native = { event, controller: state.active };
    let url: URL;
    try {
      url = new URL(link.anchor.href);
    } catch {
      return;
    }
    if (!hashJump(url)) return;
    const fragment = { event, href: url.href };
    state.fragment = fragment;
    // Native fragment activation finishes before the next task.
    setTimeout(() => {
      if (state.fragment === fragment) state.fragment = undefined;
    }, 0);
  };
  const click = (event: MouseEvent): void => {
    if (event.defaultPrevented) return;
    const link = sameTabAnchor(event);
    if (!link) return;
    const { anchor, target } = link;
    let url: URL;
    try {
      url = new URL(anchor.href);
    } catch {
      return;
    }
    if (hashJump(url)) {
      // A native jump on this page is still a newer navigation than a pending swap or a waiting refresh.
      cancelIntent();
      abort(state);
      state.deferred?.stop();
      return;
    }
    const context = shellContext(document);
    const eligible =
      (!target || target === "_self") && !/(^|\s)external(\s|$)/i.test(anchor.rel) && !anchor.hasAttribute("data-nav-document");
    if (eligible && context && inScope(url, context)) {
      event.preventDefault();
      // The activation of the pressed link may take the request its press started.
      void runSwap(url.href, { replace: url.href === window.location.href || anchor.hasAttribute("data-nav-replace"), activation: anchor });
    } else {
      // A native same-tab navigation must not race a late swap commit.
      cancelIntent();
      abort(state);
    }
  };
  // Server-rendered searches can opt in without a client island. Listen after the form's own handlers.
  const submitSearch = (event: SubmitEvent): void => {
    const form = event.target;
    if (event.defaultPrevented || !event.cancelable || !(form instanceof HTMLFormElement) || !form.hasAttribute("data-nav-replace")) return;
    if (
      form.hasAttribute("data-nav-document") ||
      (form.getAttribute("method") ?? "get").toLowerCase() !== "get" ||
      (form.getAttribute("enctype") ?? "application/x-www-form-urlencoded").toLowerCase() !== "application/x-www-form-urlencoded" ||
      /(^|\s)external(\s|$)/i.test(form.getAttribute("rel") ?? "") ||
      event.submitter?.matches("[formaction],[formmethod],[formenctype],[formtarget],[name],input[type=image],[data-nav-document]")
    )
      return;
    const target = form.getAttribute("target") ?? document.querySelector("base[target]")?.getAttribute("target");
    if (target && target.toLowerCase() !== "_self") return;
    const action = form.getAttribute("action") || window.location.href;
    const url = parseUrl(action);
    const context = shellContext(document);
    if (!url || !context || !inScope(url, context)) return;
    // GET replaces the action query. Preserve repeated fields, omit disabled controls and leave file forms native.
    const params = new URLSearchParams();
    for (const [name, value] of new FormData(form)) {
      if (typeof value !== "string") return;
      params.append(name, value);
    }
    url.search = params.toString();
    event.preventDefault();
    void swapPage(url.href, { replace: true });
  };
  const submit = (event: SubmitEvent): void => {
    if (!state.active && !state.pendingScroll) return;
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const method = event.submitter?.hasAttribute("formmethod") ? event.submitter.getAttribute("formmethod") : form.getAttribute("method");
    if (method?.trim().toLowerCase() === "dialog") return;
    const target = (
      event.submitter?.hasAttribute("formtarget")
        ? event.submitter.getAttribute("formtarget")
        : form.hasAttribute("target")
          ? form.getAttribute("target")
          : document.querySelector("base[target]")?.getAttribute("target")
    )
      ?.trim()
      .toLowerCase();
    if (target && !["_self", "_top", "_parent"].includes(target)) return;
    // Capture survives stopPropagation; defer cancellation until later handlers can prevent the submission.
    state.native = { event, controller: state.active };
  };
  // The Navigation API reports the departing entry before history moves, also after traversals nav never saw.
  let departure: { kind: "traverse" | "push" | "replace"; key: string; from?: string; entry: Entry; scroll: ScrollSnapshot } | undefined;
  const onNavigate = (event: NavigateEvent): void => {
    const kind =
      event.navigationType === "traverse" || (event.hashChange && event.navigationType !== "reload") ? event.navigationType : undefined;
    if ((state.active || state.pendingScroll) && (kind !== undefined || event.destination.sameDocument === false))
      state.native = { event, controller: state.active };
    const value: unknown = window.history.state;
    // Non-plain island state cannot carry a marker; the wrapper still tracks its shown-page entry.
    const entry = marker(value) ?? (value != null && !plain(value) ? state.currentEntry : { position: basePosition() });
    departure =
      kind === "traverse" || kind === "push" || kind === "replace"
        ? { kind, key: event.destination.key, from: navigation?.currentEntry?.key, entry, scroll: captureShownScroll(state) }
        : undefined;
  };
  const traverse = (entry: Entry): void => {
    state.currentEntry = entry;
    void runSwap(window.location.href, {}, { href: window.location.href, entry, key: navigation?.currentEntry?.key, moves: state.moves });
  };
  const decisions = new WeakMap<PopStateEvent, "page" | "nav">();
  const absorb = (event: PopStateEvent): "nav" => {
    decisions.set(event, "nav");
    event.stopImmediatePropagation();
    departure = undefined;
    return "nav";
  };
  const rollback = (delta: number, shown: Entry, restored: () => void, key?: string): void => {
    // A dialog-only traversal that another owner hid from nav can leave the tracked entry on a retired one.
    state.currentEntry = shown;
    state.shown = shown;
    const page = state.currentPage;
    const pending: NonNullable<SwapState["rollback"]> = { page, position: shown.position, restored };
    state.rollback = pending;
    const failed = (): void => {
      if (state.rollback !== pending) return;
      state.rollback = undefined;
      // Only a newer swap's commit may own the entry history ended on; the vetoed page's own writes landed on a
      // foreign position, so its column and the URL no longer match.
      if (state.currentPage !== page && marker(window.history.state)?.page === state.currentPage) return;
      reportFallback("history", window.location.href);
      window.location.reload();
    };
    if (key === undefined || !navigation) {
      window.history.go(-delta);
      return;
    }
    if (key === navigation.currentEntry?.key) {
      state.rollback = undefined;
      restored();
      return;
    }
    try {
      // Absolute entry identity survives another Back queued before this rollback runs.
      pending.key = key;
      const result = navigation.traverseTo(key);
      void result.committed?.catch(() => {});
      void result.finished?.catch(failed);
    } catch {
      failed();
    }
  };
  const claim = (event: PopStateEvent, entry: Entry): void => {
    decisions.set(event, "nav");
    event.stopImmediatePropagation();
    traverse(entry);
    // History owners that must see every traversal, like @k2b/ui dialogs, may have registered after nav. The
    // traversal already started, so a navigation they start is the newer one.
    window.dispatchEvent(new CustomEvent("ssr:nav-popstate", { detail: event }));
  };
  const decide = (event: PopStateEvent): "page" | "nav" => {
    const known = decisions.get(event);
    if (known) {
      if (known === "nav") event.stopImmediatePropagation();
      return known;
    }
    // A newer swap committed during the rollback: the column shows that page now, so this arrival is an ordinary
    // traversal away from it, and absorbing it would leave the URL on the vetoed page.
    if (state.rollback && state.rollback.page !== state.currentPage) state.rollback = undefined;
    if (state.rollback) {
      const pending = state.rollback;
      absorb(event);
      if (pending.key !== undefined) {
        if (navigation?.currentEntry?.key === pending.key) {
          state.rollback = undefined;
          pending.restored();
        }
      } else {
        // Without absolute traversal, the first arrival is best effort; a rapid second Back may need a reload.
        state.rollback = undefined;
        const entry = marker(event.state);
        if (entry?.page !== state.currentPage || entry.position !== pending.position) {
          reportFallback("history", window.location.href);
          window.location.reload();
        } else pending.restored();
      }
      return "nav";
    }
    stopRestore();
    // A traversal's departure must match the arriving entry; a fragment navigation's popstate follows its navigate.
    const fragmentDeparture = departure && departure.kind !== "traverse" ? departure.kind : undefined;
    const matched = departure && (fragmentDeparture || departure.key === navigation?.currentEntry?.key) ? departure : undefined;
    const from = matched ?? { entry: state.currentEntry, scroll: captureShownScroll(state) };
    const shown = shownEntry(state, from.entry);
    // History already left the shown page while its DOM stays: a cross-page traversal has not committed.
    const pending = from.entry.page !== state.currentPage;
    abort(state);
    departure = undefined;
    remember(state, shown, from.scroll);
    state.pendingScroll = undefined;
    const fragmentMode = navigation
      ? fragmentDeparture
      : event.state === null &&
          state.fragment?.href === window.location.href &&
          state.fragment.event.eventPhase === Event.NONE &&
          !state.fragment.event.defaultPrevented
        ? "push"
        : undefined;
    state.fragment = undefined;
    if (fragmentMode) {
      // A hash navigation, also one without a click, is a navigation: a waiting refresh ends with it.
      state.deferred?.stop();
      // A fragment entry belongs to the page of the entry it came from, which a pending traversal has not shown yet.
      const page = pending ? from.entry.page : state.currentPage;
      const entry = { page, position: from.entry.position + (fragmentMode === "push" ? 1 : 0) };
      if (page !== undefined) writes.replace.call(window.history, mergeMarker(window.history.state, { ...entry, page }), "");
      if (pending) {
        claim(event, entry);
        return "nav";
      }
      state.currentEntry = entry;
      state.shown = entry;
      decisions.set(event, "page");
      return "page";
    }
    const entry = marker(event.state);
    const inPage = entry?.page === state.currentPage;
    // Navigation indices shift when old entries are evicted; marker positions stay in their own coordinate system.
    const departIndex =
      matched?.kind === "traverse" && matched.from !== undefined
        ? navigation?.entries().findIndex((entry) => entry.key === matched.from)
        : undefined;
    const key = departIndex !== undefined && departIndex >= 0 ? matched?.from : undefined;
    const arrived = navigation?.currentEntry;
    const delta =
      key !== undefined && arrived && departIndex !== undefined
        ? arrived.index - departIndex
        : entry === undefined
          ? undefined
          : entry.position - shown.position;
    const context = shellContext(document);
    const url = new URL(window.location.href);
    // Pending cross-page traversals were already allowed; an unknown or zero delta cannot be rolled back.
    if (!pending && delta && context && (inPage || inScope(url, context))) {
      const writes = state.writes;
      const restored = allowsLeave(context.root, url, delta, inPage);
      if (restored) {
        absorb(event);
        if (state.writes !== writes) {
          state.rollback = undefined;
          console.error(
            "[@k2b/ssr/nav] A leave check wrote history during Back or Forward; wait for event.restored. Loading the document.",
          );
          reportFallback("history", window.location.href);
          window.location.reload();
        } else rollback(delta, shown, restored, key);
        return "nav";
      }
    }
    if (inPage) {
      // Back or Forward within this page moves the person on: a waiting refresh ends. A vetoed traversal never gets here.
      state.deferred?.stop();
      state.currentEntry = entry;
      state.shown = entry;
      const snapshot = savedScroll(state, entry);
      if (snapshot) {
        const { x, y } = snapshot.window;
        window.scrollTo(x, y);
        const set = { x: window.scrollX, y: window.scrollY };
        // The departing content can clamp the position; after islands rendered the entry, retry unless one scrolled.
        if (set.x !== x || set.y !== y)
          retry = requestAnimationFrame(() => {
            retry = 0;
            const here = marker(window.history.state);
            if (here && entryKey(here) === entryKey(entry) && window.scrollX === set.x && window.scrollY === set.y) window.scrollTo(x, y);
          });
      }
      const epoch = restoreEpoch;
      const moves = state.moves;
      const href = window.location.href;
      const native = state.native;
      let completion: (() => void) | undefined;
      const current = () =>
        shared[swapKey] === state &&
        restoreEpoch === epoch &&
        state.moves === moves &&
        window.location.href === href &&
        entryKey(currentEntry(state)) === entryKey(entry) &&
        // Native actions may stop propagation before the bubble listener; after dispatch their default wins.
        !(state.native !== native && state.native?.event.eventPhase === Event.NONE && !state.native.event.defaultPrevented);
      restorations.set(event, () => {
        if (completion) return completion;
        if (!snapshot || !current()) return () => {};
        const pending = { snapshot };
        state.pendingScroll = pending;
        // Keep the same input cancellation boundary as reload restoration; no timers or polling.
        stopWaiting = () => {};
        let completed = false;
        completion = () => {
          if (completed) return;
          completed = true;
          const restore = current();
          if (state.pendingScroll === pending) {
            state.pendingScroll = undefined;
            stopRestore();
          }
          if (restore) restoreScroll(snapshot);
        };
        return completion;
      });
      decisions.set(event, "page");
      return "page";
    }
    claim(event, entry ?? { position: basePosition() });
    return "nav";
  };
  const popstate = (event: PopStateEvent): void => {
    decide(event);
  };
  const pageshow = (event: PageTransitionEvent): void => {
    if (!event.persisted) return;
    abort(state);
    const entry = marker(window.history.state);
    // A same-page return keeps the tracked entry: a popstate that follows still departs from the shown one.
    if (entry?.page !== state.currentPage) traverse(entry ?? { position: basePosition() });
  };
  const pagehide = (): void => {
    const shown = shownEntry(state);
    const snapshot = captureShownScroll(state);
    remember(state, shown, snapshot);
    const entry = marker(window.history.state);
    if (entry && entryKey(entry) === entryKey(shown)) persistScroll(writes, entry, snapshot);
    try {
      window.sessionStorage.setItem(scrollKey, JSON.stringify([...state.scroll]));
    } catch {
      // Disabled or full storage must never prevent navigation.
    }
  };
  // The same links a click would swap, minus the ones marked for no prefetch and the page already shown.
  const prefetchTarget = (anchor: HTMLAnchorElement) => {
    if (shared[swapKey] !== state || anchor.hasAttribute("download") || anchor.hasAttribute("data-nav-document")) return;
    if (/(^|\s)external(\s|$)/i.test(anchor.rel) || anchor.closest('[data-nav-prefetch="off"]') || islandOwnsLink(anchor)) return;
    const target = (
      anchor.hasAttribute("target") ? anchor.getAttribute("target") : document.querySelector("base[target]")?.getAttribute("target")
    )
      ?.trim()
      .toLowerCase();
    if (target && target !== "_self") return;
    let url: URL;
    try {
      url = new URL(anchor.href);
    } catch {
      return;
    }
    const context = shellContext(document);
    if (!context || !inScope(url, context) || hashJump(url) || url.href.split("#")[0] === window.location.href.split("#")[0]) return;
    return { url, scope: context.scope };
  };
  if (options.generationCookie !== undefined) state.generationCookie = options.generationCookie;
  if (options.prefetch && options.generationCookie)
    state.prefetch = installPrefetch(
      prefetchTarget,
      (url, scope) => {
        const current = shellContext(document);
        return current?.scope === scope && inScope(url, current);
      },
      options.generationCookie,
    );
  shared[swapKey] = state;
  for (const input of inputs) window.addEventListener(input, onInput, { capture: true, passive: true });
  window.addEventListener("popstate", popstate, { capture: true });
  window.addEventListener("pageshow", pageshow);
  window.addEventListener("pagehide", pagehide);
  navigation?.addEventListener("navigate", onNavigate);
  window.addEventListener("click", captureClick, true);
  window.addEventListener("click", click);
  window.addEventListener("submit", submit, true);
  window.addEventListener("submit", submitSearch);
  document.body.append(announcer);
  return state.uninstall;
}

/**
 * Options of a swap started from code. `scroll: "preserve"` keeps the window and keyed regions where they are, for
 * showing the current page again after a change; by default a swap opens the page at the top or its hash.
 */
export type SwapPageOptions = { replace?: boolean; scroll?: "top" | "preserve" };
/**
 * `refresh`: update the shown column in place. `asked`: the leave checks already allowed this navigation.
 * `activation`: the pressed link whose click this is; only it may take the request its press started.
 */
type RunOptions = SwapPageOptions & {
  refresh?: boolean;
  /** A soft refresh's commit tells how it ended. */
  settled?: (outcome: "refreshed" | "deferred") => void;
  asked?: boolean;
  activation?: HTMLAnchorElement;
  /**
   * The named text field that had focus when `swapPage()` was called (Enter in a search), with its text then: it keeps
   * its text and the focus. Only that entry sets it; links, history and refreshes never carry a field.
   */
  typing?: Typing;
  /** The focused element when the swap started (null: none); a retry keeps the first try's. */
  startFocus?: Element | null;
};
type Carrier = typeof import("./swap-carry");
/** `carrier`: the carry's module, loaded while the page loads; a module that fails to load carries nothing. */
type Typing = { field: HTMLInputElement; start: string; carrier: Promise<Carrier | undefined> };

/** Fetch and swap a declared content column, or fall back to one document load. Never rejects. */
export async function swapPage(href: string, options: SwapPageOptions = {}): Promise<void> {
  const context = typeof window === "undefined" ? undefined : shellContext(document);
  // A field of the column that calls the swap (Enter in a search) keeps what the person types meanwhile, and the focus.
  const field = context && swapField(context.root);
  return runSwap(
    href,
    field ? { ...options, typing: { field, start: field.value, carrier: import("./swap-carry").catch(() => undefined) } } : options,
  );
}

const parseUrl = (href: string): URL | undefined => {
  try {
    return new URL(href, document.baseURI || window.location.href);
  } catch {
    return undefined;
  }
};

async function runSwap(href: string, options: RunOptions, traversal?: Traversal): Promise<void> {
  if (typeof window === "undefined") return;
  if (options.startFocus === undefined) options = { ...options, startFocus: document.activeElement };
  const state = shared[swapKey];
  const requested = parseUrl(href);
  const context = shellContext(document);
  const swaps = requested !== undefined && state?.document === document && context !== undefined && inScope(requested, context);
  // Retrying the page from code should leave the same Back destination as clicking its link.
  if (swaps && !traversal && options.replace === undefined && requested.href === window.location.href) {
    options = { ...options, replace: true };
  }
  // A vetoed swap changes nothing, not even an older pending swap; document loads are left to beforeunload.
  // A soft refresh stays on the page and keeps unsaved input, and a swap that starts over was allowed already.
  if (swaps && !traversal && !options.refresh && !options.asked) {
    const restored = allowsLeave(context.root, requested);
    if (restored) {
      restored();
      return;
    }
  }
  if (!options.refresh) cancelIntent(!!traversal);
  if (state) {
    state.stopRestore();
    abort(state);
    state.started++;
    // A newer navigation ends a refresh that waits for unsaved work; a refresh replaces it with its own.
    state.deferred?.stop();
  }
  if (!requested) {
    loadDocument(href, options);
    return;
  }
  if (!swaps) {
    if (traversal) {
      if (state && stillCurrent(state, traversal)) window.location.reload();
    } else loadDocument(requested.href, options);
    return;
  }
  const controller = new AbortController();
  state.active = controller;
  // Replaced by a newer navigation, not failed: a failed swap is no longer active and keeps the pass for its document load.
  const endPass = carriedPass();
  controller.signal.addEventListener(
    "abort",
    () => {
      if (state.active === controller) endPass();
    },
    { once: true },
  );
  // Hosts can show that the page is changing; the attribute stays while any swap is pending.
  if (!options.refresh) context.shell.setAttribute("data-nav-pending", "");
  // Mark the pressed link immediately, without claiming the destination is current.
  // An older request may settle after a second press on the very same link.
  let pressed = options.activation;
  const clearPressed = () => {
    pressed?.removeAttribute("data-nav-loading");
    pressed = undefined;
  };
  if (pressed) {
    pressed.setAttribute("data-nav-loading", "");
    controller.signal.addEventListener("abort", clearPressed, { once: true });
  }
  const active = () => {
    if (state.native?.controller === controller && state.native.event.eventPhase === Event.NONE && !state.native.event.defaultPrevented) {
      // Dispatch finished without prevention, so the browser's native default action ran and wins.
      if (state.active === controller) abort(state);
      else controller.abort();
      return false;
    }
    return (
      !controller.signal.aborted &&
      state.active === controller &&
      shared[swapKey] === state &&
      (!traversal || stillCurrent(state, traversal))
    );
  };
  const fail = (reason: SwapFallbackReason, error?: unknown, status?: number): void => {
    if (!active()) return;
    state.active = undefined;
    if (error !== undefined) console.error("[@k2b/ssr/nav] Page swap failed; falling back to document navigation.", error);
    reportFallback(reason, requested.href, status);
    if (traversal) window.location.reload();
    else recover(requested.href, Boolean(options.replace));
  };
  // A hanging request or module would leave the old page pending: past the deadline, the document load takes over.
  const deadline =
    state.timeout === undefined
      ? undefined
      : setTimeout(() => {
          if (!active()) return;
          fail("timeout");
          controller.abort();
        }, state.timeout);
  let fetched: Document;
  let next: NonNullable<ReturnType<typeof shellContext>>;
  let finalUrl: URL;
  const prefetched = options.activation && state.prefetch?.take(options.activation, requested.href, context.scope);
  if (prefetched) controller.signal.addEventListener("abort", prefetched.abort, { once: true });
  // A write, form submission or session change after the press may not be in the early answer: fetch it again now.
  // A retry keeps the field this swap started with, or none.
  const restart = (): Promise<void> => runSwap(requested.href, { ...options, asked: true, activation: undefined });
  try {
    let page: LoadedPage;
    try {
      page = await (prefetched?.page ??
        loadPage(
          requested.href,
          controller.signal,
          // A swap that is no longer the newest never reads its body.
          (url) => active() && inScope(url, context) && (!traversal || url.href.split("#")[0] === requested.href.split("#")[0]),
        ));
    } catch (error) {
      fail("network", error);
      return;
    }
    if (!active()) return;
    finalUrl = new URL(page.url);
    const rejected: SwapFallbackReason | undefined =
      page.status !== 200
        ? "status"
        : page.type !== "text/html"
          ? "content-type"
          : !inScope(finalUrl, context) || (traversal && finalUrl.href.split("#")[0] !== requested.href.split("#")[0])
            ? "redirect"
            : undefined;
    if (rejected || page.text === undefined) {
      fail(rejected ?? "redirect", undefined, rejected === "status" ? page.status : undefined);
      return;
    }
    // An answer that is no page loads as a document anyway; one that is, but may be stale, is fetched again.
    if (prefetched?.stale(page)) return restart();
    fetched = new DOMParser().parseFromString(page.text, "text/html");
    const parsed = shellContext(fetched);
    const prefix = assetPrefix(fetched);
    const mismatch: SwapFallbackReason | undefined =
      !parsed ||
      parsed.shell.getAttribute("data-nav-shell") !== context.shell.getAttribute("data-nav-shell") ||
      parsed.scope !== context.scope ||
      parsed.excluded !== context.excluded
        ? "shell"
        : prefix !== assetPrefix(document) || (!prefix && wrappers(parsed.root).length > 0)
          ? "assets"
          : !compatibleBase(fetched, finalUrl) ||
              stylesheets(document, document.querySelector("base[href]") ? document.baseURI : state.headBase) !==
                stylesheets(fetched, baseOf(fetched, finalUrl)) ||
              // The kept <html> carries the language and direction that screen readers and text layout use.
              fetched.documentElement.lang !== document.documentElement.lang ||
              fetched.documentElement.dir !== document.documentElement.dir
            ? "head"
            : undefined;
    if (mismatch || !parsed) {
      fail(mismatch ?? "shell");
      return;
    }
    next = parsed;
    // Evaluation cannot be cancelled: an entry registers its component (and mounts wrappers already waiting for it),
    // but only an active swap inserts its column. Registered components need no import: even a loaded module's
    // import() settles a task later, often after the next frame, which would delay a prefetched swap by that frame.
    const missing = [
      ...new Set(
        wrappers(next.root)
          .filter((element) => !registered(element))
          .map((element) => element.dataset.id),
      ),
    ];
    if (missing.length > 0) {
      // The preload list covers the whole document, including the shell that stays put.
      preloadModules(fetched);
      try {
        await Promise.all(missing.map((id) => import(`${prefix}/${id}.js`)));
      } catch (error) {
        fail("module", error);
        return;
      }
      if (!active()) return;
    }
    const carrier = options.typing && (await options.typing.carrier);
    if (!active()) return;
    // The carried field builds a character with an input method: the commit waits for it, within the same deadline,
    // so the person's unfinished character is neither cancelled nor carried half done.
    const composing = options.typing && composingField() === options.typing.field ? options.typing.field : undefined;
    if (composing) {
      await composed(composing, controller.signal);
      if (!active()) return;
    }
    if (prefetched?.stale(page)) return restart();
    // Every swap, first try or retry, early or not: a page of another session generation never commits.
    if (state.generationCookie !== undefined && page.generation !== readCookie(state.generationCookie)) {
      fail("session");
      return;
    }
    clearTimeout(deadline);
    commit(state, context, next, fetched, finalUrl, requested, options, carrier, traversal);
  } catch (error) {
    fail("error", error);
  } finally {
    clearTimeout(deadline);
    clearPressed();
    if (state.active === controller) state.active = undefined;
    if (!state.active) context.shell.removeAttribute("data-nav-pending");
  }
}

/**
 * Settles when `field`'s composition ends, a task later so the browser's last `input` of it (WebKit sends it after
 * `compositionend`) has run, or when the swap is aborted.
 */
const composed = (field: HTMLInputElement, signal: AbortSignal): Promise<void> =>
  new Promise((done) => {
    const end = () => {
      field.removeEventListener("compositionend", end);
      signal.removeEventListener("abort", end);
      setTimeout(done);
    };
    field.addEventListener("compositionend", end);
    signal.addEventListener("abort", end);
  });

/**
 * The person moved the focus while the page loaded to an element the swap keeps (a field of the shell, say): the
 * commit leaves it there instead of taking it to the new page's heading.
 */
const focusMovedOutside = (root: Element, startFocus: Element | null | undefined): boolean => {
  const active = document.activeElement;
  return active !== null && active !== document.body && active !== startFocus && active.isConnected && !root.contains(active);
};

const WRAPPER = "solid-island,solid-client";
const isWrapper = (node: Node): node is HTMLElement => node instanceof HTMLElement && node.matches(WRAPPER);
/** Attributes the person changes in the browser: the server never knows them. */
const personal = (element: Element, name: string): boolean =>
  name === "open" && (element.localName === "details" || element.localName === "dialog");
const syncAttributes = (shown: Element, next: Element): void => {
  for (const { name } of [...shown.attributes]) if (!next.hasAttribute(name) && !personal(shown, name)) shown.removeAttribute(name);
  for (const { name, value } of [...next.attributes])
    if (shown.getAttribute(name) !== value && !personal(shown, name)) shown.setAttribute(name, value);
};
/** Focuses the element at a place of the markup; -1 or a missing place focuses nothing. */
const focusAt = (elements: HTMLCollectionOf<Element>, index: number, before: Element | null): void => {
  const element = index >= 0 ? elements[index] : undefined;
  if (element instanceof HTMLElement) restoreHeading(before, element);
  if (element instanceof HTMLElement || element instanceof SVGElement) element.focus({ preventScroll: true });
};
/** A record's identity: `data-key` on the element that shows one record (a row, a card). */
const keyOf = (node: Node): string | undefined => (node instanceof Element ? (node.getAttribute("data-key") ?? undefined) : undefined);
/** Islands in `node` leave without ssr:island-dispose: the page stays, so what other islands opened stays open. */
const removeNode = (node: Node): void => {
  if (node instanceof Element) disposeIslands(node, false);
  node.parentNode?.removeChild(node);
};
/** Moves a node that stays, keeping its state where the browser can (`moveBefore`); inserts a new one. */
const place = (parent: Node, node: Node, before: Node | null): void => {
  const move: unknown = Reflect.get(parent, "moveBefore");
  if (node.parentNode === parent && typeof move === "function") {
    try {
      Reflect.apply(move, parent, [node, before]);
      return;
    } catch {
      // A node the browser cannot move atomically is moved the classic way.
    }
  }
  parent.insertBefore(node, before);
};
/** What the person would lose with this node: text typed and not saved, a guarded draft, an unfinished character. */
const holdsWork = (node: Node): boolean =>
  node instanceof Element && (typedFields(node).length > 0 || holdsUnsavedInput(node) || composingIn(node));
/**
 * Text fields in `node` (itself included) with text the person typed that differs from the server's. Fields inside an
 * island with protectUnsavedInput() are left to its `dirty()`: a saved draft that stays in its field is no work.
 */
const typedFields = (node: Element): Element[] => {
  const guarded = guardedIslands();
  return [...(node.matches("input,textarea") ? [node] : []), ...node.querySelectorAll("input,textarea")].filter(
    (field) => typedField(field) && !guarded.some((island) => island.contains(field)),
  );
};
/**
 * Work in `node` that no keyed record inside it owns: only its place tells which record it belongs to, so moving it or
 * changing the server text around it could hand it to another record.
 */
const holdsLooseWork = (node: Node): boolean => {
  if (!(node instanceof Element)) return false;
  const loose = (element: Element) => {
    const record = element.closest("[data-key]");
    return node.contains(element) && (!record || !node.contains(record));
  };
  const composing = composingField();
  return typedFields(node).some(loose) || unsavedIslands().some(loose) || (!!composing && loose(composing));
};
/** Siblings that share a key cannot be told apart: such a parent matches by place only. */
const duplicateKeys = (parent: Node): boolean => {
  const keys = [...parent.childNodes].map(keyOf).filter((key) => key !== undefined);
  return new Set(keys).size !== keys.length;
};
const sameKind = (shown: Node, next: Node): boolean =>
  shown.nodeType === next.nodeType &&
  (!(shown instanceof Element) ||
    (next instanceof Element &&
      shown.localName === next.localName &&
      keyOf(shown) === keyOf(next) &&
      (!isWrapper(shown) || shown.getAttribute("data-id") === next.getAttribute("data-id"))));
/** The shown children paired with the fetched ones: keyed by `data-key`, the rest by position among unkeyed ones. */
const pairChildren = (shown: Node, next: Node) => {
  const ambiguous = duplicateKeys(shown) || duplicateKeys(next);
  const keyed = new Map<string, Node>();
  const unkeyed: Node[] = [];
  for (const node of shown.childNodes) {
    const key = ambiguous ? undefined : keyOf(node);
    if (key !== undefined) keyed.set(key, node);
    else unkeyed.push(node);
  }
  let cursor = 0;
  const pairs: { before?: Node; after: Node }[] = [];
  const taken = new Set<Node>();
  for (const after of next.childNodes) {
    const key = ambiguous ? undefined : keyOf(after);
    const candidate = key !== undefined ? keyed.get(key) : unkeyed[cursor++];
    const before = candidate && !taken.has(candidate) && sameKind(candidate, after) ? candidate : undefined;
    if (before) taken.add(before);
    pairs.push(before ? { before, after } : { after });
  }
  const leaving = [...shown.childNodes].filter((node) => !taken.has(node));
  return { pairs, leaving, ambiguous };
};
/**
 * One island of a soft refresh. Same props: it stays as it is. An island that holds work (typed text, a guarded draft,
 * an unfinished character) is never rendered again, since its new markup may drop, rename or disable the field: in a
 * keyed record (`inRecord`) it keeps its older data, elsewhere the refresh waits (false in the check). Otherwise it
 * renders the new props in the same wrapper, and the focus moves to the same place.
 */
const refreshIsland = (shown: HTMLElement, next: HTMLElement, inRecord: boolean, held?: HTMLElement[]): boolean => {
  if (serverProps(next) === mountedProps(shown)) return true;
  if (holdsWork(shown)) {
    held?.push(shown);
    return inRecord;
  }
  if (!held) return true;
  const active = document.activeElement;
  const focused = active && shown.contains(active) ? [...shown.getElementsByTagName("*")].indexOf(active) : -1;
  disposeIslands(shown, false);
  syncAttributes(shown, next);
  shown.replaceChildren(...next.childNodes);
  mountIslands(shown);
  // Focus carries no data: it goes to the same place rather than to the body.
  focusAt(shown.getElementsByTagName("*"), focused, active);
  return true;
};
/**
 * Brings the shown children to the fetched ones. Records with `data-key` move with their nodes; unkeyed nodes match by
 * position. Without `held` it only checks that no unsaved work would be lost or could end up in another record; with
 * it, it applies the page and collects the islands that keep their older data for the person's work.
 */
const refreshChildren = (shown: Node, next: Node, inRecord: boolean, held?: HTMLElement[]): boolean => {
  const { pairs, leaving, ambiguous } = pairChildren(shown, next);
  if (!held) {
    if (leaving.some(holdsWork)) return false;
    // Keys shared by siblings say nothing about which record holds the work, wherever it sits.
    if (ambiguous && holdsWork(shown)) return false;
    const kept: Node[] = [...shown.childNodes];
    return pairs.every(({ before, after }, index) => {
      if (!before) return true;
      const record = inRecord || keyOf(before) !== undefined;
      // Unkeyed work stays only where nothing around it says it now shows another record.
      if (!record && holdsLooseWork(before)) {
        if (kept.indexOf(before) !== index) return false;
        if (!isWrapper(before) && before.textContent !== after.textContent) return false;
      }
      if (isWrapper(before)) return refreshIsland(before, after as HTMLElement, record);
      return !(before instanceof Element) || refreshChildren(before, after, record);
    });
  }
  for (const node of leaving) removeNode(node);
  let at: Node | null = shown.firstChild;
  for (const { before, after } of pairs) {
    const node = before ?? document.adoptNode(after);
    if (node !== at) place(shown, node, at);
    at = node.nextSibling;
    if (!before) continue;
    const record = inRecord || keyOf(before) !== undefined;
    if (isWrapper(before)) refreshIsland(before, after as HTMLElement, record, held);
    else if (before instanceof Element) {
      syncAttributes(before, after as Element);
      refreshChildren(before, after, record, held);
    } else if (before.nodeValue !== after.nodeValue) before.nodeValue = after.nodeValue;
  }
  return true;
};
/** How often a deferred refresh checks again whether the person's work still stands in the way, in ms. */
const DEFERRED_CHECK_MS = 1_000;
/**
 * Waits until the work that deferred a soft refresh is saved or discarded, then refreshes again with fresh data: work
 * that blocked the whole page (`ready` checks the fetched page again, without a request), or islands that kept their
 * older data. It checks once a second and right after the person leaves a field, changes a value or finishes a
 * composition. Any other navigation or refresh ends the wait.
 */
const deferRefresh = (state: SwapState, context: NonNullable<ReturnType<typeof shellContext>>, ready: () => boolean): void => {
  state.deferred?.stop();
  const triggers = ["focusout", "change", "compositionend"];
  let soon: ReturnType<typeof setTimeout> | undefined;
  const check = (): void => {
    if (shared[swapKey] !== state || !context.root.isConnected) return stop();
    // A pending swap is newer than this refresh: wait, never abort it.
    if (state.active || !ready()) return;
    stop();
    void state.refresh();
  };
  // After the event's own handlers: a focusout runs before the island saved or cleared its draft.
  const later = (): void => {
    clearTimeout(soon);
    soon = setTimeout(check, 0);
  };
  const interval = setInterval(check, DEFERRED_CHECK_MS);
  for (const type of triggers) window.addEventListener(type, later, true);
  const deferred = {
    stop: () => {
      clearInterval(interval);
      clearTimeout(soon);
      for (const type of triggers) window.removeEventListener(type, later, true);
      if (state.deferred === deferred) state.deferred = undefined;
    },
  };
  const stop = deferred.stop;
  state.deferred = deferred;
};

/**
 * A soft refresh's commit: the shown column takes the fetched page's markup in place. Nodes that stay keep their
 * focus, scroll position, typed text and open state; new islands mount. Title, description and shell attributes follow.
 * Returns undefined, changing nothing, when unsaved work would be lost or end up in another record; otherwise the
 * islands that kept their older data for the person's work.
 */
const refreshColumn = (
  context: NonNullable<ReturnType<typeof shellContext>>,
  next: NonNullable<ReturnType<typeof shellContext>>,
  fetched: Document,
): HTMLElement[] | undefined => {
  if (!refreshChildren(context.root, next.root, false)) return undefined;
  const held: HTMLElement[] = [];
  const focused = document.activeElement;
  const record = focused instanceof Element ? focused.closest("[data-key]") : null;
  const placeInRecord = record && context.root.contains(record) ? [...record.getElementsByTagName("*")].indexOf(focused!) : -1;
  syncAttributes(context.root, next.root);
  refreshChildren(context.root, next.root, false, held);
  mountIslands(context.root);
  if (focused instanceof HTMLElement && focused.isConnected && document.activeElement !== focused)
    // A record moved without `moveBefore` lost the focus of an element that is still there.
    focused.focus({ preventScroll: true });
  else if (record?.isConnected && !context.root.contains(document.activeElement))
    // The focused element left its record: the element at its place in the same record takes the focus.
    focusAt(record.getElementsByTagName("*"), placeInRecord, focused);
  document.title = fetched.title;
  syncDescription(fetched);
  for (const name of context.shell.getAttribute("data-nav-attributes")?.split(/\s+/).filter(Boolean) ?? []) {
    const value = next.shell.getAttribute(name);
    if (value === null) context.shell.removeAttribute(name);
    else context.shell.setAttribute(name, value);
  }
  return held;
};

/**
 * Applies a validated page without an await. Disposal runs application cleanups, which may navigate, uninstall, or
 * replace the column, so the transaction re-checks ownership after it. Any later throw loads the document.
 */
const commit = (
  state: SwapState,
  context: NonNullable<ReturnType<typeof shellContext>>,
  next: NonNullable<ReturnType<typeof shellContext>>,
  fetched: Document,
  finalUrl: URL,
  requested: URL,
  options: RunOptions,
  carrier: Carrier | undefined,
  traversal?: Traversal,
): void => {
  // The commit owns the page from here: a navigation that cleanups or new islands start cannot stop it halfway.
  // A swap they start finds its captured root detached and loads its document; cleanups should not navigate.
  state.active = undefined;
  const owned = () => shared[swapKey] === state && context.root.isConnected && context.shell.contains(context.root);
  const recoverCommit = (replace: boolean, reason: SwapFallbackReason = "commit"): void => {
    if (traversal && !stillCurrent(state, traversal)) return;
    reportFallback(reason, requested.href);
    if (!traversal) recover(requested.href, replace);
    else window.location.reload();
  };
  if (traversal && !stillCurrent(state, traversal)) return;
  // An island may have replaced the column while modules loaded; replacing a detached root would commit only history.
  if (!owned()) {
    recoverCommit(Boolean(options.replace));
    return;
  }
  let committed = false;
  let swappedRoot: Element | undefined;
  try {
    const target = new URL(finalUrl.href);
    target.hash = requested.hash;
    // Still the same page (no redirect): update the shown column in place, without history, scroll or focus moves.
    if (options.refresh && target.href === window.location.href) {
      committed = true;
      const held = refreshColumn(context, next, fetched);
      if (!held) {
        // Unsaved work would be lost or move into another record: the column stays, and the host says so.
        deferRefresh(state, context, () => refreshChildren(context.root, next.root, false));
        options.settled?.("deferred");
        window.dispatchEvent(new CustomEvent("ssr:nav-refresh-deferred", { detail: { root: context.root } }));
        return;
      }
      swappedRoot = context.root;
      window.dispatchEvent(new CustomEvent("ssr:nav-swapped", { detail: { root: swappedRoot } }));
      if (held.length === 0) {
        options.settled?.("refreshed");
        return;
      }
      // Keyed islands kept their older data for the person's work: show it again once that work ends.
      deferRefresh(state, context, () => held.every((island) => !island.isConnected || !holdsWork(island)));
      options.settled?.("deferred");
      window.dispatchEvent(new CustomEvent("ssr:nav-refresh-deferred", { detail: { root: context.root } }));
      return;
    }
    let hashId = requested.hash.slice(1);
    try {
      hashId = decodeURIComponent(hashId);
    } catch {
      // A malformed escape stays as written, as the browser treats it.
    }
    const snapshot = captureShownScroll(state);
    // The shown page may have scrolled while the swap loaded; this is its last snapshot.
    const shown = shownEntry(state);
    remember(state, shown, snapshot);
    state.pendingScroll = undefined;
    // The field that started the swap and still has focus is not replaced for the person: the only field of the same
    // type, name and label on the new page takes its text, caret and focus, so words typed while the page loaded stay.
    // Read before the islands go.
    const typing = options.typing;
    const carried =
      carrier && !traversal && typing && document.activeElement === typing.field && context.root.contains(typing.field)
        ? carrier.captureSwapField(context.root, typing.field, typing.start)
        : undefined;
    disposeIslands(context.root);
    if (!owned()) {
      // A cleanup uninstalled the swap or replaced the column: the old islands are gone, so only a load is safe.
      recoverCommit(Boolean(options.replace));
      return;
    }
    if (traversal && !stillCurrent(state, traversal)) {
      // A cleanup moved history after the old islands were disposed: only a load of where it went is safe.
      reportFallback("history", window.location.href);
      try {
        window.location.reload();
      } catch (error) {
        console.error("[@k2b/ssr/nav] Document navigation failed.", error);
      }
      return;
    }
    const writes = patchHistory();
    let entry: Marker;
    if (traversal) {
      // The arriving identity was fixed at the decision; a cleanup's replace may have stamped the departing page.
      const { page = newPage(state), position } = traversal.entry;
      const stored = marker(window.history.state);
      const { scroll } = traversal.entry;
      entry = { ...(scroll ? { scroll } : {}), ...(stored?.page === page ? stored : {}), page, position };
      if (stored?.page !== page && (window.history.state == null || plain(window.history.state)))
        writes.replace.call(window.history, mergeMarker(window.history.state, entry), "");
      traversal.entry = entry;
    } else {
      const departing = currentEntry(state);
      entry = { page: newPage(state), position: departing.position + (options.replace ? 0 : 1) };
      // History first: inserted resources with relative URLs resolve against the new page's URL. This is the swap's
      // only history write (browsers rate-limit them); remember() above keeps the departing scroll.
      const write = options.replace ? writes.replace : writes.push;
      write.call(window.history, { [markerKey]: entry }, "", target.href);
      // A browser that throttles history writes can drop one silently: only the URL tells.
      if (window.location.href !== target.href) throw new HistoryLimitError();
    }
    committed = true;
    // Another page shows now: a deferred refresh of the old one has nothing left to do.
    state.deferred?.stop();
    state.currentPage = entry.page;
    state.currentEntry = entry;
    state.shown = entry;
    // A fetched column has never been interactive. Each ready island will render synchronously below.
    // Keep its props, but avoid connecting and laying out a second copy of its content (WebKit can force
    // layout on the title write). Initial loads and soft refreshes still need their live server markup.
    for (const island of wrappers(next.root)) {
      const props = island.firstChild;
      if (props?.nextSibling && props.nodeType === props.COMMENT_NODE && props.nodeValue?.startsWith(PROPS_COMMENT) && registered(island))
        island.replaceChildren(props);
    }
    const root = document.adoptNode(next.root);
    context.root.replaceWith(root);
    document.title = fetched.title;
    syncDescription(fetched);
    for (const name of context.shell.getAttribute("data-nav-attributes")?.split(/\s+/).filter(Boolean) ?? []) {
      const value = next.shell.getAttribute(name);
      if (value === null) context.shell.removeAttribute(name);
      else context.shell.setAttribute(name, value);
    }
    mountIslands(root);
    // Keyed regions inside islands exist only after mounting.
    const restored = traversal ? savedScroll(state, entry) : options.scroll === "preserve" ? snapshot : undefined;
    if (restored) restoreScroll(restored);
    else {
      if (!traversal) {
        const pageKeys = new Set(
          [root, ...root.querySelectorAll("[data-scroll-page]")]
            .filter((region) => region.hasAttribute("data-scroll-page"))
            .map((region) => region.getAttribute("data-scroll-preserve")),
        );
        restoreScroll({ ...snapshot, regions: snapshot.regions.filter((region) => !pageKeys.has(region.key)) }, { window: false });
      }
      window.scrollTo(0, 0);
      if (hashId) document.getElementById(hashId)?.scrollIntoView();
    }
    const typed = carried && carrier?.restoreSwapField(root, carried);
    if (typed) {
      focusTypedField(typed);
      carrier?.announceSwapField(typed);
    } else if (!focusMovedOutside(root, options.startFocus)) {
      // A heading hidden by CSS (a layout's stand-in title, for example) cannot take focus, which would leave it on <body>.
      const focus =
        [...root.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")].find((heading) => heading.getClientRects().length > 0) ?? root;
      if (!focus.hasAttribute("tabindex")) focus.setAttribute("tabindex", "-1");
      focus.focus({ preventScroll: true });
    }
    state.announcer.textContent = document.title;
    swappedRoot = root;
  } catch (error) {
    console.error("[@k2b/ssr/nav] Page swap failed; falling back to document navigation.", error);
    recoverCommit(Boolean(options.replace) || committed, historyLimited(error) ? "history-limit" : "commit");
  }
  if (swappedRoot) window.dispatchEvent(new CustomEvent("ssr:nav-swapped", { detail: { root: swappedRoot } }));
};
