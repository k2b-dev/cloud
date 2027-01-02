import type { InfiniteQueryResult } from "@k2b/stdlib/solid";
import { createVirtualizer, type VirtualItem } from "@ui-sdk/core";
import {
  batch,
  createComputed,
  createEffect,
  createMemo,
  createSelector,
  createSignal,
  on,
  onCleanup,
  onMount,
  sharedConfig,
  untrack,
} from "solid-js";
import { isServer } from "solid-js/web";
import { announce } from "../announce";
import { heights } from "../tokens";
import { layerOrigin } from "./layer-origin";
import { listMoved, searchUsedAbove } from "./search-use";

/** The app owns query pages and rows; UI consumes only its continuation state. */
export type VirtualPaging = Pick<InfiniteQueryResult<unknown>, "hasMore" | "loadingMore" | "error" | "loadMore"> & {
  /** Return true while older rows are available. Resolve after prepending them, reject on failure. */
  hasPrevious?: () => boolean;
  loadPrevious?: () => Promise<void>;
};

/** What a `ref` of a `VirtualList` or a `Table` can do. */
export type RowsHandle = {
  /**
   * Brings the loaded row with this `rowKey` into view, from however far outside the rows drawn, by the least scroll
   * that shows it whole, and puts the focus on it: its chevron, link or button, else the row itself. A key of no loaded
   * row changes nothing. Returns whether the row was found.
   */
  reveal: (rowKey: string) => boolean;
};

/**
 * A revealed row takes the focus now, or once the window has drawn it: right after the current update (a reveal inside
 * a batch or an effect, or one that scrolled first, whose window keeps its offset and focus until then), else in the
 * next frame, unless the focus moved meanwhile to another place than the page.
 */
export const focusSoon = (focus: () => boolean) => {
  if (focus()) return;
  queueMicrotask(() => {
    if (focus()) return;
    const before = document.activeElement;
    requestAnimationFrame(() => {
      const now = document.activeElement;
      if (now === before || !now || now === document.body) focus();
    });
  });
};

// A table frame scrolls sideways even when it grows to the full height of its table. In that case a
// descendant extending below the last row can add scroll height without constraining the window.
export const overflowsVertically = (element: HTMLElement, tolerance = 0) => {
  if (element.scrollHeight <= element.clientHeight + tolerance) return false;
  if (!element.classList.contains("k2-table-scroll")) return true;
  const table = element.querySelector<HTMLElement>(":scope > .k2-table");
  if (!table) return true;
  const style = getComputedStyle(element);
  return table.offsetHeight + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) > element.clientHeight + tolerance;
};

/** The element shows, at least in part: inside the page's view and inside every ancestor that clips it. */
export const shows = (element: Element | null | undefined) => {
  if (!element?.isConnected) return false;
  const box = element.getBoundingClientRect();
  let top = Math.max(box.top, 0);
  let bottom = Math.min(box.bottom, window.innerHeight);
  for (let at = element.parentElement; at && bottom > top; at = at.parentElement) {
    if (getComputedStyle(at).overflowY === "visible") continue;
    const clip = at.getBoundingClientRect();
    top = Math.max(top, clip.top);
    bottom = Math.min(bottom, clip.bottom);
  }
  return bottom > top;
};

// This governs UI prefetch and feedback only: query.createInfinite still owns all pages and requests.
export const useVirtualPaging = <T>(options: {
  rows: () => readonly T[];
  key: (row: T, index: number) => string;
  paging: () => VirtualPaging | undefined;
  restoring: () => boolean;
  loaded: (count: number) => string;
  /** Skip a collapsed group's continuation. If the entire page is folded, focus its last group's toggle. */
  folded?: (row: T, index: number) => boolean;
  /**
   * Focuses the first row a retry brought, in the frame after its page came: into view (the list's `reveal`) when the
   * end row stood in view as the page came (`scroll`) and the row still `shows`, else only a drawn row, without
   * scrolling. A person who scrolled in that moment keeps their place (#6026).
   */
  focus?: (rowKey: string, scroll: boolean) => void;
}) => {
  const [waiting, setWaiting] = createSignal(false);
  const [stopped, setStopped] = createSignal(false);
  let pending = false;
  let anchor: string | undefined;
  let count = 0;
  let silent = false;
  let empty = 0;
  let frame = 0;
  let focusFrame = 0;
  let previousPaging: VirtualPaging | undefined;
  let previousRows: readonly T[] | undefined;
  let first: string | undefined;
  let recordedCount = 0;
  let replaced = false;
  // A retry from the end row keeps the focus on that row while the page loads (its Retry button goes): `end`, the
  // rows it waits behind, and whether the end row still stands in view (the person may have scrolled away).
  let held: { end: HTMLElement; rows: number; view: boolean; seen: IntersectionObserver } | undefined;
  const letGo = () => {
    held?.seen.disconnect();
    held?.end.removeAttribute("tabindex");
    held = undefined;
  };
  const cancelFrame = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (focusFrame) cancelAnimationFrame(focusFrame);
    focusFrame = 0;
    setWaiting(false);
  };
  // Capture the successful retry before prefetch can start another page in this update. Waiting for
  // an idle render would make a later request decide when (and whether) the new row receives focus.
  const focusPage = (all: readonly T[]) => {
    if (!held || all.length <= held.rows) return;
    const { end, rows, view } = held;
    letGo();
    const first = options.key(all[rows]!, rows);
    // The window draws the new rows now and keeps its offset in a microtask after this update.
    focusFrame = requestAnimationFrame(() => {
      focusFrame = 0;
      const now = document.activeElement;
      if (now && now !== end && now !== document.body) return;
      const current = options.rows();
      if (current.length <= rows || options.key(current[rows]!, rows) !== first) return;
      let index = rows;
      while (index + 1 < Math.min(all.length, current.length) && options.folded?.(current[index]!, index)) index++;
      options.focus?.(options.key(current[index]!, index), view);
    });
  };
  createComputed(() => {
    const paging = options.paging();
    const rows = options.rows();
    const nextFirst = rows.length ? options.key(rows[0]!, 0) : undefined;
    const loading = paging?.loadingMore() ?? false;
    // An idle replacement also distinguishes two empty first pages when the query object stays the same.
    const idleReplacement = previousRows !== undefined && rows !== previousRows && !pending && !loading;
    if (paging !== previousPaging || nextFirst !== first || rows.length < recordedCount || idleReplacement) {
      empty = 0;
      setStopped(false);
      cancelFrame();
      letGo();
      if (pending) replaced = true;
    }
    previousPaging = paging;
    previousRows = rows;
    first = nextFirst;
    recordedCount = rows.length;
    if (loading && !pending) {
      count = rows.length;
      anchor = count ? options.key(rows[count - 1]!, count - 1) : undefined;
      silent = untrack(options.restoring);
      replaced = false;
    } else if (pending && !loading && !paging?.error()) {
      // Only scan the appended suffix. A missing anchor belongs to a replaced range, not a loaded page.
      let added = 0;
      while (added < rows.length && options.key(rows[rows.length - 1 - added]!, rows.length - 1 - added) !== anchor) added++;
      if (anchor !== undefined && added === rows.length) added = 0;
      if (added && !replaced) focusPage(rows);
      if (added && !silent && !untrack(options.restoring)) announce(options.loaded(added));
      if (!replaced && rows.length <= count) {
        empty++;
        // Cached empty pages must yield to painting/input, even while the sentinel stays in range.
        setWaiting(true);
        if (empty >= 10) setStopped(true);
        frame = requestAnimationFrame(() => {
          frame = 0;
          setWaiting(false);
        });
      } else empty = 0;
    }
    pending = loading;
  });
  onCleanup(() => {
    if (frame) cancelAnimationFrame(frame);
    if (focusFrame) cancelAnimationFrame(focusFrame);
    held?.seen.disconnect();
  });
  const failed = () => stopped() || Boolean(options.paging()?.error());
  // On failure wait for the Retry button to be mounted again.
  createEffect(() => {
    if (!failed() || options.paging()?.loadingMore() || !held) return;
    const { end } = held;
    if (document.activeElement === end) end.querySelector<HTMLElement>("button")?.focus();
    letGo();
  });
  const load = () => {
    const paging = options.paging();
    if (!paging || paging.loadingMore() || waiting() || failed()) return;
    return batch(() => paging.loadMore());
  };
  return {
    failed,
    waiting,
    load,
    /** Loads the failed page again; `end`, the end row, keeps the focus that stood on its Retry. */
    retry: (end?: HTMLElement) => {
      if (end?.contains(document.activeElement)) {
        letGo();
        const seen = new IntersectionObserver((entries) => {
          if (held) held.view = entries.at(-1)!.isIntersecting;
        });
        seen.observe(end);
        held = { end, rows: options.rows().length, view: true, seen };
        end.tabIndex = -1;
        end.focus({ preventScroll: true });
      }
      return batch(() => {
        cancelFrame();
        empty = 0;
        setStopped(false);
        return options.paging()?.loadMore();
      });
    },
  };
};

