import { reloadOnce } from "@k2b/cloud/browser/reload";
import { listenPopState, navigate, swapPage, trackNavigation } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, onCleanup, onMount, untrack, useContext } from "solid-js";
import type { RetryToast } from "../../../lib/feedback";
import { useSpaceMessages } from "../../messages";
import { CALENDAR_COLOR_PARAM, parseCalendarColorBy, parseCalendarRoute } from "../calendar/filter";
import { copyCalendarPlace, deleteCalendarPlace } from "../calendar/place";
import type { CalendarRange } from "../calendar/range";
import { ActiveView } from "./view-navigation";
import { loadSpacesViewSnapshot, SpacesViewUnavailableError } from "./view-query";
import {
  reconcileSpacesDetailRoute,
  resolveCalendarNavigationHref,
  SPACES_DETAIL_STATE_EVENT,
  subscribeToSpacesDataInvalidation,
} from "./workspace-events";
import type { SpacesViewSnapshot } from "./workspace-types";

type CalendarSnapshot = Extract<SpacesViewSnapshot, { kind: "calendar" }>;
type PendingNavigation = {
  id: number;
  href: string;
  source: string;
  history: "replace" | "popstate";
  started: boolean;
  selection: string;
};

const pathWithQuery = (url: URL) => `${url.pathname}${url.search}`;
const selectionKey = (url: URL) => JSON.stringify([url.searchParams.get("item"), url.searchParams.get("occurrence")]);
/**
 * The entries an href asks for, in one form for equal entries: the selected item, the color choice, and the place where
 * the calendar stands change none of them, and the order of the parameters means nothing. The days are asked for beside
 * it, as those of a month. The page's base URL names the view only when it overrides the saved one, while the calendar's
 * own links always name it.
 */
export const calendarEntriesSource = (href: string) => {
  const url = new URL(href, "http://spaces.local");
  url.searchParams.delete("item");
  url.searchParams.delete("occurrence");
  url.searchParams.delete(CALENDAR_COLOR_PARAM);
  deleteCalendarPlace(url);
  url.searchParams.set("view", "calendar");
  url.searchParams.set("cv", "month");
  url.searchParams.sort();
  return pathWithQuery(url);
};
const colorByOf = (href: string) => parseCalendarColorBy(new URL(href, "http://spaces.local"));

/**
 * The entries of a Space's calendar. The calendar moves by itself and asks for the days it needs, so no address waits for
 * days: only another filter loads a snapshot.
 */
