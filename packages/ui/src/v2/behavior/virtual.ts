import type { InfiniteQueryResult } from "@k2b/stdlib/solid";
import { createVirtualizer, type VirtualItem } from "@ui-sdk/core";
import { batch, createComputed, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import { announce } from "../announce";
import { heights } from "../tokens";
import { layerOrigin } from "./layer-origin";

/** The app owns query pages and rows; UI consumes only its continuation state. */
export type VirtualPaging = Pick<InfiniteQueryResult<unknown>, "hasMore" | "loadingMore" | "error" | "loadMore">;

// This governs UI prefetch and feedback only: query.createInfinite still owns all pages and requests.
export const useVirtualPaging = <T>(options: {
  rows: () => readonly T[];
  key: (row: T, index: number) => string;
  paging: () => VirtualPaging | undefined;
  restoring: () => boolean;
  loaded: (count: number) => string;
}) => {
  const [waiting, setWaiting] = createSignal(false);
  const [stopped, setStopped] = createSignal(false);
  let pending = false;
  let anchor: string | undefined;
  let count = 0;
  let silent = false;
  let empty = 0;
  let frame = 0;
  let previousPaging: VirtualPaging | undefined;
  let previousRows: readonly T[] | undefined;
  let first: string | undefined;
  let recordedCount = 0;
  let replaced = false;
  const cancelFrame = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    setWaiting(false);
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
  });
  const failed = () => stopped() || Boolean(options.paging()?.error());
  const load = () => {
    const paging = options.paging();
    if (!paging || paging.loadingMore() || waiting() || failed()) return;
    return batch(() => paging.loadMore());
  };
  return {
    failed,
    waiting,
    load,
    retry: () =>
      batch(() => {
        cancelFrame();
        empty = 0;
        setStopped(false);
        return options.paging()?.loadMore();
      }),
  };
};

// Four rows each side bound row creation per scroll. One focused row and one sticky head may be retained outside it.
export const VIRTUAL_OVERSCAN = 4;
// Fetch one phone screen ahead, independent of page size or the speed of the connection.
export const VIRTUAL_PREFETCH_PX = 600;

// The status-height failure owns its compact control and touch target; loading reserves three real rows.
export const virtualTailHeight = (rowHeight: number, failed: boolean) => (failed ? heights.status : 3 * rowHeight);

export type VirtualOptions = {
  /**
   * Stable within the URL; stores offset and loaded count, never domain data, for reload/back. The place belongs to the
   * address of the list shown: the app changing it in place (another chat opened, a filter chosen) moves the list to the
   * new one; Back or Forward does not, as the list shown until it goes is still the one of the address it was shown
   * for. Session storage keeps the places of the 50 latest addresses.
   */
  restoreKey: string;
};