// Four rows each side bound row creation per scroll. One focused row and one sticky head may be retained outside it.
export const VIRTUAL_OVERSCAN = 4;
// Fetch one phone screen ahead, independent of page size or the speed of the connection.
export const VIRTUAL_PREFETCH_PX = 600;
/** Server markup and hydration share this height. A fresh browser render can start with a shorter viewport. */
export const VIRTUAL_FIRST_VIEW_PX = 1_600;

// The status-height failure owns its compact control and touch target; loading reserves three real rows. The end is the
// list's last box and stands at least this tall (`min-height`): a failure whose words wrap in a narrow pane grows it, and
// nothing after it moves, so the engine needs no measure of it (#6131).
export const virtualTailHeight = (rowHeight: number, failed: boolean) => (failed ? heights.status : 3 * rowHeight);

/** Variable slots in lists and tables share the mounted measurements. Estimates for unseen rows belong to the caller. */
export const useRowHeights = (element: () => HTMLElement | undefined, positions: () => ReadonlyMap<string, number>) => {
  // Drawn heights by key; a new width (the phone layout) measures again.
  const measured = new Map<string, number>();
  let measuredWidth: number | undefined;
  const [version, setVersion] = createSignal(0);
  let previous: ReadonlyMap<string, number> | undefined;
  const measure = () => {
    const root = element();
    if (!root) return;
    const width = root.getBoundingClientRect().width;
    let changed = false;
    if (width !== measuredWidth) {
      changed = measured.size > 0;
      measured.clear();
      measuredWidth = width;
    }
    const keys = positions();
    if (previous !== keys) {
      for (const key of measured.keys()) if (!keys.has(key)) measured.delete(key);
      previous = keys;
    }
    for (const row of root.querySelectorAll<HTMLElement>(":scope > [data-virtual-key]")) {
      const height = row.getBoundingClientRect().height;
      const key = row.dataset.virtualKey!;
      // a row out of the page's layout (hidden) says nothing about its height
      if (!height || Math.abs((measured.get(key) ?? 0) - height) < 0.5) continue;
      measured.set(key, height);
      changed = true;
    }
    if (changed) setVersion((value) => value + 1);
  };
  const get = (key: string) => {
    version();
    return measured.get(key);
  };
  return { measure, get };
};

/**
 * Drawn heights of a table's rows and group heads, by item (an item stays the same object while its key stays): a row
 * whose words wrap stands taller than its estimate, and the window places it by what it drew, so rows that leave the
 * window above the view move nothing in it (#5962). A row not drawn yet takes its estimate scaled by how the drawn rows
 * of the same estimate compare to it, as `VirtualTableBody` does. A new width measures again.
 */
export const useDrawnHeights = <Item extends object>(options: {
  root: () => HTMLElement | undefined;
  /** The drawn rows under the root, each with its index in `items` as `data-virtual-index`. */
  rows: string;
  items: () => readonly Item[];
  estimate: (item: Item) => number;
  measures: (item: Item) => boolean;
  /** Whether rows are measured; otherwise each stands at its estimate. */
  enabled: () => boolean;
  /** The box that scrolls the root now. */
  scroller: (root: HTMLElement) => Element | undefined;
}) => {
  let drawn = new WeakMap<Item, number>();
  let drawnWidth: number | undefined;
  const [version, setVersion] = createSignal(0);
  const scale = createMemo(() => {
    version();
    const sums = new Map<number, [number, number]>();
    if (!options.enabled()) return sums;
    for (const item of options.items()) {
      const height = drawn.get(item);
      if (height === undefined) continue;
      const estimate = options.estimate(item);
      const sum = sums.get(estimate) ?? [0, 0];
      sums.set(estimate, [sum[0] + height, sum[1] + estimate]);
    }
    return sums;
  });
  /** Where the window places an item: by its drawn height, else by its (scaled) estimate. */
  const height = (item: Item) => {
    version();
    const estimate = options.estimate(item);
    if (!options.enabled()) return estimate;
    const sum = options.measures(item) && scale().get(estimate);
    return drawn.get(item) ?? (sum ? (estimate * sum[0]) / sum[1] : estimate);
  };
  const measure = () => {
    const root = options.root();
    if (!root || !options.enabled()) return;
    const width = root.getBoundingClientRect().width;
    // a form of the table out of the page's layout (hidden) keeps the heights it was last seen with
    if (!width) return;
    let changed = false;
    /** The heights the rows are placed by until this measure, also those of the width before. */
    const known = drawn;
    if (width !== drawnWidth) {
      changed = drawnWidth !== undefined;
      drawn = new WeakMap();
      drawnWidth = width;
    }
    const all = options.items();
    /** How much taller the rows stand than they were placed: the page shows it already, the window not yet. */
    let grown = 0;
    for (const row of root.querySelectorAll<HTMLElement>(options.rows)) {
      const item = all[Number(row.dataset.virtualIndex)];
      if (!item || !options.measures(item)) continue;
      const stands = row.getBoundingClientRect().height;
      // a row out of the page's layout (hidden) says nothing about its height
      if (!stands) continue;
      const placed = known.get(item) ?? untrack(() => height(item));
      drawn.set(item, stands);
      grown += stands - placed;
      // one that stands as it was placed moves nothing
      if (Math.abs(placed - stands) >= 0.5) changed = true;
    }
    if (!changed) return;
    // A view at the end the window laid out, when the rows drawn there stand taller (a jump to the end): the end moves
    // down by that, and the view goes with it once the window stands, as the window keeps its top row in place. A list
    // that showed all of its rows stands at its start, not at its end: it stays there when they grow
    const view = options.scroller(root);
    const ending = view && view.scrollTop > 0 && grown >= 0.5 && view.scrollTop + view.clientHeight >= view.scrollHeight - grown - 1;
    setVersion((value) => value + 1);
    // a microtask later than the window's own: it restores the offset it held once its new window stands, and it may
    // queue that in the same flush after this one
    if (ending)
      queueMicrotask(() =>
        queueMicrotask(() => {
          view.scrollTop = view.scrollHeight;
        }),
      );
  };
  return { height, measure };
};

