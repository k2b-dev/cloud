import { reloadOnce } from "@k2b/cloud/browser/reload";
import { listenPopState, navigate, swapPage, trackNavigation } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, onCleanup, onMount, untrack, useContext } from "solid-js";
import type { RetryToast } from "../../../lib/feedback";
import { useSpaceMessages } from "../../messages";
import { CALENDAR_COLOR_PARAM, parseCalendarColorBy, parseCalendarRoute } from "../calendar/filter";
import { CALENDAR_PICTURE_PARAMS, copyCalendarPlace, deleteCalendarPlace } from "../calendar/place";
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
  history: "push" | "replace" | "popstate";
  started: boolean;
  selection: string;
  /** The navigation keeps the committed view and day, as a filter, color, or search change does. */
  keepsDay: boolean;
};

const pathWithQuery = (url: URL) => `${url.pathname}${url.search}`;
const selectionKey = (url: URL) => JSON.stringify([url.searchParams.get("item"), url.searchParams.get("occurrence")]);
/**
 * The calendar data an href needs, in one form for equal data: the selected item and the color choice change no
 * calendar data, this query only loads the calendar view, and the order of the parameters means nothing. The page's
 * base URL names the view only when it overrides the saved one, while the calendar's own links always name it.
 */
export const calendarViewSource = (href: string) => {
  const url = new URL(href, "http://spaces.local");
  url.searchParams.delete("item");
  url.searchParams.delete("occurrence");
  url.searchParams.delete(CALENDAR_COLOR_PARAM);
  for (const key of CALENDAR_PICTURE_PARAMS) url.searchParams.delete(key);
  url.searchParams.set("view", "calendar");
  url.searchParams.sort();
  return pathWithQuery(url);
};
/** The entries an href asks for, wherever its calendar stands: the days are asked for beside it, as those of a month. */
const calendarEntriesSource = (href: string) => {
  const url = new URL(calendarViewSource(href), "http://spaces.local");
  deleteCalendarPlace(url);
  url.searchParams.set("cv", "month");
  url.searchParams.sort();
  return pathWithQuery(url);
};
const colorByOf = (href: string) => parseCalendarColorBy(new URL(href, "http://spaces.local"));

