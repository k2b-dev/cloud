import { swapPage } from "@k2b/ssr/nav";
import type { Recurrence } from "@/contracts";

export const SPACES_DETAIL_NAVIGATION_EVENT = "spaces-detail-navigation";
export const SPACES_DETAIL_STEP_EVENT = "spaces-detail-step";
export const SPACES_DETAIL_STATE_EVENT = "spaces-detail-state";
export const SPACES_DATA_INVALIDATED_EVENT = "spaces-data-invalidated";
export const SPACES_ROUTE_FILTER_EVENT = "spaces-route-filter";
export const SPACES_ROUTE_FILTER_REQUEST_EVENT = "spaces-route-filter-request";
const SPACES_FILTER_CHANGE_EVENT = "spaces-filter-change";

export type SpacesRouteFilterState = {
  view: "list" | "table" | "kanban";
  source: string;
  requestedSource: string;
  busy: boolean;
  searchReset: number;
  total?: number;
};
export type SpacesFilterChange = { href: string; resetSearch?: boolean };

export const requestSpacesFilterChange = (change: SpacesFilterChange) => {
  window.dispatchEvent(new CustomEvent<SpacesFilterChange>(SPACES_FILTER_CHANGE_EVENT, { detail: change }));
};

export const publishSpacesRouteFilter = (state: SpacesRouteFilterState) => {
  window.dispatchEvent(new CustomEvent<SpacesRouteFilterState>(SPACES_ROUTE_FILTER_EVENT, { detail: state }));
};

/** The route keeps ownership of loading, history and recovery; the head only requests changes. */
export const subscribeToSpacesFilterChanges = (open: (href: string) => void, resetSearch: () => void, publish: () => void) => {
  const onChange = (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const change: SpacesFilterChange = event.detail;
    open(change.href);
    if (change.resetSearch) resetSearch();
  };
  window.addEventListener(SPACES_FILTER_CHANGE_EVENT, onChange);
  window.addEventListener(SPACES_ROUTE_FILTER_REQUEST_EVENT, publish);
  return () => {
    window.removeEventListener(SPACES_FILTER_CHANGE_EVENT, onChange);
    window.removeEventListener(SPACES_ROUTE_FILTER_REQUEST_EVENT, publish);
  };
};

export type SpacesDetailNavigation = {
  href: string;
  itemId: string | null;
  occurrenceId: string | null;
  history?: "push" | "replace" | "none";
  reconcile?: true;
};

export type SpacesDetailState = {
  itemId: string | null;
  occurrenceId: string | null;
  selectionId: string | null;
};

export type SpacesDataDomain = "view" | "detail" | "wormholes";
export type SpacesDataInvalidation = {
  domains: SpacesDataDomain[];
  cursor: string | null;
  itemId: string | null;
  cover: (promise: Promise<void>) => void;
};

const routeKeyWithoutItem = (url: URL) => {
  const params = new URLSearchParams(url.search);
  params.delete("item");
  params.delete("occurrence");
  params.sort();
  return `${url.pathname}?${params.toString()}`;
};

export const resolveCalendarNavigationHref = (href: string, origin: string, expectedPath: string): string | null => {
  try {
    const target = new URL(href, origin);
    if (target.origin !== origin || target.pathname !== expectedPath) return null;
    return `${target.pathname}${target.search}`;
  } catch {
    return null;
  }
};

export const isDetailOnlySpacesNavigation = (currentHref: string, targetHref: string, origin: string) => {
  const current = new URL(currentHref, origin);
  const target = new URL(targetHref, origin);
  return target.origin === current.origin && routeKeyWithoutItem(target) === routeKeyWithoutItem(current);
};

export const publishSpacesDetailState = (detail: SpacesDetailState) => {
  window.dispatchEvent(new CustomEvent<SpacesDetailState>(SPACES_DETAIL_STATE_EVENT, { detail }));
};

export const shouldInvalidateSpacesDetail = (selectedItemId: string | null, invalidatedItemId: string | null) =>
  invalidatedItemId === null || selectedItemId === invalidatedItemId;