export type VirtualOptions = {
  /** Show this loaded row below any sticky headings, unless a saved place takes precedence. */
  initialKey?: string;
  /**
   * Names what the list shows, and the list keeps its place (offset and loaded count, never domain data) under it for
   * reload and Back. Derive it from everything that changes the rows, such as the route, a folder's ID or a filter: two
   * lists, or two states of one list, with the same key share one place. When it changes, the list keeps its last look
   * under the old key and comes back to the place under the new one. Session storage keeps the latest 50 places.
   * Omit it for rows that exist only in the browser (what the person added on this page): a reload starts them anew, so
   * a stored place would be one of other rows; without it the list neither stores nor restores a place.
   */
  restoreKey?: string;
};

/**
 * While a stored place waits for its rows, only what scrolls the list gives it up (`abandon` in `useVirtualRows`): the
 * wheel, a touch, a press on the scrollbar, and these keys on the list's own rows, or the same keys and Space on the
 * scroller itself (the page's body when the document scrolls). The place's own scroll writes are no such signal, so
 * the engine never has to tell them apart from a person's.
 */
const ROW_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);
const SCROLL_KEYS = new Set([...ROW_KEYS, " "]);
/**
 * Inside the list, what keeps those keys for itself: text, choices and what opens a popup. A row's link or button
 * keeps no arrow key (the list moves from row to row, or the browser scrolls), so a key on it gives the place up.
 */
const OWN_KEYS =
  "input:not(.k2-mark-input), textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=combobox], [role=slider], [role=spinbutton], [aria-haspopup]:not([aria-haspopup=false])";
/** An open overlay: its keys, wheel and touches are its own, also over a list that the document scrolls. */
const OVERLAY = "dialog, [role=dialog], [role=alertdialog], [popover], [role=menu], [role=listbox]";
/** Session storage of the places: one entry per `restoreKey`, and the keys from the oldest to the latest. */
const PLACES = "k2-virtual";
/**
 * A place is of use while what it belongs to can come back with Back and Forward, and browsers keep a tab's history to
 * 50 entries.
 */
const KEPT_PLACES = 50;
/**
 * A place: the offset, how many rows the list held, and the row at its top by key with how far into it (`at`). The
 * offset alone lands elsewhere once rows above come back with other heights than their estimates; the row does not.
 */
type Place = { offset: number; count: number; row?: string | number; at?: number };
const isPlace = (value: unknown): value is Place =>
  typeof value === "object" &&
  value !== null &&
  "offset" in value &&
  "count" in value &&
  typeof value.offset === "number" &&
  Number.isFinite(value.offset) &&
  value.offset >= 0 &&
  typeof value.count === "number" &&
  Number.isSafeInteger(value.count) &&
  value.count >= 0;
const placeOf = (key?: string): Place | undefined => {
  if (!key) return undefined;
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(`${PLACES}:${key}`) ?? "null");
    if (!isPlace(stored)) return undefined;
    const { row, at } = stored;
    const anchored = (typeof row === "string" || typeof row === "number") && typeof at === "number" && Number.isFinite(at);
    return anchored ? { offset: stored.offset, count: stored.count, row, at } : { offset: stored.offset, count: stored.count };
  } catch {
    // Storage is optional. A missing or unreadable place falls back to the initial row.
    return undefined;
  }
};
const keepPlace = (key: string, place: Place) => {
  sessionStorage.setItem(`${PLACES}:${key}`, JSON.stringify(place));
  const stored: unknown = JSON.parse(sessionStorage.getItem(PLACES) ?? "[]");
  const order = Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === "string" && entry !== key) : [];
  order.push(key);
  for (const old of order.splice(0, Math.max(0, order.length - KEPT_PLACES))) sessionStorage.removeItem(`${PLACES}:${old}`);
  sessionStorage.setItem(PLACES, JSON.stringify(order));
};

