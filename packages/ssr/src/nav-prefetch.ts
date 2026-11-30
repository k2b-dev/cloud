/**
 * Prefetch for installed page swaps: a link the person is about to follow loads before the click. A prefetch only
 * moves the swap's request earlier; the swap still runs every check on the answer when the person clicks.
 */

/** A fetched page as the swap needs it: the body only for a 200 HTML answer that stayed in scope. */
export type LoadedPage = { status: number; url: string; type: string | undefined; text?: string; document?: Document };

/** How long the pointer or focus must rest on a link before it prefetches. A press prefetches at once. */
export const PREFETCH_INTENT_MS = 80;
/** A prefetched page older than this is never shown: server pages are fresh by default. */
export const PREFETCH_TTL_MS = 10_000;
/** Prefetched pages kept at once; the oldest goes first. */
export const PREFETCH_LIMIT = 4;

/**
 * Fetches a page for a swap. A rejected answer (not 200, not HTML, or a final URL `keep` refuses) is never read: its
 * download stops before a document load requests the URL again.
 */
export const loadPage = async (href: string, signal: AbortSignal, keep: (url: URL) => boolean, prefetch = false): Promise<LoadedPage> => {
  const response = await fetch(href, {
    signal,
    credentials: "same-origin",
    // `Sec-Purpose` is a forbidden header name for fetch(); `Purpose` lets servers count prefetches or refuse them.
    headers: prefetch ? { Accept: "text/html", Purpose: "prefetch" } : { Accept: "text/html" },
  });
  const page: LoadedPage = {
    status: response.status,
    url: response.url || href,
    type: response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase(),
  };
  if (signal.aborted || page.status !== 200 || page.type !== "text/html" || !keep(new URL(page.url))) {
    response.body?.cancel().catch(() => undefined);
    return page;
  }
  page.text = await response.text();
  return page;
};

type Entry = {
  key: string;
  scope: string;
  started: number;
  generation: number;
  controller: AbortController;
  page: Promise<LoadedPage>;
  settled: boolean;
};

export type Prefetcher = {
  /** The prefetched page for `href` in `scope`, taken out of the cache, or undefined when none is fresh. */
  take: (href: string, scope: string) => { page: Promise<LoadedPage>; abort: () => void } | undefined;
  invalidate: () => void;
  uninstall: () => void;
};

type Target = { url: URL; scope: string };
const prefetchKey = Symbol.for("@k2b/ssr/nav-prefetch");
const shared: typeof globalThis & { [prefetchKey]?: Prefetcher } = globalThis;
const cacheKey = (url: URL): string => url.href.split("#")[0]!;
const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const invalidate = (): void => shared[prefetchKey]?.invalidate();

type NetworkInformation = { saveData?: boolean; effectiveType?: string };
/** Data saver and 2G connections pay for every byte; they get no prefetch. */
const thriftyConnection = (): boolean => {
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  return connection?.saveData === true || connection?.effectiveType === "2g" || connection?.effectiveType === "slow-2g";
};

const patchedKey = Symbol.for("@k2b/ssr/nav-prefetch-requests");
/**
 * A request that may change server state makes every prefetched page possibly stale: drop them when it starts and
 * again when it ends, because a prefetch that ran meanwhile may show the state before it. Patched once per window and
 * inert while no prefetch is installed.
 */
const watchMutations = (): void => {
  const target: typeof globalThis & { [patchedKey]?: true } = globalThis;
  if (target[patchedKey]) return;
  Object.defineProperty(target, patchedKey, { value: true });
  const fetch = window.fetch;
  // Object.assign keeps any extra members the runtime gives fetch.
  window.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const response = fetch(input, init);
    if (!safeMethods.has(method)) {
      invalidate();
      response.then(invalidate, invalidate);
    }
    return response;
  }, fetch);
  if (typeof XMLHttpRequest === "undefined") return;
  const methods = new WeakMap<XMLHttpRequest, string>();
  const { open, send } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, _url: string | URL, _async?: boolean) {
    methods.set(this, String(method).toUpperCase());
    // The same arguments, as many as given: only the two-argument form defaults to asynchronous.
    Reflect.apply(open, this, arguments);
  };
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    if (!safeMethods.has(methods.get(this) ?? "GET")) {
      invalidate();
      this.addEventListener("loadend", invalidate, { once: true });
    }
    return send.call(this, body);
  };
};

/**
 * Starts prefetching on intent: the pointer resting on a link, keyboard focus on it, or a press (mouse, pen or touch).
 * `target` decides which links qualify; it sees the same rules as a swap click plus the prefetch opt-outs.
 */