/** Session storage of the places: one entry per address, `{ [restoreKey]: place }`, and the addresses' order. */
const PLACES = "k2-virtual";
/** A place is of use while its address is in the tab's Back and Forward history, which browsers keep to 50 entries. */
const KEPT_ADDRESSES = 50;
type Place = { offset: number; count: number };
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
const placesAt = (at: string): Record<string, Place> => {
  const places: Record<string, Place> = {};
  const stored: unknown = JSON.parse(sessionStorage.getItem(`${PLACES}:${at}`) ?? "null");
  if (typeof stored === "object" && stored !== null)
    for (const [key, value] of Object.entries(stored)) if (isPlace(value)) places[key] = { offset: value.offset, count: value.count };
  return places;
};
const keepPlace = (at: string, key: string, place: Place) => {
  sessionStorage.setItem(`${PLACES}:${at}`, JSON.stringify({ ...placesAt(at), [key]: place }));
  const stored: unknown = JSON.parse(sessionStorage.getItem(PLACES) ?? "[]");
  const order = Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === "string" && entry !== at) : [];
  order.push(at);
  for (const old of order.splice(0, Math.max(0, order.length - KEPT_ADDRESSES))) sessionStorage.removeItem(`${PLACES}:${old}`);
  sessionStorage.setItem(PLACES, JSON.stringify(order));
};
/** The address the page shows now. */
const here = () => `${location.pathname}${location.search}`;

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
  restoreKey?: () => string | undefined;
  more?: () => boolean;
  load?: () => void;
  failed?: () => boolean;
  loading?: () => boolean;
  measure?: () => void;
}) => {
  const [client, setClient] = createSignal(false);
  const [mounted, setMounted] = createSignal(false);
  const [visible, setVisible] = createSignal(false);
  const [view, setView] = createSignal({ top: 0, height: 0 });
  const [focus, setFocus] = createSignal<{ index: number; key: unknown }>();
  const positions = createMemo(() => {
    const keys = new Map<unknown, number>();
    if (options.key) for (let index = 0; index < options.count(); index++) keys.set(options.key(index), index);
    return keys;
  });
  const focusIndex = createMemo(() => {
    const active = focus();
    return active ? (options.key ? positions().get(active.key) : active.index) : undefined;
  });
  const [snapshot, setSnapshot] = createSignal<VirtualItem[]>([]);
  const [restore, setRestore] = createSignal<{ offset: number; count: number }>();
  const enabled = () => options.enabled?.() !== false;
  // Only group positions, not row nodes or cell JSX, are retained outside ui-sdk's window.
  const groups = createMemo(() => {
    const heads: { index: number; start: number }[] = [];
    if (!enabled() || !options.sticky) return heads;
    let start = 0;
    for (let index = 0; index < options.count(); index++) {
      if (options.sticky(index)) heads.push({ index, start });
      start += options.height(index);
    }
    return heads;
  });
  const sticky = createMemo(() => {
    const heads = groups();
    let low = 0;
    let high = heads.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (heads[mid]!.start <= view().top) low = mid + 1;
      else high = mid;
    }
    return heads[low - 1]?.index;
  });
  let origin = 0;
  let scroller: HTMLElement | undefined;
  let core: ReturnType<typeof createVirtualizer> | undefined;
  let frame = 0;
  /** The list's last look: its offset and how many rows it held. */
  let saved: Place | undefined;
  /**
   * The address of the list shown, and the address last looked at. An address that changed without Back or Forward
   * changed in place (`history.pushState`), and the list stands on it. After Back or Forward (`popstate`, or
   * `ssr:nav-popstate` when the page swap of `@k2b/ssr/nav` takes the traversal) the list shown is still the one of its
   * address, also while the next page loads and the person clicks or scrolls, until it goes or what it shows arrives:
   * its rows are replaced (another first row or `restoreKey`), or the page swap put new content around it.
   */
  let address = "";
  let seen = "";
  let traversal = false;
  const follow = () => {
    const now = here();
    if (now === seen) return;
    seen = now;
    address = now;
    traversal = false;
  };
  const traversed = () => {
    seen = here();
    traversal = true;
  };
  const arrived = () => {
    if (!traversal) return;
    traversal = false;
    // the last look of the rows that go stays with their address
    save();
    address = seen = here();
  };
  /** Which rows the list shows: its `restoreKey` and its first row; more pages at its end do not change it. */
  const dataset = createMemo(() => `${options.restoreKey?.() ?? ""}\u0000${options.count() ? String(options.key?.(0)) : ""}`);
  createComputed(on(dataset, () => untrack(arrived), { defer: true }));
  let recycling = false;
  let recycleVersion = 0;
  let retainedFocus: HTMLElement | undefined;
  let retainedOffset: number | undefined;
  const sync = () => {
    if (!core) return;
    const root = options.root();
    const active = document.activeElement;
    if (active instanceof HTMLElement && root?.contains(active)) retainedFocus = active;
    if (!recycling) retainedOffset = scroller?.scrollTop;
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
      // The completed window has the same height; restore its offset before the next paint.
      if (scroller && retainedOffset !== undefined && scroller.scrollTop !== retainedOffset) scroller.scrollTop = retainedOffset;
      retainedOffset = undefined;
    });
  };
  const total = () => {
    snapshot();
    // The continuation stays in flow after the data spacer, but its estimate belongs to this same engine.
    return Math.max(0, (core?.size() ?? 0) - (options.endHeight?.() ?? 0));
  };
  const indices = createMemo(() => {
    if (!enabled() || !mounted()) return Array.from({ length: options.count() }, (_, index) => index);
    // A shrinking query/tree updates its rows before the SDK refresh effect. Never expose stale tail indices.
    const count = options.count();
    if (!visible()) return [];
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
  const tail = () => {
    if (!enabled() || !mounted() || !visible()) return 0;
    const last = snapshot().findLast((item) => item.index < options.count());
    const reserve = restore() ? restore()!.offset + view().height : 0;
    return Math.max(total(), reserve) - (last ? last.start + last.size : 0);
  };
  const read = () => {
    frame = 0;
    if (!scroller) return;
    setView({ top: Math.max(0, scroller.scrollTop - origin), height: scroller.clientHeight });
    follow();
    saved = { offset: scroller.scrollTop, count: options.count() };
    sync();
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(read);
  };
  const save = () => {
    const key = options.restoreKey?.();
    if (!key || !saved || restore()) return;
    follow();
    try {
      keepPlace(address, key, saved);
    } catch {
      /* Storage is optional. */
    }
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
      const chooseScroller = () => {
        let parent = root.parentElement;
        while (parent) {
          const scrolls = (element: Element) => /^(auto|scroll)$/.test(getComputedStyle(element).overflowY);
          const tableViewport =
            parent.matches(".k2-scroll > .k2-table-scroll:is([data-virtual], [data-grid])") &&
            parent.parentElement !== null &&
            scrolls(parent.parentElement);
          // Horizontal overflow computes vertical auto too; only constrained flex scrollports own later overflow.
          if (
            scrolls(parent) &&
            (parent.scrollHeight > parent.clientHeight + 1 || parent.matches(".k2-scroll, .k2-dialog-body") || tableViewport)
          )
            return parent;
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
        if (target === window) scroller?.dispatchEvent(new Event("scroll"));
        schedule();
      };
      const connect = (next: HTMLElement) => {
        if (next === scroller) return;
        disconnect?.();
        target?.removeEventListener("scroll", onScroll);
        target?.removeEventListener("scrollend", save);
        scroller = next;
        target = next === document.documentElement ? window : next;
        disconnect = core?.connect(next);
        target.addEventListener("scroll", onScroll, { passive: true });
        target.addEventListener("scrollend", save);
      };
      const place = () => {
        const shown = root.getClientRects().length > 0;
        setVisible(shown);
        if (!shown || !scroller) return;
        options.measure?.();
        origin =
          root.getBoundingClientRect().top +
          scroller.scrollTop -
          (scroller === document.documentElement ? 0 : scroller.getBoundingClientRect().top);
        core?.refresh();
        read();
      };
      const measure = () => {
        connect(chooseScroller());
        place();
      };
      // set once, as the list mounts in the browser
      if (!address) address = seen = here();
      const key = untrack(() => options.restoreKey?.());
      if (key) {
        try {
          const place = placesAt(address)[key];
          if (place) setRestore(place);
        } catch {
          /* An unavailable snapshot starts at the server's first page. */
        }
      }
      const stop = core?.subscribe(sync);
      measure();
      setMounted(true);
      window.addEventListener("pagehide", save);
      window.addEventListener("popstate", traversed);
      window.addEventListener("ssr:nav-popstate", traversed);
      // a page swap that kept this list (its root is still in the page) brought what the list now shows
      const swapped = () => {
        if (root.isConnected) arrived();
      };
      window.addEventListener("ssr:nav-swapped", swapped);
      window.addEventListener("resize", measure);
      document.addEventListener("click", save, true);
      // Connecting observes the new scroller. Begun inside a delivery, a scroller above the delivered boxes stays
      // undelivered ("ResizeObserver loop completed with undelivered notifications"), so it waits for the next frame.
      // Until then the window, the saved offset and a pending restore stay as they are: nothing reads the old scroller.
      let reconnect = 0;
      const observer = new ResizeObserver(() => {
        if (chooseScroller() === scroller) return place();
        cancelAnimationFrame(reconnect);
        reconnect = requestAnimationFrame(measure);
      });
      // Observe ancestors too: opening a contextual panel can change the owning scrollport without changing row height.
      for (let element: HTMLElement | null = root; element; element = element.parentElement) observer.observe(element);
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
      const focusIn = (event: FocusEvent) => {
        const row = owner(event.target);
        if (!row) return;
        const index = Number(row.dataset.virtualIndex);
        setFocus({ index, key: options.key?.(index) });
      };
      const focusOut = (event: FocusEvent) => {
        if (recycling || owner(event.relatedTarget)) return;
        // A keyed move can blur a still-mounted control. Let its owner restore it before dropping the focus pin.
        queueMicrotask(() => {
          if (!owner(document.activeElement)) setFocus(undefined);
        });
      };
      // on the document: the focus in a row's popup at the page's end is outside the list
      document.addEventListener("focusin", focusIn);
      document.addEventListener("focusout", focusOut);
      onCleanup(() => {
        recycleVersion++;
        retainedFocus = undefined;
        retainedOffset = undefined;
        recycling = false;
        setVisible(false);
        save();
        if (frame) cancelAnimationFrame(frame);
        cancelAnimationFrame(reconnect);
        observer.disconnect();
        disconnect?.();
        stop?.();
        target?.removeEventListener("scroll", onScroll);
        target?.removeEventListener("scrollend", save);
        window.removeEventListener("pagehide", save);
        window.removeEventListener("popstate", traversed);
        window.removeEventListener("ssr:nav-popstate", traversed);
        window.removeEventListener("ssr:nav-swapped", swapped);
        window.removeEventListener("resize", measure);
        document.removeEventListener("click", save, true);
        document.removeEventListener("focusin", focusIn);
        document.removeEventListener("focusout", focusOut);
        core = undefined;
        scroller = undefined;
      });
    });
  });
  createEffect(() => {
    if (!mounted() || !enabled()) return;
    // Data/row shape changes invalidate the core geometry; scroll/focus changes do not.
    for (let index = 0; index < options.count(); index++) options.height(index);
    options.endHeight?.();
    untrack(() => {
      core?.refresh();
      sync();
    });
  });
  createEffect(() => {
    focusIndex();
    sticky();
    if (mounted()) untrack(sync);
  });
  createEffect(() => {
    if (!mounted() || !visible()) return;
    const failed = options.failed?.();
    const loading = options.loading?.();
    if (loading) return;
    const restoring = restore();
    if (restoring) {
      // Replay at the loaded edge so tree tails are requested only while actually in the viewport.
      if (scroller && options.count() < restoring.count && !failed) {
        const edge = Math.min(restoring.offset, Math.max(0, origin + total() - view().height));
        if (scroller.scrollTop !== edge) {
          scroller.scrollTop = edge;
          untrack(read);
        }
      }
      if (options.count() < restoring.count && !failed && options.more?.()) untrack(() => batch(() => options.load?.()));
      else {
        const offset = Math.min(restoring.offset, origin + total());
        setRestore(undefined);
        if (scroller) scroller.scrollTop = offset;
        untrack(() => {
          core?.refresh();
          read();
          retainedOffset = scroller?.scrollTop;
        });
      }
    } else if (total() - view().top - view().height <= VIRTUAL_PREFETCH_PX && !failed && options.more?.())
      untrack(() => batch(() => options.load?.()));
  });
  return {
    indices,
    restoring: () => visible() && restore() !== undefined,
    tail,
    sticky,
    ready: () => mounted() && visible(),
    startsAt: () => view().top,
    approaching: () => view().top + view().height + VIRTUAL_PREFETCH_PX,
    gap: (index: number) => gaps().get(index) ?? 0,
    // In-flow tails use the very size the SDK used, with the same estimate before mounting or outside its window.
    size: (index: number) =>
      snapshot().find((item) => item.index === index)?.size ??
      (index === options.count() ? (options.endHeight?.() ?? 0) : options.height(index)),
    scrollToIndex: (index: number) => {
      core?.scrollToIndex(index);
      read();
    },
  };
};