let saving: Promise<void> | undefined;
let refreshing: Promise<void> | undefined;
/** A change of this person that the page shows before the server has answered, such as a dragged event. */
export const coverSpacesWrite = (write: Promise<unknown>) => {
  const settled: Promise<void> = write
    .catch(() => undefined)
    .then(() => {
      if (saving === settled) saving = undefined;
    });
  saving = settled;
};
/**
 * Waits until the page has read this person's own last change; undefined when nothing is on its way. A form that opened
 * before would hold the event from before that change, and its save would be refused as if somebody else had made it.
 */
export const ownChangeRead = (): Promise<void> | undefined =>
  saving || refreshing
    ? (async () => {
        await saving;
        await refreshing;
      })()
    : undefined;

/** How a series of events repeats and when it starts; null for an event that does not repeat. */
export type SeriesState = Pick<Recurrence, "rrule" | "dtstart"> | null;
/** A change of this person to the time or repetition of an item: what they saw, and what the server saved. */
export type OwnSeriesChange = { itemId: string; was: SeriesState; now: SeriesState };
const SPACES_OWN_SERIES_CHANGE_EVENT = "spaces-own-series-change";
/** Own changes that no completed read has brought to the page yet, oldest first. */
let unreadSeriesChanges: OwnSeriesChange[] = [];
export const ownSeriesChangesUnread = (): readonly OwnSeriesChange[] => unreadSeriesChanges;

/** Tells the calendar what this person saved, which counts as seen although the calendar still shows the time before. */
export const publishOwnSeriesChange = (itemId: string, was: SeriesState, now: SeriesState) => {
  const change: OwnSeriesChange = { itemId, was, now };
  unreadSeriesChanges.push(change);
  window.dispatchEvent(new CustomEvent<OwnSeriesChange>(SPACES_OWN_SERIES_CHANGE_EVENT, { detail: change }));
};

export const subscribeToOwnSeriesChanges = (changed: (change: OwnSeriesChange) => void) => {
  const onChange = (event: Event) => changed((event as CustomEvent<OwnSeriesChange>).detail);
  window.addEventListener(SPACES_OWN_SERIES_CHANGE_EVENT, onChange);
  return () => window.removeEventListener(SPACES_OWN_SERIES_CHANGE_EVENT, onChange);
};

export const invalidateSpacesData = (
  domains: SpacesDataDomain[] = ["view", "detail"],
  cursor: string | null = null,
  itemId: string | null = null,
) => {
  const coverage: Promise<void>[] = [];
  const saved = new Set(unreadSeriesChanges);
  const detail: SpacesDataInvalidation = {
    domains,
    cursor,
    itemId,
    cover: (promise) => coverage.push(promise),
  };
  window.dispatchEvent(new CustomEvent<SpacesDataInvalidation>(SPACES_DATA_INVALIDATED_EVENT, { detail }));
  const covered = Promise.all(coverage).then(() => {
    unreadSeriesChanges = unreadSeriesChanges.filter((change) => !saved.has(change));
  });
  const settled: Promise<void> = covered
    .catch(() => undefined)
    .then(() => {
      if (refreshing === settled) refreshing = undefined;
    });
  refreshing = settled;
  return covered;
};

export const subscribeToSpacesDataInvalidation = (
  domains: SpacesDataDomain[],
  invalidate: (invalidation: { cursor: string | null; itemId: string | null }) => Promise<void>,
) => {
  let subscribed = true;
  const onInvalidated = (event: Event) => {
    const detail = (event as CustomEvent<SpacesDataInvalidation>).detail;
    if (!detail || !domains.some((domain) => detail.domains.includes(domain))) return;
    // A query disposed during its refresh (a board column rebuilt from the new
    // snapshot, a detail that closed) no longer shows data, so its rejection
    // leaves nothing uncovered.
    detail.cover(
      // Preserve event identity so subscribers can share work for this invalidation.
      invalidate(detail).catch((error: unknown) => {
        if (subscribed) throw error;
      }),
    );
  };
  window.addEventListener(SPACES_DATA_INVALIDATED_EVENT, onInvalidated);
  return () => {
    subscribed = false;
    window.removeEventListener(SPACES_DATA_INVALIDATED_EVENT, onInvalidated);
  };
};

