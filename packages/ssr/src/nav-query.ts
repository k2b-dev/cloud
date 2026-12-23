import { type Accessor, batch, createEffect, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { beginNavigation, commitHistory, documentNavigate, listenPopState, resolveNavigationUrl } from "./nav-history";
import { type NavigationIntent, startIntent } from "./nav-intent";

/** Navigation observes the island's query. It never loads or copies its result. */
export type QueryNavigationOptions<T> = {
  source: Accessor<T>;
  setSource: (source: T) => void;
  href: (source: T) => string;
  /** Optional plain history data for the source, committed and restored with its URL. */
  state?: (source: T) => unknown;
  /** True when the result on screen belongs to the requested source, including after a retry. */
  ready: Accessor<boolean>;
  error: Accessor<Error | null | undefined>;
};

type Request<T> = {
  intent: NavigationIntent;
  target: T;
  href: string;
  replace: boolean;
  restore?: () => void;
  arrival?: string;
};

/**
 * Keep the old URL while an existing reactive query changes source. Back/Forward is already on
 * the arriving entry, so restore its scroll after the result, without writing another entry.
 */
export function createNavigation<T>(options: QueryNavigationOptions<T>) {
  let committed = untrack(options.source);
  const [pending, setPending] = createSignal<Request<T>>();
  const [failed, setFailed] = createSignal<{ target: T; error: Error; retry: () => void }>();
  const entryState = (target: T) => (options.state ? { state: options.state(target) } : {});

  const rollback = (request: Request<T>) => {
    if (request.arrival === window.location.href)
      commitHistory(options.href(committed), { replace: true, scroll: "manual", viewTransition: false, ...entryState(committed) });
  };

  const open = (target: T, replace: boolean, restore?: () => void) => {
    const url = resolveNavigationUrl(options.href(target));
    if (url.origin !== window.location.origin) return documentNavigate(url.href, { replace });
    batch(() => {
      // Back already moved the address. If another control interrupts the read, leave it on
      // the shown result. A new traversal owns its own entry even when both URLs are equal.
      const arrival = restore ? window.location.href : undefined;
      let leftEntry = false;
      const intent = restore
        ? startIntent({
            fromHistory: true,
            onLeave: () => {
              leftEntry = true;
            },
          })
        : beginNavigation();
      if (intent.signal.aborted) return;
      const request = { intent, target, href: url.href, replace, restore, arrival };
      intent.signal.addEventListener(
        "abort",
        () => {
          if (untrack(pending) !== request) return;
          batch(() => {
            if (!leftEntry) rollback(request);
            setPending(undefined);
            options.setSource(committed);
          });
        },
        { once: true },
      );
      setFailed(undefined);
      options.setSource(target);
      setPending(request);
    });
  };

  createEffect(() => {
    const request = pending();
    if (!request || request.intent.signal.aborted) return;
    const error = options.error();
    if (!error && !options.ready()) return;
    untrack(() => {
      request.intent.finish();
      setPending(undefined);
      if (error) {
        options.setSource(committed);
        rollback(request);
        setFailed({ target: request.target, error, retry: () => open(request.target, request.replace) });
        return;
      }
      committed = request.target;
      if (request.restore) request.restore();
      else {
        // Choosing the shown result again only ends the request before it; like a link to this page it adds no entry.
        const replace = request.replace || request.href === window.location.href;
        commitHistory(request.href, { replace, scroll: "preserve", viewTransition: false, ...entryState(committed) });
      }
    });
  });
  onCleanup(() => pending()?.intent.finish());

  return {
    /** A selection gets a history entry. Filters and search use replace. */
    navigate: (target: T, { replace = false } = {}) => open(target, replace),
    /** Read this island's same-page entries. Returning undefined leaves an unrelated traversal alone. */
    follow(read: (url: URL, state: unknown) => T | undefined) {
      onMount(() =>
        onCleanup(
          listenPopState(({ url, state, deferScrollRestore }) => {
            const target = read(url, state);
            if (target !== undefined) open(target, true, deferScrollRestore());
          }),
        ),
      );
    },
    /** Cancel a pending destination or dismiss its failure. Neither one adds a history entry. */
    cancel() {
      setFailed(undefined);
      untrack(pending)?.intent.cancel();
    },
    failed,
  };
}
