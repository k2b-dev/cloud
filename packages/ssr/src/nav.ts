/**
 * Opt-in browser navigation helpers for SSR islands.
 *
 * There is no route matching and no client loader. Links remain real anchors:
 * an island decides whether an enhanced click updates client state, and an
 * installed page swap replaces a declared content column with server HTML.
 */
import { type JSX, mergeProps, splitProps } from "solid-js";
import { createDynamic } from "solid-js/web";
import {
  beginNavigation,
  captureEnabled,
  captureScroll,
  commitHistory,
  documentNavigate,
  resolveNavigationUrl,
  restoreScroll,
  startViewTransition,
  swapOvertakes,
} from "./nav-history";
import { prepareIntent } from "./nav-intent";
import { registerLink } from "./nav-prefetch";

export {
  beginNavigation,
  captureScroll,
  currentPathWithQuery,
  documentNavigate,
  listenPopState,
  navigate,
  navigateTo,
  type RefreshOutcome,
  refreshCurrentPath,
  replaceUrl,
  restoreScroll,
  startViewTransition,
} from "./nav-history";
export { type NavigationIntent, trackNavigation } from "./nav-intent";
export { createNavigation, type QueryNavigationOptions } from "./nav-query";

type AnchorProps = JSX.AnchorHTMLAttributes<HTMLAnchorElement>;

export type NavigationScrollMode = "top" | "preserve" | "manual";

export type ScrollSnapshot = {
  window: { x: number; y: number };
  regions: Array<{
    key: string;
    x: number;
    y: number;
  }>;
};

export type EnhancedNavigateOptions = {
  replace?: boolean;
  scroll?: NavigationScrollMode;
  scrollSnapshot?: ScrollSnapshot;
  state?: unknown;
  viewTransition?: boolean;
};

export type PopStateNavigationEvent = {
  event: PopStateEvent;
  /** Start a local query without cancelling the arriving entry’s scroll restoration. */
  beginNavigation: () => import("./nav-intent").NavigationIntent;
  url: URL;
  state: unknown;
  /** Call during the handler, then call the returned completion after an asynchronous DOM commit.
   * With an installed page swap, restores this entry's scroll once, unless newer navigation or user input won.
   * Without an installed page swap it does nothing. It does not guard the application's data commit.
   */
  deferScrollRestore: () => () => void;
};

export type LinkNavigateEvent = {
  /** Forward to async work. A superseded click cannot push, replace or fall back. */
  signal: AbortSignal;
  event: MouseEvent;
  href: string;
  url: URL;
  replace: boolean;
  scroll: NavigationScrollMode;
  push: (href?: string, options?: EnhancedNavigateOptions) => void;
  replaceWith: (href?: string, options?: Omit<EnhancedNavigateOptions, "replace">) => void;
  fallback: (href?: string) => void;
  scrollSnapshot: ScrollSnapshot;
  captureScroll: (selector?: string) => ScrollSnapshot;
  restoreScroll: typeof restoreScroll;
};

export type LinkProps = Omit<AnchorProps, "href" | "onClick"> & {
  href: string;
  /** Skip document capture for immediate, in-place changes. */
  viewTransition?: boolean;
  /** Default history mode for enhanced clicks. Ignored without `onNavigate`. */
  replace?: boolean;
  /** Default scroll mode for enhanced clicks. Ignored without `onNavigate`. */
  scroll?: NavigationScrollMode;
  onClick?: JSX.EventHandlerUnion<HTMLAnchorElement, MouseEvent>;
  /** Finish an enclosing interaction before an enhanced click owns history. Return false to decline the click. */
  beforeNavigate?: () => boolean | void | Promise<boolean | void>;
  /** Enables enhanced same-origin clicks. Without it, `Link` is a native anchor. */
  onNavigate?: (event: LinkNavigateEvent) => void | Promise<void>;
};

const shouldEnhanceClick = (event: MouseEvent, anchor: HTMLAnchorElement): boolean => {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  if (anchor.target && anchor.target !== "_self") return false;
  if (anchor.hasAttribute("download")) return false;
  if (anchor.hasAttribute("data-nav-document") || /(^|\s)external(\s|$)/i.test(anchor.rel)) return false;

  const url = new URL(anchor.href);
  return url.origin === window.location.origin;
};

const callUserClick = (handler: LinkProps["onClick"], event: MouseEvent, anchor: HTMLAnchorElement): void => {
  if (!handler) return;
  const typedEvent = event as MouseEvent & { currentTarget: HTMLAnchorElement; target: Element };

  if (Array.isArray(handler)) {
    handler[0].call(anchor, handler[1], typedEvent);
    return;
  }

  if (typeof handler === "function") {
    handler.call(anchor, typedEvent);
  }
};