const publishDetailNavigation = (target: URL, history: "push" | "replace" | "none", reconcile?: true) => {
  window.dispatchEvent(
    new CustomEvent<SpacesDetailNavigation>(SPACES_DETAIL_NAVIGATION_EVENT, {
      detail: {
        href: `${target.pathname}${target.search}`,
        itemId: target.searchParams.get("item"),
        occurrenceId: target.searchParams.get("occurrence"),
        history,
        reconcile,
      },
    }),
  );
};

/** Reconciles the detail island after another controller has already committed browser history. */
export const reconcileSpacesDetailRoute = (href: string) => {
  publishDetailNavigation(new URL(href, window.location.origin), "none", true);
};

/**
 * The open pane owns an item change. For other destinations the server supplies the next workspace in the Cloud shell.
 */
export const requestSpacesRouteNavigation = (href: string, options: { replace?: boolean; scroll?: unknown } = {}) => {
  const current = new URL(window.location.href);
  const target = new URL(href, window.location.origin);
  if (isDetailOnlySpacesNavigation(current.href, target.href, current.origin)) {
    publishDetailNavigation(target, options.replace ? "replace" : "push");
    return;
  }

  void swapPage(target.href, { replace: options.replace });
};

/**
 * Opens the item a link names in the detail of the page as it stands. A view that keeps its own place in the URL,
 * such as the calendar's day while the reader scrolls, links items from a place it may have left since.
 */
export const requestSpacesDetailNavigation = (href: string, options: { replace?: boolean; scroll?: unknown } = {}) => {
  const target = new URL(href, window.location.origin);
  const current = new URL(window.location.href);
  for (const key of ["item", "occurrence"]) {
    const value = target.searchParams.get(key);
    if (value === null) current.searchParams.delete(key);
    else current.searchParams.set(key, value);
  }
  requestSpacesRouteNavigation(`${current.pathname}${current.search}`, options);
};

/** J or K in the open detail; the view that shows the items answers with the link it opened, or true for a virtual row. */
export type SpacesDetailStep = {
  direction: 1 | -1;
  itemId: string | null;
  occurrenceId: string | null;
  target?: HTMLAnchorElement | true;
};

/** Asks the current view for the next or previous visible item and returns a truthy result when the view opened one. */
export const requestSpacesDetailStep = (direction: 1 | -1, selection: { itemId: string | null; occurrenceId: string | null }) => {
  const detail: SpacesDetailStep = { direction, ...selection };
  window.dispatchEvent(new CustomEvent<SpacesDetailStep>(SPACES_DETAIL_STEP_EVENT, { detail }));
  return detail.target;
};

/** Whether the focus has nowhere to be: the element that had it left the page or the layout. */
const focusLost = () => document.activeElement === null || document.activeElement === document.body;

/**
 * Whether a link shows wherever its pane shows: a table has a second set of rows for the phone, hidden on a wide
 * screen and the other way round. The pane itself may be hidden while the detail is the page on the phone.
 */
const shownInPane = (link: HTMLElement) => {
  for (let element = link.parentElement; element && element.dataset.k2Part !== "Pane"; element = element.parentElement)
    if (getComputedStyle(element).display === "none") return false;
  return getComputedStyle(link).display !== "none";
};

/**
 * Steps through loaded table rows or the view's visible links in DOM order, without wrapping. A
 * selection the view does not show starts at its first or last link. The step replaces the history entry, so Back
 * leaves the detail instead of replaying every step. Clicks remember the selected copy of duplicate items.
 *
 * The focus follows the step: from a link of the view it moves to the next one, which scrolls into view. Where the
 * view gives way to the open item (the phone), its link has no place to take the focus; when the item closes with the
 * focus nowhere, the link of the item shown last takes it and scrolls into view, so the reader is back where they went.
 */
