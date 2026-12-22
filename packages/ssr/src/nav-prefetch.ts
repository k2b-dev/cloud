/**
 * Early fetch for installed page swaps: a press on a swappable link starts the request its click will make, so the
 * press duration (about 100 ms for a mouse, more for a finger) is no longer spent waiting for the server.
 *
 * It is the click's own request, started early, not a cache: only the click that follows the same press uses it,
 * within PREFETCH_TTL_MS. Hover and focus fetch nothing, because a page fetched on intent would show what the server
 * allowed seconds earlier, under whatever session was current then. The swap still checks the answer like any other.
 *
 * The server anchors the session: its response names the session generation it was rendered under
 * (NAV_GENERATION_HEADER), and the swap shows the early answer only while the generation cookie in `document.cookie`
 * still has that value. A sign-in, sign-out or renewal in any tab changes the cookie together with the session.
 */

/** A fetched page as the swap needs it: the body only for a 200 HTML answer that stayed in scope. */
export type LoadedPage = { status: number; url: string; type: string | undefined; text?: string; generation?: string };

/** A press whose click has not come within this time (a long press, a drag) gives its request up. */
export const PREFETCH_TTL_MS = 2_000;

const ownerKey = Symbol.for("@k2b/ssr/nav-link-owner");
type OwnedLink = HTMLAnchorElement & { [ownerKey]?: () => boolean };

// A persistent row can gain or lose an island handler. Read it only on a press, just as Link
// reads it on activation. The symbol works across independently bundled islands without markup.
export const registerLink = (anchor: OwnedLink, owns: () => boolean): void => {
  anchor[ownerKey] = owns;
};
export const islandOwnsLink = (anchor: OwnedLink) => anchor[ownerKey]?.() ?? false;

/** Response header with the session generation a page was rendered under. */
export const NAV_GENERATION_HEADER = "Nav-Generation";

/** The value of cookie `name` in this document, or undefined. */
export const readCookie = (name: string): string | undefined => {
  for (const part of document.cookie.split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return decodeURIComponent(part.slice(at + 1).trim());
  }
  return undefined;
};

/**
 * Fetches a page for a swap. A rejected answer (not 200, not HTML, or a final URL `keep` refuses) is never read: its
 * download stops before a document load requests the URL again.
 */
export const loadPage = async (href: string, signal: AbortSignal, keep: (url: URL) => boolean, prefetch = false): Promise<LoadedPage> => {
  const response = await fetch(href, {
    signal,
    credentials: "same-origin",
    // `Sec-Purpose` is a forbidden header name for fetch(); `Purpose` lets servers count early requests or refuse them.
    headers: prefetch ? { Accept: "text/html", Purpose: "prefetch" } : { Accept: "text/html" },
  });
  const page: LoadedPage = {
    status: response.status,
    url: response.url || href,
    type: response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase(),
    generation: response.headers.get(NAV_GENERATION_HEADER) ?? undefined,
  };
  if (signal.aborted || page.status !== 200 || page.type !== "text/html" || !keep(new URL(page.url))) {
    response.body?.cancel().catch(() => undefined);
    return page;
  }
  page.text = await response.text();
  return page;
};

type Pending = {
  /** The pressed link: only its own activation takes the request. */
  anchor: HTMLAnchorElement;
  key: string;
  scope: string;
  started: number;
  generation: number;
  controller: AbortController;
  page: Promise<LoadedPage>;
  expiry: ReturnType<typeof setTimeout>;
};

/** What a swap takes: the early request, its abort, and whether a state change since its start made it stale. */
export type TakenPage = {
  page: Promise<LoadedPage>;
  abort: () => void;
  /** True once a state change in this tab, or a session change in any tab, means the answer may be out of date. */
  stale: (page: LoadedPage) => boolean;
};