/** Solid adapter for ui-sdk's one virtualizer; adds restoration, sticky heads and fixed-distance paging. */
export const useVirtualRows = (options: {
  count: () => number;
  /** Stable item identity lets a focused row move without losing its retained place outside the window. */
  key?: (index: number) => unknown;
  height: (index: number) => number;
  /** A persistent continuation row follows the recycled data, with its own estimate in the same engine. */
  endHeight?: () => number;
  root: () => HTMLElement | undefined;
  enabled?: () => boolean;
  /** Observe the viewport for endless trees that keep all their loaded rows mounted. */
  observe?: () => boolean;
  sticky?: (index: number) => boolean;
  /** While a table edits one row, keep that row in the same slot as the focused row, including during popup transitions. */
  editing?: () => string | undefined;
  restoreKey?: () => string | undefined;
  initialKey?: () => string | undefined;
  paging?: () => VirtualPaging | undefined;
  more?: () => boolean;
  load?: () => void;
  failed?: () => boolean;
  loading?: () => boolean;
  measure?: () => void;
}) => {
  const [client, setClient] = createSignal(false);
  const [mounted, setMounted] = createSignal(false);
  const [visible, setVisible] = createSignal(false);
  /**
   * Whether the list was in sight once. Out of sight again (a tab that shows other content), it keeps its last window,
   * its rows and spacers, so it shows again as it was in the very frame it shows, without drawing anything new there.
   */
  const drawn = createMemo<boolean>((before) => before || visible(), false);
  const [view, setView] = createSignal({ offset: 0, top: 0, height: 0 });
  const [focus, setFocus] = createSignal<{ index: number; key: unknown }>();
  const positions = createMemo(() => {
    const keys = new Map<unknown, number>();
    if (options.key) for (let index = 0; index < options.count(); index++) keys.set(options.key(index), index);
    return keys;
  });
  const focusIndex = createMemo(() => {
    const editing = options.editing?.();
    if (editing !== undefined) return positions().get(editing);
    const active = focus();
    return active ? (options.key ? positions().get(active.key) : active.index) : undefined;
  });
  const [snapshot, setSnapshot] = createSignal<VirtualItem[]>([]);
  const [restore, setRestore] = createSignal<Place>();
  const enabled = () => options.enabled?.() !== false;
  /** Where each item starts in the list, by the very heights the engine lays it out with. */
  const starts = createMemo(() => {
    const out: number[] = [];
    let start = 0;
    for (let index = 0; index < options.count(); index++) {
      out.push(start);
      start += options.height(index);
    }
    return out;
  });
  // Keep the head of the first row in the overscan, even when the next group is already stuck.
  // Scrolling back can expose those rows before the next frame. Every later head is in the window.
  const groups = createMemo(() => {
    const heads: { index: number; keepFrom: number }[] = [];
    const head = options.sticky;
    if (!enabled() || !head) return heads;
    starts().forEach((_, index, offsets) => {
      const keepFrom = offsets[index + VIRTUAL_OVERSCAN];
      if (keepFrom !== undefined && head(index)) heads.push({ index, keepFrom });
    });
    return heads;
  });
  const sticky = createMemo(() => {
    const heads = groups();
    let low = 0;
    let high = heads.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (heads[mid]!.keepFrom <= view().top) low = mid + 1;
      else high = mid;
    }
    return heads[low - 1]?.index;
  });
  let measureWindow: (() => void) | undefined;
  let origin = 0;
  let scroller: HTMLElement | undefined;
  let core: ReturnType<typeof createVirtualizer> | undefined;
  /** Set from the list's mount until its first frame, while neither it nor its engine watches a box yet. */
  let watch: (() => void) | undefined;
  /** The engine where it reads or moves the scroller, connected to it now if that still waited for the first frame. */
  const engine = () => {
    watch?.();
    return core;
  };
  let frame = 0;
  /** The list's last look: its offset and how many rows it held, and the `restoreKey` it was shown under. */
  let saved: Place | undefined;
  let shownKey: string | undefined;
  /** The list got its name while somebody used the search above it. */
  let renamed = false;
  /**
   * Somebody uses the search above, and its rows are still those from before. The first word brings the list to its
   * first row before the new rows come: the last look stays the one from before that, for Back.
   */
  const searching = (root: HTMLElement) => {
    if (!searchUsedAbove(root)) renamed = false;
    else if (!renamed) return saved !== undefined;
    return false;
  };
  /** Keeps the list's last look under `key`. */
  const keepUnder = (key: string | undefined) => {
    if (!key || !saved || restore()) return;
    try {
      keepPlace(key, saved);
    } catch {
      /* Storage is optional. */
    }
  };
  // The app names what the list shows: the last look stays with the old name, and the list comes back to the new one's.
  // A key derived from the rows (`list.pages()[0]?.source`, a model object made anew on each live change) is read again
  // whenever they change: only a new value is a new name, else every change would replay the stored place.
  const named = createMemo(() => options.restoreKey?.());
  const initialPlace = (): Place | undefined => {
    const row = options.initialKey?.();
    if (row === undefined || !positions().has(row)) return undefined;
    // A named starting row has no saved pixel offset. Honour the same insets as a keyboard reveal.
    return { offset: 0, count: 0, row };
  };
  createComputed(
    on(
      named,
      (key) => {
        if (!mounted()) return;
        // (`on` with `defer` gives no previous value on its first change, so the list keeps its own)
        keepUnder(shownKey);
        shownKey = key;
        saved = undefined;
        renamed = searchUsedAbove(untrack(options.root));
        // the old name's restore, if one still runs, is over
        setRestore(renamed ? undefined : (placeOf(key) ?? untrack(initialPlace)));
      },
      { defer: true },
    ),
  );
  let recycling = false;
  let recycleVersion = 0;
  let retainedFocus: HTMLElement | undefined;
  let retainedOffset: number | undefined;
  /** The list's height on the page before its rows move, where it ends above the view. */
  let passed: number | undefined;
  /** The window that settles next goes by the heights the rows have on the page. */
  let measured = false;
  /** Somebody else has just set the offset (`moved`). */
  let given = false;
  const sync = () => {
    const root = options.root();
    // out of sight the list keeps the window it was last seen with; asked of the page, since the list learns that it
    // went out of sight only when it places itself, a frame later, and a scroll in between must not move it
    if (!core || !root || root.getClientRects().length === 0) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && root?.contains(active)) retainedFocus = active;
    if (!recycling) {
      retainedOffset = standing();
      passed = scroller && origin + core.size() <= scroller.scrollTop ? root.getBoundingClientRect().height : undefined;
    }
    recycling = true;
    const version = ++recycleVersion;
    setSnapshot(core.items());
    // Solid may flush the keyed moves after this callback returns. Restore the exact control after that flush,
    // before another input event, without scrolling a retained offscreen row back into view.
    queueMicrotask(() => {
      if (version !== recycleVersion) return;
      recycling = false;
      const target = retainedFocus;
      retainedFocus = undefined;
      if (target && root?.contains(target) && document.activeElement === document.body) target.focus({ preventScroll: true });
      // Browsers can clamp scrollTop while in-flow spacers and keyed table rows move in separate DOM writes.
      // Zero cannot be clamped downward. Replaying it would erase a scroll restored by navigation after mount.
      if (scroller && retainedOffset !== undefined && retainedOffset > 0 && scroller.scrollTop !== retainedOffset) {
        // A list that ends above the view has no row to keep in place, and the browser may move the offset along with its
        // height. Only an offset that lost more than the list did was clamped.
        const least = passed === undefined ? undefined : retainedOffset + Math.min(0, (root?.getBoundingClientRect().height ?? 0) - passed);
        if (least === undefined) scroller.scrollTop = retainedOffset;
        else if (scroller.scrollTop < least - 1) scroller.scrollTop = least;
      }
      retainedOffset = undefined;
      passed = undefined;
      // The rows are measured, and the list is too short for the place it was held at: it stands at its end now.
      // Kept any longer, a page that comes later would pull the view back down to the old place.
      const short = measured && cutOff();
      measured = false;
      if (short) {
        heldAt = undefined;
        readPosition();
      }
    });
  };
  const total = () => {
    snapshot();
    // The continuation stays in flow after the data spacer, but its estimate belongs to this same engine.
    return Math.max(0, (core?.size() ?? 0) - (options.endHeight?.() ?? 0));
  };
  // Hydration must match the server even on a short screen. On a later visit there are no existing rows to match.
  const served = isServer || sharedConfig.context !== undefined;
  // A return deep into a table needs the original sample of row heights to keep its anchor during restoration.
  const firstPlace = createMemo(() => (isServer || mounted() ? undefined : placeOf(named())));
  const firstView = createMemo(() => {
    if (mounted() || !enabled()) return 0;
    const atStart = !served && !firstPlace()?.offset && options.initialKey?.() === undefined;
    const viewport = atStart ? window.innerHeight : VIRTUAL_FIRST_VIEW_PX;
    const height = viewport > 0 ? Math.min(viewport, VIRTUAL_FIRST_VIEW_PX) : VIRTUAL_FIRST_VIEW_PX;
    const at = starts();
    let end = 0;
    while (end < at.length && at[end]! < height) end++;
    return end;
  });
  const indices = createMemo(() => {
    if (!enabled()) return Array.from({ length: options.count() }, (_, index) => index);
    if (!mounted()) return Array.from({ length: firstView() }, (_, index) => index);
    // A shrinking query/tree updates its rows before the SDK refresh effect. Never expose stale tail indices.
    const count = options.count();
    if (!visible() && !drawn()) return [];
    const indices = snapshot()
      .filter((item) => item.index < count)
      .map((item) => item.index);
    // Keep the new position synchronously, before the SDK refresh effect replaces the previous snapshot.
    const focused = focusIndex();
    if (focused !== undefined && focused < count && !indices.includes(focused)) indices.push(focused);
    return indices.sort((a, b) => a - b);
  });
  const gaps = createMemo(() => {
    const result = new Map<number, number>();
    let end = 0;
    if (!mounted()) return result;
    for (const item of snapshot()) {
      result.set(item.index, item.start - end);
      end = item.start + item.size;
    }
    return result;
  });
  // The gaps are new at every scroll step. Only a row that has one follows them, so the others in view do nothing (#7645).
  const hasGap = createSelector(gaps, (index: number, all) => (all.get(index) ?? 0) !== 0);
  const tail = () => {
    if (!enabled()) return 0;
    if (!mounted()) {
      // the rows after the first view, by the same heights: the server's page has the list's whole scroll height
      const count = options.count();
      const end = firstView();
      return end < count ? starts()[count - 1]! + options.height(count - 1) - starts()[end]! : 0;
    }
    if (!(visible() || drawn())) return 0;
    const last = snapshot().findLast((item) => item.index < options.count());
    const reserve = restore() ? restore()!.offset + view().height : 0;
    return Math.max(total(), reserve) - (last ? last.start + last.size : 0);
  };
  /**
   * The rows that hold the place someone works on when rows come or go above it, as List does: the focused row in
   * view, else the first row whose top is in view; if it goes itself, the row after it takes its place, else the row
   * before it keeps its own. Each by its key and where it started. At the list's top nothing is held, so a new row
   * shows up there.
   */
  // Held on scroll and on focus, never in an effect: one that ran after rows changed but before the place is kept
  // would hold the moved row where it stands now.
  let held: { key: unknown; start: number }[] = [];
  /** The offset the rows are held at, which the scroller may have lost since (`standing`). */
  let heldAt: number | undefined;
  /** The list's length then: a next page that comes right after the cut makes the list longer before it is looked at. */
  let heldSize = 0;
  // The scroller's offset right before rows change, read while the page still shows the old rows: a layout in the
  // middle of the change can shorten the list for a moment (an open row's details that move from far above to a row at
  // the end), and the browser then pulls the offset back. A scroll before the change, also one a script made in the
  // same task, is in it.
  let before: number | undefined;
  const inSight = () => (options.root()?.getClientRects().length ?? 0) > 0;
  /**
   * The end of the page came up from under the view since the rows were held: the drawn rows stand lower now, as in a
   * list that gets wider, and the browser pulled the offset back to the new end, before any code of the list ran. Only
   * that puts the view higher and at the end at once. Until the list has measured those rows, the page can have lost no
   * more than what they stood for, so further from the end the scroller's height is not read: not in each frame of a
   * scroll up.
   */
  const cutOff = () =>
    untrack(() => {
      if (!core || !scroller || heldAt === undefined || restore()) return false;
      const offset = scroller.scrollTop;
      if (offset >= heldAt) return false;
      const drawn = snapshot().reduce((sum, item) => sum + item.size, 0);
      if (origin + heldSize - heldAt - scroller.clientHeight > drawn) return false;
      return Math.abs(scroller.scrollHeight - scroller.clientHeight - offset) <= 1;
    });
  /** Where the list stands: the scroller's offset, or the one the rows are held at while the end has cut it off. */
  const standing = () => (cutOff() ? heldAt : scroller?.scrollTop);
  const hold = (offset = standing()) =>
    untrack(() => {
      held = [];
      heldAt = undefined;
      if (!options.key || offset === undefined || !scroller || !inSight()) return;
      const top = offset - origin;
      if (top <= 0 && !options.paging?.()?.loadPrevious) return;
      const at = starts();
      const row = (index: number) => index >= 0 && index < at.length && !options.sticky?.(index);
      const focused = focusIndex();
      let index: number;
      if (
        focused !== undefined &&
        row(focused) &&
        at[focused]! + options.height(focused) > top &&
        at[focused]! < top + scroller.clientHeight
      )
        index = focused;
      else {
        let low = 0;
        let high = at.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          // the browser rounds an offset: a row that stands at the view's top can lie a part of a pixel above it
          if (at[mid]! < top - 1) low = mid + 1;
          else high = mid;
        }
        for (index = low; index < at.length && !row(index); index++);
        if (index >= at.length) return;
      }
      let next = index + 1;
      while (next < at.length && !row(next)) next++;
      let previous = index - 1;
      while (previous >= 0 && !row(previous)) previous--;
      held = [{ key: options.key(index), start: at[index]! }];
      if (next < at.length) held.push({ key: options.key(next), start: at[index]! });
      if (previous >= 0) held.push({ key: options.key(previous), start: at[previous]! });
      heldAt = offset;
      heldSize = core?.size() ?? 0;
    });
  /**
   * After rows came or went: the offset that leaves the held row where it was, by how far it moved in the list (so a
   * scroll since it was held stays). Even a row that stayed put can lose its offset while spacers move.
   */
  const keep = () =>
    untrack(() => {
      // a list out of sight holds nothing: its scroller may show other content now, such as a record's details
      if (!scroller || restore() || !inSight()) return;
      const offset = before ?? scroller.scrollTop;
      // Something brought the list to its top since the rows were held, and its scroll event still comes: a word typed in
      // the search above it. At its top the list holds nothing (`hold`).
      if (offset <= origin && !options.paging?.()?.loadPrevious) return;
      for (const place of held) {
        const index = positions().get(place.key);
        if (index === undefined) continue;
        const moved = starts()[index]! - place.start;
        return offset + moved;
      }
    });
  const startIn = (view: HTMLElement) =>
    (options.root()?.getBoundingClientRect().top ?? 0) +
    view.scrollTop -
    (view === document.documentElement ? 0 : view.getBoundingClientRect().top);
  /** The list's width when it was measured last. */
  let width = 0;
  const turned = () => Math.abs((options.root()?.getBoundingClientRect().width ?? 0) - width) >= 0.01;
  /**
   * Reads where the list starts in its scroller. Only in the step that gives the list another width, as a record that
   * opens beside it, the list makes up for a start that moved, as words above it that wrap now: the rows stay, and come
   * back to their place with the old width. The browser does that for some lists (v2.css), but not past the end of the
   * page; where the offset is no longer the one the rows were held at, it did, or a person scrolled. At any other time the
   * list takes the new start as it is and moves nothing.
   */
  const locate = () => {
    if (!scroller || !inSight()) return;
    const start = startIn(scroller);
    const moved = start - origin;
    if (Math.abs(moved) < 0.01) return;
    const at = before ?? retainedOffset ?? scroller.scrollTop;
    const own = heldAt !== undefined && turned() && !untrack(restore) && (cutOff() || Math.abs(at - heldAt) < 1);
    origin = start;
    if (!own) return;
    heldAt! += moved;
    // an update of the rows that still runs goes on from there
    if (before !== undefined) before += moved;
    if (retainedOffset !== undefined) retainedOffset += moved;
    scroller.scrollTop = heldAt!;
    listMoved(options.root()!);
  };
  const readPosition = () => {
    // out of sight the scroller shows other content: its offset is not the list's place
    const root = options.root();
    if (!scroller || !root || root.getClientRects().length === 0) return;
    const offset = scroller.scrollTop;
    setView({ offset, top: Math.max(0, offset - origin), height: scroller.clientHeight });
    hold();
    if (searching(root)) return true;
    const top = held[0];
    saved =
      top && (typeof top.key === "string" || typeof top.key === "number")
        ? { offset, count: options.count(), row: top.key, at: (heldAt ?? offset) - origin - top.start }
        : { offset, count: options.count() };
    return true;
  };
  const read = () => {
    frame = 0;
    if (readPosition()) sync();
  };
  const schedule = () => {
    // a cut offset is no place of the person's: the rows that stand lower are measured first, and the place is kept
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (cutOff() && measureWindow) measureWindow();
      else read();
    });
  };
  onMount(() => {
    // An initially empty Table has no root yet. Its later client-only rows must start bounded,
    // rather than constructing the whole dataset before the new root can connect.
    if (enabled() && !options.root()) setMounted(true);
    setClient(true);
  });
  createEffect(() => {
    if (!client()) return;
    const root = options.root();
    if (!root || (!enabled() && !options.observe?.())) return;
    untrack(() => {
      const save = () => {
        // Navigation can remove the table before the last scroll frame. The root accessor can already be
        // clear then. Read the outgoing element while it still shows, and discard a stale row anchor.
        if (
          shownKey &&
          saved &&
          !restore() &&
          !recycling &&
          !searching(root) &&
          scroller &&
          saved.offset !== scroller.scrollTop &&
          root.getClientRects().length
        )
          saved = { offset: scroller.scrollTop, count: saved.count };
        keepUnder(shownKey);
      };
      const chooseScroller = () => {
        let parent = root.parentElement;
        while (parent) {
          const scrolls = (element: Element) => /^(auto|scroll)$/.test(getComputedStyle(element).overflowY);
          // v2.css grows only a table that fills its pane alone into a scroller of its own (#6124).
          const tableViewport =
            parent.matches(".k2-scroll > .k2-table-scroll:is([data-virtual], [data-grid])") &&
            getComputedStyle(parent).flexGrow !== "0" &&
            parent.parentElement !== null &&
            scrolls(parent.parentElement);
          // Horizontal overflow computes vertical auto too; only constrained flex scrollports own later overflow, and the
          // panel of a popover: it slides in, so a place in the page measured on its way is wrong once it stands.
          const viewport = parent.matches(".k2-scroll, .k2-dialog-body, .k2-pop, .k2-pop-body, .k2-icons-grid");
          if (scrolls(parent) && (tableViewport || viewport || overflowsVertically(parent, 1))) return parent;
          parent = parent.parentElement;
        }
        return document.documentElement;
      };
      core = enabled()
        ? createVirtualizer({
            count: () => options.count() + (options.endHeight?.() ? 1 : 0),
            estimate: (index) => (index === options.count() ? (options.endHeight?.() ?? 0) : options.height(index)),
            overscan: VIRTUAL_OVERSCAN,
            get scrollMargin() {
              return origin;
            },
            keep: () => [focusIndex(), sticky()].filter((index): index is number => index !== undefined),
          })
        : undefined;
      let disconnect: (() => void) | undefined;
      let target: HTMLElement | Window | undefined;
      const onScroll = () => {
        locate();
        if (target === window) scroller?.dispatchEvent(new Event("scroll"));
        schedule();
      };
      // Someone scrolls the list on their own while a stored place still waits for its rows: the place is given up, so
      // the view stays where they scrolled, and the rows still load. What counts is said at ROW_KEYS.
      /** The element is in an open overlay that does not hold the list. */
      const overlaid = (at: EventTarget | null) => {
        const overlay = at instanceof Element ? at.closest(OVERLAY) : null;
        return overlay !== null && !overlay.contains(root);
      };
      const abandon = (event: Event) => {
        if (restore() && !overlaid(event.target)) setRestore(undefined);
      };
      // on the document before anything else, so a row that takes the key (`preventDefault`) still gives the place up
      const keyed = (event: KeyboardEvent) => {
        const at = event.target;
        if (!restore() || !scroller || !(at instanceof Element) || event.altKey || event.ctrlKey || event.metaKey) return;
        const own = at.closest(OWN_KEYS);
        const page = scroller === document.documentElement && at === document.body;
        if (
          at === scroller || page
            ? SCROLL_KEYS.has(event.key)
            : ROW_KEYS.has(event.key) && root.contains(at) && !(own && root.contains(own))
        )
          abandon(event);
      };
      // a press on the scroller's scrollbar, outside its content box
      const grabbed = (event: Event) => {
        if (!(event instanceof MouseEvent) || !restore() || !scroller) return;
        if (scroller !== document.documentElement && event.target !== scroller) return;
        const box = scroller === document.documentElement ? { left: 0, top: 0 } : scroller.getBoundingClientRect();
        const x = event.clientX - box.left - scroller.clientLeft;
        const y = event.clientY - box.top - scroller.clientTop;
        if (x < 0 || y < 0 || x >= scroller.clientWidth || y >= scroller.clientHeight) abandon(event);
      };
      let placing = 0;
      // What stands above the list in its scroller moves its start without a new size for the list. The start is read again
      // then, so the next step that changes the list's width finds the one the page showed before it (`locate`). A
      // ResizeObserver would not do: where another one changes such a box in its own delivery, the browser reports a loop.
      let looking = 0;
      const look = () => {
        cancelAnimationFrame(looking);
        looking = requestAnimationFrame(() => {
          if (scroller && inSight() && Math.abs(startIn(scroller) - origin) >= 0.01) measure();
        });
      };
      /** What changes the height of a box without a change in the page's elements. */
      const SETTLED = ["transitionend", "animationend", "load"];
      let watched: HTMLElement | undefined;
      const watchAbove = () => {
        above.disconnect();
        for (const type of SETTLED) watched?.removeEventListener(type, look, true);
        watched = scroller;
        for (const type of SETTLED) watched?.addEventListener(type, look, true);
        for (let element: HTMLElement | null = root; element && element !== scroller; element = element.parentElement) {
          for (let box = element.previousElementSibling; box; box = box.previousElementSibling)
            above.observe(box, { attributes: true, characterData: true, childList: true, subtree: true });
          if (element.parentElement) above.observe(element.parentElement, { childList: true });
        }
      };
      const above = new MutationObserver((changes) => {
        if (changes.some(({ target }) => target.contains(root))) watchAbove();
        look();
      });
      /** How far into the list each scroller stood that the list had before. */
      const left = new WeakMap<HTMLElement, number>();
      const connect = (next: HTMLElement) => {
        if (next === scroller) return;
        disconnect?.();
        target?.removeEventListener("scroll", onScroll);
        target?.removeEventListener("scrollend", save);
        target?.removeEventListener("wheel", abandon);
        target?.removeEventListener("touchmove", abandon);
        target?.removeEventListener("pointerdown", grabbed);
        // near its top the list holds nothing, and the place of an earlier time is none either
        if (scroller && heldAt !== undefined) left.set(scroller, heldAt - origin);
        else if (scroller) left.delete(scroller);
        scroller = next;
        // the offset of another scroller says nothing about this one, and nor does the start in it
        heldAt = undefined;
        origin = startIn(next);
        // A narrow page scrolls as a whole, and the wide one its column again: the browser brings back the column's old
        // offset, moved by what changed above the list in between. An offset just given to the list (`moved`) stays.
        const was = given ? undefined : left.get(next);
        if (was !== undefined && next.scrollTop > 0 && !restore()) next.scrollTop = origin + was;
        target = next === document.documentElement ? window : next;
        disconnect = core?.connect(next);
        watchAbove();
        target.addEventListener("scroll", onScroll, { passive: true });
        target.addEventListener("scrollend", save);
        target.addEventListener("wheel", abandon, { passive: true });
        target.addEventListener("touchmove", abandon, { passive: true });
        target.addEventListener("pointerdown", grabbed);
      };
      const measure = () => {
        // A hidden pane can lose its overflow. It has no new scroll owner until it shows again.
        const shown = root.getClientRects().length > 0;
        if (shown) connect(chooseScroller());
        setVisible(shown);
        if (!shown) {
          held = [];
          heldAt = undefined;
        }
        if (!shown || !scroller) return;
        locate();
        width = root.getBoundingClientRect().width;
        options.measure?.();
        engine()?.refresh();
        measured = true;
        read();
      };
      measureWindow = measure;
      shownKey = named();
      // rows that come back while somebody types in the search above them stay under it, where they are
      renamed = searchUsedAbove(root);
      const place = renamed ? undefined : mounted() ? placeOf(shownKey) : firstPlace();
      if (place) setRestore(place);
      if (!restore() && !renamed) setRestore(initialPlace());
      // rows drawn by a new window are held at once: by the start from before they would be held at a wrong place
      const stop = core?.subscribe(() => {
        locate();
        sync();
      });
      measure();
      setMounted(true);
      window.addEventListener("pagehide", save);
      window.addEventListener("resize", measure);
      document.addEventListener("click", save, true);
      // A resize places the list in the next frame, never inside the observer's delivery: placing draws rows (a list
      // that shows again draws all of its window) and connecting observes a new scroller, and either begun inside a
      // delivery grows or adds boxes above the delivered ones, which then stay undelivered ("ResizeObserver loop
      // completed with undelivered notifications"). Until then the window, the saved offset and a pending restore stay
      // as they are. A list that shows again stands there already with the window it kept; when it comes back to the
      // place stored under its name (a record's tab back to its list), the scroller goes there in this delivery: an
      // offset moves no box, and it is the offset that window was drawn for.
      const observer = new ResizeObserver(() => {
        const back = restore();
        if (back && scroller && !visible() && root.getClientRects().length > 0) scroller.scrollTop = back.offset;
        cancelAnimationFrame(placing);
        placing = requestAnimationFrame(measure);
      });
      // The list can mount inside another observer's delivery, when its rows arrive there: a box above the delivered one
      // that is first observed then stays undelivered in it, with the same error (#6543). So the list places itself at
      // once, and it and its engine, which observes the scroller while it is connected, watch from the next frame.
      let mounting = requestAnimationFrame(() => watch?.());
      queueMicrotask(() => {
        if (!mounting) return;
        disconnect?.();
        disconnect = undefined;
        watch = () => {
          watch = undefined;
          disconnect?.();
          if (scroller) disconnect = core?.connect(scroller);
          // Observe ancestors too: opening a contextual panel can change the owning scrollport without changing row height.
          for (let element: HTMLElement | null = root; element; element = element.parentElement) observer.observe(element);
        };
      });
      /**
       * The list's row that focus belongs to: the row holding it, or the row whose popup at the page's end (its context
       * menu, `PageLayer`) holds it.
       */
      const owner = (target: EventTarget | null) => {
        let element = target instanceof Element ? target : undefined;
        while (element && !root.contains(element)) element = layerOrigin(element);
        const row = element?.closest<HTMLElement>("[data-virtual-index]");
        return row && root.contains(row) ? row : undefined;
      };
      /** Holds the focused row, unless the start of the list just moved: who moves the offset for that compares it first. */
      const refocused = () => {
        if (scroller && Math.abs(startIn(scroller) - origin) < 0.01) hold();
      };
      const focusIn = (event: FocusEvent) => {
        const row = owner(event.target);
        // the focus landed outside the rows: a pin kept for a closing popup goes now
        if (!row) return setFocus(undefined);
        const index = Number(row.dataset.virtualIndex);
        setFocus({ index, key: options.key?.(index) });
        refocused();
      };
      const focusOut = (event: FocusEvent) => {
        if (recycling || owner(event.relatedTarget)) return;
        // A row's popup closes: its focus goes back to the row only after the popup is gone, so the row stays until
        // the focus lands somewhere.
        if (!event.relatedTarget && event.target instanceof Element && !root.contains(event.target) && owner(event.target)) return;
        // A keyed move can blur a still-mounted control. Let its owner restore it before dropping the focus pin.
        queueMicrotask(() => {
          if (owner(document.activeElement)) return;
          setFocus(undefined);
          refocused();
        });
      };
      // on the document: the focus in a row's popup at the page's end is outside the list
      document.addEventListener("focusin", focusIn);
      document.addEventListener("focusout", focusOut);
      document.addEventListener("keydown", keyed, true);
      onCleanup(() => {
        measureWindow = undefined;
        watch = undefined;
        cancelAnimationFrame(mounting);
        mounting = 0;
        recycleVersion++;
        retainedFocus = undefined;
        retainedOffset = undefined;
        recycling = false;
        setVisible(false);
        save();
        if (frame) cancelAnimationFrame(frame);
        cancelAnimationFrame(placing);
        cancelAnimationFrame(looking);
        observer.disconnect();
        above.disconnect();
        for (const type of SETTLED) watched?.removeEventListener(type, look, true);
        disconnect?.();
        stop?.();
        target?.removeEventListener("scroll", onScroll);
        target?.removeEventListener("scrollend", save);
        target?.removeEventListener("wheel", abandon);
        target?.removeEventListener("touchmove", abandon);
        target?.removeEventListener("pointerdown", grabbed);
        window.removeEventListener("pagehide", save);
        window.removeEventListener("resize", measure);
        document.removeEventListener("click", save, true);
        document.removeEventListener("focusin", focusIn);
        document.removeEventListener("focusout", focusOut);
        document.removeEventListener("keydown", keyed, true);
        core = undefined;
        scroller = undefined;
      });
    });
  });
  // before the rows on the page change (a computed runs before the page is drawn again)
  createComputed(() => {
    if (!mounted() || !enabled()) return;
    starts();
    options.endHeight?.();
    // A second measurement can run before the first window has finished moving its spacers.
    // Keep its pending offset across that update. WebKit may already have clamped scrollTop.
    before = untrack(() => {
      if (!held.length || !scroller || !inSight()) return;
      return recycling && retainedOffset ? retainedOffset : standing();
    });
  });
  createEffect((previous: { at: number[]; last: number; end: number } | undefined) => {
    if (!mounted() || !enabled()) return;
    const at = starts();
    const last = at.length ? options.height(at.length - 1) : 0;
    const end = options.endHeight?.() ?? 0;
    untrack(() => {
      // Filtering at the top has no offset or focused row to preserve. The SDK reads the new count in items()
      // and the observers already track the viewport. A refresh here would force layout after each keystroke.
      // With the same count a moved group or resized row can change the estimates, which do need a refresh.
      if (
        previous &&
        core &&
        visible() &&
        !held.length &&
        !focus() &&
        !restore() &&
        !view().offset &&
        !options.paging?.()?.loadPrevious &&
        previous.end === end &&
        (previous.at.length !== at.length || (previous.last === last && at.every((start, index) => start === previous.at[index])))
      ) {
        setSnapshot(core.items());
        return;
      }
      if (held.length) locate();
      const offset = keep();
      before = undefined;
      // none of the held rows is left, so there is no place to come back to either
      if (offset === undefined) heldAt = undefined;
      // the spacers grow only with the next window, so the browser may clamp the offset until then; sync's restore
      // sets it again once the window stands
      if (scroller && offset !== undefined && scroller.scrollTop !== offset) scroller.scrollTop = offset;
      engine()?.refresh();
      measured = true;
      sync();
      if (offset !== undefined) retainedOffset = offset;
      hold(offset);
    });
    return { at, last, end };
  });
  createEffect(() => {
    focusIndex();
    sticky();
    if (mounted()) untrack(sync);
  });
  // Rows that change while the list is out of sight change the window it keeps: from the heights it knows, around the
  // place it shows again at, bounded as the engine's own, so it shows again with rows that exist. Its own scroller shows
  // other content then and is not read.
  createEffect(() => {
    if (!mounted() || !enabled() || visible() || !drawn()) return;
    const count = options.count();
    // As in the visible window, a header above the list takes up part of the viewport. Keep its negative
    // start until we have the bottom edge, or hiding the list mounts extra rows just to drop them on return.
    const top = untrack(() => (restore()?.offset ?? view().offset) - origin);
    const bottom = top + untrack(view).height;
    const starts: number[] = [];
    let from = -1;
    let to = -1;
    let at = 0;
    for (let index = 0; index < count && (to < 0 || index <= to + VIRTUAL_OVERSCAN); index++) {
      starts.push(at);
      const size = options.height(index);
      if (from < 0 && at + size > top) from = index;
      at += size;
      if (from >= 0 && to < 0 && at >= bottom) to = index;
    }
    if (from < 0) from = to = count - 1;
    else if (to < 0) to = count - 1;
    const kept = new Set<number>();
    for (let index = Math.max(0, from - VIRTUAL_OVERSCAN); index <= Math.min(count - 1, to + VIRTUAL_OVERSCAN); index++) kept.add(index);
    const head = untrack(sticky);
    if (head !== undefined && head < starts.length) kept.add(head);
    untrack(() =>
      setSnapshot(
        [...kept].sort((a, b) => a - b).map((index) => ({ index, key: String(index), start: starts[index]!, size: options.height(index) })),
      ),
    );
  });
  /**
   * Goes to the place of a restore whose rows are all loaded. Rows not drawn yet stand at their estimates, and after a
   * reload only the first view is measured, so the place can lie beyond the end as estimated, and the rows a step draws
   * change the estimates of the rows above them. Each frame the list goes to the place, as far as the end as estimated
   * lets it, and measures the rows it drew; the restore is over once the end stayed the same for two frames, and the
   * offset is taken then. Each step that moves the end has measured rows, so the steps are bounded by the rows the list
   * had when the restore began. A person who scrolls meanwhile gives the place up (`abandon`), as `scrollToIndex` does;
   * the step waiting for its frame is then cancelled and writes no offset.
   */
  let settling: Place | undefined;
  let settleFrame = 0;
  const initialInset = (index: number) => {
    // Measure another data row until the requested one enters the window. Its scroll margin
    // accounts for columns and groups, and the scroller's padding for the record header.
    const root = options.root();
    if (!root || !scroller) return 0;
    const slot = (selector: string) => root.querySelector(`:scope > ${selector}, :scope > .k2-list > ${selector}`);
    const item = slot(`[data-virtual-index="${index}"]`) ?? slot("[data-virtual-index]:not([data-group])");
    const margin = item && Number.parseFloat(getComputedStyle(item).scrollMarginTop);
    return (margin || 0) + (Number.parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0);
  };
  const settle = (place: Place, end?: number, calm = 0, left = untrack(options.count)) => {
    settleFrame = 0;
    if (restore() !== place) return;
    // out of sight the scroller shows other content; the restore goes on when the list shows again
    if (!inSight()) {
      settling = undefined;
      return;
    }
    // the rows the last step drew, measured, in the end
    options.measure?.();
    engine()?.refresh();
    const now = origin + total();
    const still = end !== undefined && Math.abs(now - end) < 0.5 ? calm + 1 : 0;
    const further = still < 2 && left > 0;
    // the row the place stood at, where it stands by the heights known now; else the stored offset
    const { row, at } = place;
    const index = row === undefined ? undefined : positions().get(row);
    const target = index === undefined ? place.offset : origin + starts()[index]! + (at ?? -initialInset(index));
    const offset = further ? Math.max(0, Math.min(target, now - view().height)) : Math.max(0, Math.min(target, now));
    if (!further) {
      settling = undefined;
      setRestore(undefined);
    }
    if (scroller) scroller.scrollTop = offset;
    engine()?.refresh();
    read();
    // WebKit can clamp the live offset while the old spacers leave. Reapply the intended
    // position after the keyed rows settle, when the scrollport knows its final height.
    retainedOffset = offset;
    if (further) settleFrame = requestAnimationFrame(() => settle(place, now, still, left - 1));
  };
  // a place given up or replaced ends its steps (read first: `settling` is no signal, and the effect must follow `restore`)
  createEffect(() => {
    const current = restore();
    if (!settling || current === settling) return;
    if (settleFrame) cancelAnimationFrame(settleFrame);
    settleFrame = 0;
    settling = undefined;
  });
  // Only the visible list requests the preceding page. Keep holding the visible row
  // even at scrollTop zero. A completed page must advance the leading key or finish.
  const [previousBusy, setPreviousBusy] = createSignal(false);
  const [previousFailed, setPreviousFailed] = createSignal(false);
  createEffect(on(named, () => setPreviousFailed(false), { defer: true }));
  const previous = async () => {
    const page = options.paging?.();
    if (!page?.loadPrevious || !page.hasPrevious?.() || previousBusy() || options.loading?.()) return;
    const name = named();
    const first = options.key?.(0);
    setPreviousBusy(true);
    hold();
    try {
      await page.loadPrevious();
      if (named() === name) setPreviousFailed(Boolean(page.hasPrevious() && options.key?.(0) === first));
    } catch {
      if (named() === name) setPreviousFailed(true);
    } finally {
      setPreviousBusy(false);
    }
  };
  // (a server render disposes too, and has no frames)
  onCleanup(() => {
    if (settleFrame) cancelAnimationFrame(settleFrame);
  });
  createEffect(() => {
    if (!mounted() || !visible()) return;
    const failed = options.failed?.();
    const loading = options.loading?.();
    const restoring = restore();
    // A view change can inherit a pending next page. The named starting row is already loaded.
    const starting = restoring?.row !== undefined && restoring.at === undefined;
    if (previousBusy() || (loading && !starting)) return;
    if (restoring) {
      // Replay at the loaded edge so tree tails are requested only while actually in the viewport.
      if (scroller && options.count() < restoring.count && !failed) {
        const edge = Math.min(restoring.offset, Math.max(0, origin + total() - view().height));
        const before = scroller.scrollTop;
        if (before !== edge) {
          scroller.scrollTop = edge;
          // The browser rounds and clamps an offset, so the list may never stand at the edge itself. Only a list that
          // moved is read again: reading runs this effect once more.
          if (scroller.scrollTop !== before) untrack(read);
        }
      }
      if (options.count() < restoring.count && !failed && options.more?.()) untrack(() => batch(() => options.load?.()));
      else if (settling !== restoring) {
        if (settleFrame) cancelAnimationFrame(settleFrame);
        settling = restoring;
        // each step in a frame of its own: inside this effect the spacers of a new window are not drawn yet, and the
        // browser would clamp the offset to the old height
        settleFrame = requestAnimationFrame(() => settle(restoring));
      }
    } else if (
      options.count() &&
      view().top <= VIRTUAL_PREFETCH_PX &&
      !previousFailed() &&
      options.paging?.()?.loadPrevious &&
      options.paging?.()?.hasPrevious?.()
    ) {
      untrack(() => void previous());
    } else if (total() - view().top - view().height <= VIRTUAL_PREFETCH_PX && !failed && options.more?.())
      untrack(() => batch(() => options.load?.()));
  });
  return {
    indices,
    previousFailed,
    retryPrevious: () => void previous(),
    restoring: () => visible() && restore() !== undefined,
    tail,
    sticky,
    ready: () => mounted() && visible(),
    // A detail can close in the same update as reveal(). A list that started hidden has no window yet.
    // Once the DOM has switched, draw it before paint. If still hidden, the resize observer takes over.
    prepareReveal: () => {
      queueMicrotask(() => {
        if (!visible()) measureWindow?.();
      });
    },
    /** The offset that is set again once the rows that change now have settled. */
    pending: () => (recycling ? retainedOffset : undefined),
    /**
     * The list stands elsewhere in its column, or another box scrolls it, now at `offset`. It takes its place from there at
     * once: until the next frame it would draw the rows of the place before.
     */
    moved: (offset: number) => {
      given = true;
      measureWindow?.();
      given = false;
      if (recycling) retainedOffset = offset;
    },
    startsAt: () => view().top,
    approaching: () => view().top + view().height + VIRTUAL_PREFETCH_PX,
    gap: (index: number) => (hasGap(index) ? (gaps().get(index) ?? 0) : 0),
    // In-flow tails use the very size the SDK used, with the same estimate before mounting or outside its window.
    size: (index: number) =>
      snapshot().find((item) => item.index === index)?.size ??
      (index === options.count() ? (options.endHeight?.() ?? 0) : options.height(index)),
    revealRow: (row: HTMLElement) => {
      setRestore(undefined);
      row.scrollIntoView({ block: "nearest" });
      // A focused row can stay drawn far outside the viewport. A new first page can arrive
      // before the scroll event. Its continuation must see the revealed row, not the old tail.
      // The virtualizer still holds the previous window. Syncing it here could detach the row as it takes focus.
      readPosition();
    },
    scrollToIndex: (index: number) => {
      setRestore(undefined);
      engine()?.scrollToIndex(index);
      read();
    },
  };
};