export const installPrefetch = (
  target: (anchor: HTMLAnchorElement) => Target | undefined,
  keep: (url: URL, scope: string) => boolean,
  /** Sees each prefetched page once parsed, to warm what its swap will need. */
  warm: (page: Document) => void,
): Prefetcher => {
  const cache = new Map<string, Entry>();
  let generation = 0;
  let inflight: Entry | undefined;
  let intent: { anchor: HTMLAnchorElement; timer: ReturnType<typeof setTimeout> } | undefined;
  const drop = (entry: Entry): void => {
    if (cache.get(entry.key) === entry) cache.delete(entry.key);
    if (inflight === entry) inflight = undefined;
    if (!entry.settled) entry.controller.abort();
  };
  const fresh = (entry: Entry): boolean => entry.generation === generation && performance.now() - entry.started < PREFETCH_TTL_MS;
  const start = ({ url, scope }: Target): void => {
    if (thriftyConnection()) return;
    const key = cacheKey(url);
    const known = cache.get(key);
    if (known && known.scope === scope && fresh(known)) {
      // Most recently wanted stays longest.
      cache.delete(key);
      cache.set(key, known);
      return;
    }
    if (known) drop(known);
    // One prefetch at a time: the newest intent wins.
    if (inflight) drop(inflight);
    const controller = new AbortController();
    const settle = (): void => {
      entry.settled = true;
      if (inflight === entry) inflight = undefined;
    };
    const page = loadPage(url.href, controller.signal, (final) => keep(final, scope), true).then(
      (loaded) => {
        settle();
        // Parsing now keeps it off the click; the swap still checks the parsed page against the shown one.
        if (loaded.text === undefined) return loaded;
        loaded.document = new DOMParser().parseFromString(loaded.text, "text/html");
        try {
          warm(loaded.document);
        } catch (error) {
          // Warming is a hint; the swap still loads what it needs.
          globalThis.reportError(error);
        }
        return loaded;
      },
      (error: unknown) => {
        settle();
        // An aborted or failed prefetch is forgotten; a click then fetches as without prefetch.
        if (cache.get(key) === entry) cache.delete(key);
        throw error;
      },
    );
    const entry: Entry = { key, scope, started: performance.now(), generation, controller, page, settled: false };
    // Nobody may wait for a prefetch that is never used.
    page.catch(() => undefined);
    inflight = entry;
    cache.set(key, entry);
    while (cache.size > PREFETCH_LIMIT) drop(cache.values().next().value!);
  };
  const anchorOf = (event: Event): HTMLAnchorElement | undefined => {
    const anchor = event.composedPath().find((node) => node instanceof HTMLAnchorElement && node.hasAttribute("href"));
    return anchor instanceof HTMLAnchorElement ? anchor : undefined;
  };
  const cancelIntent = (): void => {
    if (!intent) return;
    clearTimeout(intent.timer);
    intent = undefined;
  };
  const rest = (event: Event): void => {
    if (event instanceof PointerEvent && event.pointerType !== "mouse" && event.pointerType !== "pen") return;
    const anchor = anchorOf(event);
    if (!anchor || intent?.anchor === anchor) return;
    cancelIntent();
    const timer = setTimeout(() => {
      intent = undefined;
      const found = anchor.isConnected ? target(anchor) : undefined;
      if (found) start(found);
    }, PREFETCH_INTENT_MS);
    intent = { anchor, timer };
  };
  const leave = (event: Event): void => {
    if (!intent) return;
    const next = (event as PointerEvent | FocusEvent).relatedTarget;
    if (next instanceof Node && intent.anchor.contains(next)) return;
    cancelIntent();
  };
  const press = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    cancelIntent();
    const anchor = anchorOf(event);
    const found = anchor && target(anchor);
    if (found) start(found);
  };
  const submit = (): void => invalidate();
  window.addEventListener("pointerover", rest, true);
  window.addEventListener("pointerout", leave, true);
  window.addEventListener("focusin", rest, true);
  window.addEventListener("focusout", leave, true);
  window.addEventListener("pointerdown", press, { capture: true, passive: true });
  // A native form submission may change server state before the next page loads.
  window.addEventListener("submit", submit, true);
  watchMutations();
  const prefetcher: Prefetcher = {
    take: (href, scope) => {
      const key = cacheKey(new URL(href));
      const entry = cache.get(key);
      if (!entry) return;
      // Taken once: a later visit loads the page again.
      cache.delete(key);
      if (inflight === entry) inflight = undefined;
      if (entry.scope !== scope || !fresh(entry)) {
        if (!entry.settled) entry.controller.abort();
        return;
      }
      return { page: entry.page, abort: () => entry.controller.abort() };
    },
    invalidate: () => {
      generation++;
      for (const entry of [...cache.values()]) drop(entry);
    },
    uninstall: () => {
      cancelIntent();
      prefetcher.invalidate();
      window.removeEventListener("pointerover", rest, true);
      window.removeEventListener("pointerout", leave, true);
      window.removeEventListener("focusin", rest, true);
      window.removeEventListener("focusout", leave, true);
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("submit", submit, true);
      if (shared[prefetchKey] === prefetcher) delete shared[prefetchKey];
    },
  };
  shared[prefetchKey] = prefetcher;
  return prefetcher;
};

/** Drops every prefetched page, for example after the current page changed on the server. */
export const invalidatePrefetches = (): void => invalidate();