export const useSpacesCalendarQuery = (params: {
  spaceId: string;
  initialSource: string;
  initialSnapshot: CalendarSnapshot;
  dateConfig?: Parameters<typeof parseCalendarRoute>[1];
  /** The days a snapshot loads, so a refresh or another filter covers the picture. Called as each one starts to load. */
  rangeFor: () => CalendarRange;
  /** Runs what loads a snapshot, again when it was out of date before it was there. */
  read: <T>(load: () => Promise<T>) => Promise<T>;
  /** Moves the calendar to where an address of the history says. */
  onPlace: (href: string) => void;
  /** Tells the reader that a navigation failed and the calendar stayed where it was; Retry starts it again. */
  retryToast: RetryToast;
}) => {
  const active = useContext(ActiveView);
  const locale = useLocale();
  const t = useSpaceMessages();
  const expectedPath = `/app/spaces/${params.spaceId}`;
  const normalize = (href: string) => resolveCalendarNavigationHref(href, window.location.origin, expectedPath);
  const initialSource = calendarEntriesSource(params.initialSource);
  const [source, setSource] = createSignal(initialSource);
  const [preview, setPreview] = createSignal<CalendarSnapshot>(params.initialSnapshot);
  const [pending, setPending] = createSignal<PendingNavigation | null>(null);
  trackNavigation(() => pending() !== null);
  // The committed color choice: it changes with the URL alone and never waits for, or reloads, calendar data.
  const [colorBy, setColorBy] = createSignal(params.initialSnapshot.filter.colorBy);
  let committedSource = initialSource;
  let committedHref = params.initialSource;
  let nextNavigationId = 0;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  const view = query.create<string, { source: string; snapshot: CalendarSnapshot }, { cursor: string | null }>({
    source,
    enabled: active.enabled,
    initial: { source: initialSource, data: { source: initialSource, snapshot: params.initialSnapshot } },
    load: async (href, { abortSignal }) => {
      const snapshot = await params.read(() => loadSpacesViewSnapshot(href, abortSignal, locale(), untrack(params.rangeFor)));
      if (snapshot.kind !== "calendar") throw new SpacesViewUnavailableError(t.workspaceViewChanged);
      return { source: href, snapshot };
    },
    subscribe: ({ invalidate }) =>
      subscribeToSpacesDataInvalidation(["view"], async (event) => {
        // Navigation supersedes old-source coverage, but the live cursor still
        // requires a fresh snapshot of the newly active calendar.
        while (!disposed) {
          const requestedSource = source();
          try {
            await invalidate(event);
            return;
          } catch (error) {
            if (disposed || requestedSource === source()) throw error;
          }
        }
      }),
  });

  const current = createMemo((): CalendarSnapshot => {
    const loaded = view.data();
    const snapshot = loaded?.source === source() ? loaded.snapshot : preview();
    return { ...snapshot, filter: { ...snapshot.filter, colorBy: colorBy() } };
  });

  const restoreCommitted = (request: PendingNavigation, error: Error) => {
    if (pending()?.id !== request.id) return;
    setPending(null);
    setSource(committedSource);
    if (request.history === "popstate") {
      const selection = new URL(window.location.href);
      if (selectionKey(selection) !== request.selection) {
        const target = new URL(committedHref, window.location.origin);
        for (const key of ["item", "occurrence"]) {
          const value = selection.searchParams.get(key);
          if (value === null) target.searchParams.delete(key);
          else target.searchParams.set(key, value);
        }
        committedHref = pathWithQuery(target);
      }
      navigate(committedHref, { replace: true, scroll: "preserve", viewTransition: false });
      reconcileSpacesDetailRoute(committedHref);
      params.onPlace(committedHref);
    }
    if (error instanceof SpacesViewUnavailableError) window.location.reload();
    else
      params.retryToast(error.message, () => {
        // Back or Forward left its entry showing the committed view, so Retry goes to the requested place in that entry.
        if (request.history === "popstate") {
          const target = new URL(committedHref, window.location.origin);
          copyCalendarPlace(new URL(request.href, window.location.origin), target);
          params.onPlace(pathWithQuery(target));
          follow(pathWithQuery(target));
        }
        start(request.href, "replace");
      });
  };

  createEffect(() => {
    const request = pending();
    if (!request) return;
    if (view.loading() || view.refreshing()) request.started = true;

    const loaded = view.data();
    if (loaded?.source === request.source && !view.stale()) {
      const target = new URL(request.href, window.location.origin);
      const selection = new URL(window.location.href);
      if (selectionKey(selection) !== request.selection) {
        for (const key of ["item", "occurrence"]) {
          const value = selection.searchParams.get(key);
          if (value === null) target.searchParams.delete(key);
          else target.searchParams.set(key, value);
        }
      }
      // The calendar went on meanwhile, and the address already says where to.
      copyCalendarPlace(selection, target);
      committedSource = request.source;
      committedHref = pathWithQuery(target);
      setColorBy(colorByOf(committedHref));
      setPreview(loaded.snapshot);
      setPending(null);
      if (request.history !== "popstate") {
        navigate(committedHref, { replace: true, scroll: "preserve", viewTransition: false });
      }
      reconcileSpacesDetailRoute(committedHref);
      return;
    }

    const error = view.error();
    if (request.started && error) restoreCommitted(request, error);
  });

  createEffect(() => {
    if (!pending() && view.error() instanceof SpacesViewUnavailableError) reloadOnce(`spaces:view:${window.location.pathname}`);
  });

  const start = (rawHref: string, history: PendingNavigation["history"]) => {
    if (!active.owns(new URL(window.location.href))) return;
    if (history !== "popstate") active.cancel();
    const href = normalize(rawHref);
    if (!href) {
      void swapPage(rawHref, { replace: true });
      return;
    }
    const nextSource = calendarEntriesSource(href);
    if (nextSource === committedSource) {
      if (pending()) {
        setPending(null);
        setSource(committedSource);
      }
      if (history === "popstate") {
        const target = new URL(href, window.location.origin);
        const last = new URL(committedHref, window.location.origin);
        const sameStep = target.searchParams.get("cv") === last.searchParams.get("cv");
        // Back that only closes an item leaves the calendar where the reader rolled it meanwhile.
        if (sameStep && selectionKey(target) !== selectionKey(last)) copyCalendarPlace(last, target);
        else params.onPlace(href);
        committedHref = pathWithQuery(target);
        if (committedHref !== href) navigate(committedHref, { replace: true, scroll: "preserve", viewTransition: false });
        setColorBy(colorByOf(committedHref));
        reconcileSpacesDetailRoute(committedHref);
        return;
      }
      committedHref = href;
      setColorBy(colorByOf(href));
      navigate(href, { replace: true, scroll: "preserve", viewTransition: false });
      reconcileSpacesDetailRoute(href);
      return;
    }
    if (history === "popstate") params.onPlace(href);
    const route = parseCalendarRoute(new URL(nextSource, window.location.origin), params.dateConfig);
    // The tray comes with the snapshot like the items, so the row waits empty for it: tasks of the old filter may not
    // answer the new one, and their links would name a route the page has not reached, so opening one would load the
    // whole page instead of its detail.
    setPreview((snapshot) => ({ ...snapshot, ...route, items: [], tray: null }));
    setPending({
      id: ++nextNavigationId,
      href,
      source: nextSource,
      history,
      started: false,
      selection: selectionKey(new URL(window.location.href)),
    });
    setSource(nextSource);
  };

  /** The calendar moved: the address names its place from now on, so a reload or a shared link opens there. */
  const follow = (rawHref: string, options: { push?: boolean } = {}) => {
    if (!active.enabled() || !active.owns(new URL(window.location.href))) return;
    const href = normalize(rawHref);
    if (!href) return;
    // While another filter loads, the committed address takes over the place alone: it is where a failure returns to.
    const target = new URL(pending() ? committedHref : href, window.location.origin);
    copyCalendarPlace(new URL(href, window.location.origin), target);
    committedHref = pathWithQuery(target);
    navigate(href, { replace: !options.push, scroll: "manual", viewTransition: false });
    reconcileSpacesDetailRoute(href);
  };

  onMount(() => {
    committedHref = pathWithQuery(new URL(window.location.href));
    const rememberDetailSelection = () => {
      const href = pathWithQuery(new URL(window.location.href));
      if (calendarEntriesSource(href) === committedSource) committedHref = href;
    };
    window.addEventListener(SPACES_DETAIL_STATE_EVENT, rememberDetailSelection);
    onCleanup(() => window.removeEventListener(SPACES_DETAIL_STATE_EVENT, rememberDetailSelection));
    const stopPopState = listenPopState(({ url }) => {
      if (active.owns(url)) start(pathWithQuery(url), "popstate");
    });
    onCleanup(stopPopState);
  });

  return {
    current,
    /** The last snapshot loaded, with its source; it stays while a navigation loads the next one. */
    loaded: view.data,
    error: view.error,
    refresh: view.refresh,
    pending: () => pending() !== null || view.loading() || view.refreshing(),
    /** Shows another filter or color; the address changes once its entries are there. */
    open: (href: string) => start(href, "replace"),
    follow,
  };
};