export const subscribeToSpacesDetailStep = (
  source: (() => HTMLAnchorElement[]) | { rows: () => readonly { id: string }[]; reveal: (id: string) => void; focused: () => boolean },
  opened?: (link: HTMLAnchorElement) => void,
) => {
  const links = typeof source === "function" ? source : () => [];
  const table = typeof source === "function" ? undefined : source;
  let lastOpened: HTMLAnchorElement | undefined;
  // The item open when the view starts listening: its first state may have gone out before.
  const start = new URL(window.location.href).searchParams;
  let shown: Omit<SpacesDetailState, "selectionId"> = { itemId: start.get("item"), occurrenceId: start.get("occurrence") };
  const matches = (link: HTMLAnchorElement, selection: { itemId: string | null; occurrenceId: string | null }) => {
    const url = new URL(link.href, window.location.origin);
    return url.searchParams.get("item") === selection.itemId && url.searchParams.get("occurrence") === selection.occurrenceId;
  };
  const reveal = (link: HTMLAnchorElement) => {
    link.focus({ preventScroll: true });
    link.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const onClick = (event: Event) => {
    const anchor = event.target instanceof Element ? event.target.closest("a") : null;
    if (anchor && links().includes(anchor)) lastOpened = anchor;
  };
  /** The visible links and the one that stands for the selection: the focused copy, the one clicked last, or the first. */
  const locate = (selection: { itemId: string | null; occurrenceId: string | null }) => {
    const visible = links().filter(shownInPane);
    const matching = visible.filter((link) => matches(link, selection));
    const current =
      matching.find((link) => link.contains(document.activeElement)) ?? matching.find((link) => link === lastOpened) ?? matching[0];
    return { visible, current };
  };
  const onStep = (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const detail: SpacesDetailStep = event.detail;
    if (!detail || detail.target) return;
    if (table) {
      const rows = table.rows();
      const index = rows.findIndex((row) => row.id === detail.itemId);
      const next = rows[index >= 0 ? index + detail.direction : detail.direction === 1 ? 0 : rows.length - 1];
      if (!next) return;
      const fromView = table.focused();
      detail.target = true;
      requestSpacesDetailNavigation(`?item=${encodeURIComponent(next.id)}`, { replace: true });
      if (fromView) table.reveal(next.id);
      return;
    }
    const { visible, current } = locate(detail);
    const index = current ? visible.indexOf(current) + detail.direction : detail.direction === 1 ? 0 : visible.length - 1;
    const next = visible[index];
    const href = next?.getAttribute("href");
    if (!next || !href) return;
    const fromView = visible.some((link) => link.contains(document.activeElement));
    opened?.(next);
    requestSpacesRouteNavigation(href, { replace: true, scroll: "preserve" });
    lastOpened = next;
    detail.target = next;
    if (fromView && next.getClientRects().length > 0) reveal(next);
  };
  const onState = (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const state: SpacesDetailState | null = event.detail;
    if (!state) return;
    const closed = shown.itemId && !state.itemId ? shown : null;
    shown = state;
    if (!closed) return;
    // After the detail's own hand-back to what opened it, which runs first.
    requestAnimationFrame(() => {
      if (!focusLost()) return;
      if (table && closed.itemId) return table.reveal(closed.itemId);
      const visible = links().filter((link) => matches(link, closed) && link.getClientRects().length > 0);
      const link = visible.find((entry) => entry === lastOpened) ?? visible[0];
      if (link) reveal(link);
    });
  };
  window.addEventListener(SPACES_DETAIL_STEP_EVENT, onStep);
  window.addEventListener(SPACES_DETAIL_STATE_EVENT, onState);
  if (!table) document.addEventListener("click", onClick, true);
  return () => {
    window.removeEventListener(SPACES_DETAIL_STEP_EVENT, onStep);
    window.removeEventListener(SPACES_DETAIL_STATE_EVENT, onState);
    document.removeEventListener("click", onClick, true);
  };
};