/**
 * SSR-safe anchor with opt-in progressive navigation.
 */
export function Link(props: LinkProps) {
  const [local, anchorProps] = splitProps(props, [
    "href",
    "replace",
    "scroll",
    "beforeNavigate",
    "onNavigate",
    "onClick",
    "viewTransition",
  ]);

  const handleClick: JSX.EventHandler<HTMLAnchorElement, MouseEvent> = (event) => {
    callUserClick(local.onClick, event, event.currentTarget);
    const onNavigate = local.onNavigate;
    if (!onNavigate) return;
    if (!shouldEnhanceClick(event, event.currentTarget)) return;

    const href = local.href;
    const url = new URL(event.currentTarget.href);

    const scroll = local.scroll ?? "top";
    const replace = Boolean(local.replace);
    event.preventDefault();
    const transition = local.viewTransition ?? captureEnabled(event.currentTarget);
    const start = () => {
      const scrollSnapshot = captureScroll();
      // The island owns this navigation now; a pending page swap must not commit while onNavigate loads.
      const intent = beginNavigation();
      // A page swap started while onNavigate loads is the newer navigation: this handler no longer moves history.
      const swapped = swapOvertakes();
      const overtaken = () => intent.signal.aborted || swapped();

      let navigationOutcome: "none" | "history" | "document" = "none";
      const runNavigation = async () => {
        try {
          if (overtaken()) return;
          await onNavigate({
            signal: intent.signal,
            event,
            href,
            url,
            replace,
            scroll,
            push: (nextHref = url.href, options = {}) => {
              if (overtaken()) return;
              commitHistory(nextHref, {
                ...options,
                replace: false,
                scroll: options.scroll ?? scroll,
                scrollSnapshot: options.scrollSnapshot ?? scrollSnapshot,
                viewTransition: false,
              });
              navigationOutcome = "history";
            },
            replaceWith: (nextHref = url.href, options = {}) => {
              if (overtaken()) return;
              commitHistory(nextHref, {
                ...options,
                replace: true,
                scroll: options.scroll ?? scroll,
                scrollSnapshot: options.scrollSnapshot ?? scrollSnapshot,
                viewTransition: false,
              });
              navigationOutcome = "history";
            },
            fallback: (nextHref = url.href) => {
              if (overtaken()) return;
              documentNavigate(resolveNavigationUrl(nextHref).href, { replace });
              navigationOutcome = "document";
            },
            scrollSnapshot,
            captureScroll,
            restoreScroll,
          });
        } catch (error) {
          if (overtaken()) return;
          console.error("[@k2b/ssr/nav] onNavigate failed; falling back to document navigation.", error);
          if (navigationOutcome === "document") return;
          const historyCommitted = navigationOutcome === "history";
          const fallbackHref = historyCommitted ? window.location.href : url.href;
          documentNavigate(fallbackHref, { replace: historyCommitted || replace });
        } finally {
          intent.finish();
        }
      };

      if (!transition) void runNavigation();
      else startViewTransition(runNavigation);
    };

    // A sheet may need to finish its own Back first. Its traversal belongs
    // to the old entry and must not cancel the selected destination.
    const prepare = local.beforeNavigate;
    if (!prepare) return start();
    const departure = window.location.href;
    const swapped = swapOvertakes();
    const controller = prepareIntent();
    const ready = async () => {
      try {
        if ((await prepare()) === false || controller.signal.aborted || swapped() || window.location.href !== departure) return;
        start();
      } catch (error) {
        if (!controller.signal.aborted) console.error("[@k2b/ssr/nav] beforeNavigate failed.", error);
      } finally {
        controller.abort();
      }
    };
    void ready();
  };

  return createDynamic(
    () => "a",
    mergeProps(anchorProps, {
      get href() {
        return local.href;
      },
      onClick: handleClick,
      ref: (anchor: HTMLAnchorElement) => {
        registerLink(anchor, () => Boolean(local.onNavigate));
        const ref: unknown = anchorProps.ref;
        if (typeof ref === "function") ref(anchor);
      },
    }),
  );
}

export { NAV_GENERATION_HEADER } from "./nav-prefetch";
export {
  installPageSwap,
  type PageSwapOptions,
  type SwapFallbackDetail,
  type SwapFallbackReason,
  type SwapPageOptions,
  swapPage,
} from "./nav-swap";
export { protectUnsavedInput, type UnsavedInputOptions } from "./nav-unsaved";
export { type BeforeLeaveEvent, onBeforeLeave } from "./nav-veto";