export const useSpacesCalendarQuery = (params: {
  spaceId: string;
  initialSource: string;
  initialSnapshot: CalendarSnapshot;
  dateConfig?: Parameters<typeof parseCalendarRoute>[1];
  /**
   * The days a day, week, or month view already shows for a source, so a refresh or another filter covers all of them. Called
   * once as each snapshot starts to load.
   */
  rangeFor?: (source: string) => CalendarRange | undefined;
  /**
   * For a calendar that moves by itself and asks for the days it needs: no address waits for days then, and only another
   * filter loads a snapshot, for the days of `rangeFor`. This moves the calendar to where an address of the history says.
   */
  onPlace?: (href: string) => void;
  /** Tells the reader that a navigation failed and the calendar stayed where it was; Retry starts it again. */
  retryToast: RetryToast;
}) => {
  const active = useContext(ActiveView);
  const locale = useLocale();
  const t = useSpaceMessages();
  const expectedPath = `/app/spaces/${params.spaceId}`;
  const normalize = (href: string) => resolveCalendarNavigationHref(href, window.location.origin, expectedPath);
  const moves = params.onPlace;
  const sourceOf = moves ? calendarEntriesSource : calendarViewSource;
  const initialSource = sourceOf(params.initialSource);
  const [source, setSource] = createSignal(initialSource);
  const [preview, setPreview] = createSignal<CalendarSnapshot>(params.initialSnapshot);
  const [pending, setPending] = createSignal<PendingNavigation | null>(null);
  trackNavigation(() => pending() !== null);
  // The committed color choice: it changes with the URL alone and never waits for, or reloads, calendar data.
  const [colorBy, setColorBy] = createSignal(params.initialSnapshot.filter.colorBy);
  let committedSource = initialSource;
  let committedHref = params.initialSource;
  /**
   * Sources the committed snapshot also answers: the day, week, and month views name the focus day the reader scrolled to in the
   * URL, and the days they loaded hold it. Opening an item or going back there needs no other calendar data.
   */
  let followed = new Set<string>();
  /** The last day on screen, so Back can change the detail without moving the reader. */
  let lastFollowHref: string | null = null;
  /** The last day the view scrolled to while a navigation loaded: its commit names that day when its days hold it. */
  let scrolledWhilePending: string | null = null;
  const answersCommitted = (source: string) => source === committedSource || followed.has(source);
  /** The day a scrolled view showed (its `cd`), when `source` is the same view and `range` holds that day. */
  const dayShownIn = (href: string, source: string, range: CalendarRange) => {
    const shown = new URL(href, window.location.origin);
    const day = shown.searchParams.get("cd");
    const route = parseCalendarRoute(shown, params.dateConfig);
    if (!day || route.view !== parseCalendarRoute(new URL(source, window.location.origin), params.dateConfig).view) return null;
    const at = Date.parse(route.date);
    return Date.parse(range.from) <= at && at < Date.parse(range.to) ? day : null;
  };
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
      const snapshot = await loadSpacesViewSnapshot(
        href,
        abortSignal,
        locale(),
        untrack(() => params.rangeFor?.(href)),
      );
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
    scrolledWhilePending = null;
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
      moves?.(committedHref);
    }
    if (error instanceof SpacesViewUnavailableError) window.location.reload();
    // Back or Forward left its entry showing the committed view, so Retry puts the requested view back in that entry.
    else params.retryToast(error.message, () => start(request.href, request.history === "popstate" ? "replace" : request.history));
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
      // A calendar that moves by itself went on meanwhile, and the address already says where to.
      if (moves) copyCalendarPlace(selection, target);
      // The reader scrolled while a navigation that keeps the day loaded: the URL names the day on screen when the
      // same view's new days hold it. A navigation to another day, such as Today or the next week, names its own.
      const shownDay =
        !moves && request.keepsDay && scrolledWhilePending && dayShownIn(scrolledWhilePending, request.source, loaded.snapshot.range);
      scrolledWhilePending = null;
      if (shownDay) target.searchParams.set("cd", shownDay);
      committedSource = request.source;
      followed = new Set();
      lastFollowHref = null;
      committedHref = pathWithQuery(target);
      if (shownDay) {
        followed.add(calendarViewSource(committedHref));
        lastFollowHref = committedHref;
      }
      setColorBy(colorByOf(committedHref));
      setPreview(loaded.snapshot);
      setPending(null);
      if (request.history !== "popstate") {
        navigate(committedHref, { replace: request.history === "replace", scroll: "preserve", viewTransition: false });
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
    // A day scrolled to belongs to the navigation that loaded meanwhile; a new one names its own day.
    scrolledWhilePending = null;
    const href = normalize(rawHref);
    if (!href) {
      void swapPage(rawHref, { replace: history !== "push" });
      return;
    }
    const nextSource = sourceOf(href);
    if (answersCommitted(nextSource)) {
      if (pending()) {
        setPending(null);
        setSource(committedSource);
      }
      if (moves && history === "popstate") {
        const target = new URL(href, window.location.origin);
        const last = new URL(committedHref, window.location.origin);
        const sameStep = target.searchParams.get("cv") === last.searchParams.get("cv");
        // Back that only closes an item leaves the calendar where the reader rolled it meanwhile.
        if (sameStep && selectionKey(target) !== selectionKey(last)) copyCalendarPlace(last, target);
        else moves(href);
        committedHref = pathWithQuery(target);
        if (committedHref !== href) navigate(committedHref, { replace: true, scroll: "preserve", viewTransition: false });
        setColorBy(colorByOf(committedHref));
        reconcileSpacesDetailRoute(committedHref);
        return;
      }
      // Back or Forward that only opens or closes an item keeps the day the reader scrolled to meanwhile, and the URL
      // names that day, so a reload opens what the reader sees.
      if (history === "popstate" && lastFollowHref && calendarViewSource(lastFollowHref) !== nextSource) {
        const target = new URL(href, window.location.origin);
        const shownDay = new URL(lastFollowHref, window.location.origin).searchParams.get("cd");
        if (shownDay) target.searchParams.set("cd", shownDay);
        committedHref = pathWithQuery(target);
        navigate(committedHref, { replace: true, scroll: "preserve", viewTransition: false });
        reconcileSpacesDetailRoute(committedHref);
        setColorBy(colorByOf(committedHref));
        return;
      }
      committedHref = href;
      setColorBy(colorByOf(href));
      if (history === "replace") navigate(href, { replace: true, scroll: "preserve", viewTransition: false });
      reconcileSpacesDetailRoute(href);
      return;
    }
    if (moves && history === "popstate") moves(href);
    const route = parseCalendarRoute(new URL(nextSource, window.location.origin), params.dateConfig);
    const committedRoute = parseCalendarRoute(new URL(calendarViewSource(committedHref), window.location.origin), params.dateConfig);
    // The tray comes with the snapshot like the items, so the row waits empty for it: tasks of the old filter may not
    // answer the new one, and their links would name a route the page has not reached, so opening one would load the
    // whole page instead of its detail.
    setPreview((snapshot) => ({ ...snapshot, ...route, items: [], tray: null }));
    setPending({
      id: ++nextNavigationId,
      href,
      source: nextSource,
      // A replacing change, such as a filter, during a pending push still adds that push's entry, so Back returns.
      history: history === "replace" && pending()?.history === "push" ? "push" : history,
      started: false,
      selection: selectionKey(new URL(window.location.href)),
      keepsDay: route.view === committedRoute.view && route.date === committedRoute.date,
    });
    setSource(nextSource);
  };

  onMount(() => {
    committedHref = pathWithQuery(new URL(window.location.href));
    const rememberDetailSelection = () => {
      const href = pathWithQuery(new URL(window.location.href));
      if (answersCommitted(sourceOf(href))) committedHref = href;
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
    navigateHref: (href: string) => start(href, "push"),
    open: (href: string, options: { replace?: boolean } = {}) => start(href, options.replace ? "replace" : "push"),
    /**
     * The day, week, or month view scrolled to another day of the days it loaded: the URL names that day from now on, so a
     * reload or a shared link opens there, and the open item's detail keeps it. While a navigation that keeps the
     * day loads, such as a filter change, the last such day waits for its commit, which names it when its days hold
     * it. A navigation to another day names its own.
     */
    follow: (rawHref: string, options: { push?: boolean } = {}) => {
      if (!active.enabled() || !active.owns(new URL(window.location.href))) return;
      const href = normalize(rawHref);
      if (!href) return;
      if (moves) {
        // While another filter loads, the committed address takes over the place alone: it is where a failure returns to.
        const target = new URL(pending() ? committedHref : href, window.location.origin);
        copyCalendarPlace(new URL(href, window.location.origin), target);
        committedHref = pathWithQuery(target);
        navigate(href, { replace: !options.push, scroll: "manual", viewTransition: false });
        reconcileSpacesDetailRoute(href);
        return;
      }
      if (pending()) {
        scrolledWhilePending = href;
        return;
      }
      followed.add(calendarViewSource(href));
      lastFollowHref = href;
      committedHref = href;
      navigate(href, { replace: true, scroll: "manual", viewTransition: false });
      reconcileSpacesDetailRoute(href);
    },
  };
};