export type Prefetcher = {
  /**
   * The early request for the activation of `anchor` to `href` in `scope`, taken once, or undefined when that link was
   * not the one pressed, or its request is gone.
   */
  take: (anchor: HTMLAnchorElement, href: string, scope: string) => TakenPage | undefined;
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
/** Data saver and 2G connections pay for every byte; a press that becomes a scroll would waste one page. */
const thriftyConnection = (): boolean => {
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  return connection?.saveData === true || connection?.effectiveType === "2g" || connection?.effectiveType === "slow-2g";
};

const patchedKey = Symbol.for("@k2b/ssr/nav-prefetch-requests");
/**
 * A request that may change server state makes an early request possibly stale: drop it when the request starts and
 * again when it ends, also after a swap took it. Patched once per window and inert while no prefetch is installed.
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
 * Starts the request of a swappable link when it is pressed (mouse, pen or touch). `target` decides which links
 * qualify, with the same rules as a swap click plus the prefetch opt-outs; `keep` tells whether a final URL stays in
 * the scope.
 */
export const installPrefetch = (
  target: (anchor: HTMLAnchorElement) => Target | undefined,
  keep: (url: URL, scope: string) => boolean,
  /** The cookie that holds the session generation; an answer from another generation, or none, is never shown. */
  generationCookie: string,
): Prefetcher => {
  // Counts state changes in this tab: writes, form submissions, bfcache returns.
  let generation = 0;
  let pending: Pending | undefined;
  const drop = (): void => {
    if (!pending) return;
    clearTimeout(pending.expiry);
    pending.controller.abort();
    pending = undefined;
  };
  const press = (event: PointerEvent): void => {
    drop();
    // A press with a modifier, or another button, opens a new tab or window: no swap follows it.
    if (event.button !== 0 || !event.isPrimary || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (thriftyConnection()) return;
    const anchor = event.composedPath().find((node) => node instanceof HTMLAnchorElement && node.hasAttribute("href"));
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const found = target(anchor);
    if (!found) return;
    const controller = new AbortController();
    const page = loadPage(found.url.href, controller.signal, (url) => keep(url, found.scope), true);
    // Nobody may wait for a request whose click never comes.
    page.catch(() => undefined);
    // A press whose click never comes (a long press, a drag elsewhere) frees its request at once when its time is up.
    const expiry = setTimeout(() => {
      if (pending?.controller === controller) drop();
    }, PREFETCH_TTL_MS);
    pending = { anchor, key: cacheKey(found.url), scope: found.scope, started: performance.now(), generation, controller, page, expiry };
  };
  // A touch that turns into a scroll, or a press the browser takes over, has no click.
  const cancel = (): void => drop();
  const changed = (): void => {
    generation++;
    drop();
  };
  const submit = (): void => changed();
  const pageshow = (event: PageTransitionEvent): void => {
    // A page from the back-forward cache may have slept through any change.
    if (event.persisted) changed();
  };
  window.addEventListener("pointerdown", press, { capture: true, passive: true });
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("dragstart", cancel, true);
  // A native form submission may change server state before the next page loads.
  window.addEventListener("submit", submit, true);
  window.addEventListener("pageshow", pageshow);
  watchMutations();
  const prefetcher: Prefetcher = {
    take: (anchor, href, scope) => {
      const taken = pending;
      pending = undefined;
      if (!taken) return;
      clearTimeout(taken.expiry);
      if (
        taken.anchor !== anchor ||
        taken.key !== cacheKey(new URL(href)) ||
        taken.scope !== scope ||
        taken.generation !== generation ||
        performance.now() - taken.started >= PREFETCH_TTL_MS
      ) {
        taken.controller.abort();
        return;
      }
      // The swap keeps asking until it commits: a write that starts or ends meanwhile makes this answer stale.
      return {
        page: taken.page,
        abort: () => taken.controller.abort(),
        // Read right before the commit: the cookie changes together with the session, also in another tab.
        stale: (page) =>
          taken.generation !== generation || page.generation === undefined || page.generation !== readCookie(generationCookie),
      };
    },
    invalidate: changed,
    uninstall: () => {
      changed();
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("dragstart", cancel, true);
      window.removeEventListener("submit", submit, true);
      window.removeEventListener("pageshow", pageshow);
      if (shared[prefetchKey] === prefetcher) delete shared[prefetchKey];
    },
  };
  shared[prefetchKey] = prefetcher;
  return prefetcher;
};
