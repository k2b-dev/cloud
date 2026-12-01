import { createVirtualizer, type VirtualItem } from "@ui-sdk/core";
import { createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { announce } from "../announce";

/** A keyset page. A null cursor ends the sequence. Cursors stay opaque to the UI. */
export type VirtualPage<T> = { items: readonly T[]; nextCursor: string | null };

/** The server supplies the first page; only subsequent pages are requested in the browser. */
export type VirtualPaging<T> = {
  cursor: string | null;
  onLoadMore: (context: { cursor: string; signal: AbortSignal }) => VirtualPage<T> | Promise<VirtualPage<T>>;
};

/** The app supplies data, never previously rendered row elements. No JSX is retained for recycled rows. */
export const useVirtualPages = <T>(options: {
  initial: () => readonly T[];
  paging: () => VirtualPaging<T> | undefined;
  loaded: (count: number) => string;
}) => {
  const [extra, setExtra] = createSignal<readonly T[]>([]);
  const [cursor, setCursor] = createSignal<string | null>(untrack(() => options.paging()?.cursor ?? null));
  const [loading, setLoading] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const items = createMemo(() => [...options.initial(), ...extra()]);
  let request: AbortController | undefined;
  onCleanup(() => request?.abort());
  // A new server snapshot/query replaces the sequence, including requests from the previous query.
  let seed = untrack(options.initial);
  createEffect(() => {
    const next = options.initial();
    const paging = options.paging();
    if (next === seed) return;
    seed = next;
    request?.abort();
    request = undefined;
    setExtra([]);
    setCursor(paging?.cursor ?? null);
    setLoading(false);
    setFailed(false);
  });
  const load = async (retry = false) => {
    const paging = options.paging();
    const after = cursor();
    if (!paging || after === null || loading() || request || (failed() && !retry)) return;
    const active = new AbortController();
    request = active;
    setFailed(false);
    setLoading(true);
    try {
      const page = await paging.onLoadMore({ cursor: after, signal: active.signal });
      if (active.signal.aborted) return;
      // A server that makes no progress must not spin an unbounded load loop.
      // Permission-filtered pages can be empty while their opaque cursor still advances.
      if (page.nextCursor !== null && page.nextCursor === after)
        throw new Error("A virtual page must advance its cursor or end the sequence");
      setExtra((before) => [...before, ...page.items]);
      setCursor(page.nextCursor);
      if (page.items.length > 0) announce(options.loaded(page.items.length));
    } catch {
      if (!active.signal.aborted) setFailed(true);
    } finally {
      if (request === active) {
        request = undefined;
        setLoading(false);
      }
    }
  };
  return { items, loading, failed, more: () => cursor() !== null, load };
};

// Four rows each side bound row creation per scroll. One focused row and one sticky head may be retained outside it.
export const VIRTUAL_OVERSCAN = 4;
// Fetch one phone screen ahead, independent of page size or the speed of the connection.
export const VIRTUAL_PREFETCH_PX = 600;

export type VirtualOptions = {
  /** Stable within the URL; stores offset and loaded count, never domain data, for reload/back. */
  restoreKey: string;
};

/** Solid adapter for ui-sdk's one virtualizer; adds restoration, sticky heads and fixed-distance paging. */
export const useVirtualRows = (options: {
  count: () => number;
  height: (index: number) => number;
  root: () => HTMLElement | undefined;
  enabled?: () => boolean;
  sticky?: (index: number) => boolean;
  restoreKey?: () => string | undefined;
  more?: () => boolean;
  load?: () => void;
  measure?: () => void;
}) => {
  const [client, setClient] = createSignal(false);
  const [mounted, setMounted] = createSignal(false);
  const [visible, setVisible] = createSignal(false);
  const [view, setView] = createSignal({ top: 0, height: 0 });
  const [focus, setFocus] = createSignal<number>();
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
  let storageKey: string | undefined;
  let saved: { offset: number; count: number } | undefined;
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
    return core?.size() ?? 0;
  };
  const indices = createMemo(() => {
    if (!enabled() || !mounted()) return Array.from({ length: options.count() }, (_, index) => index);
    // A shrinking query/tree updates its rows before the SDK refresh effect. Never expose stale tail indices.
    const count = options.count();
    return visible()
      ? snapshot()
          .filter((item) => item.index < count)
          .map((item) => item.index)
      : [];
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
    const last = snapshot().at(-1);
    const reserve = restore() ? restore()!.offset + view().height : 0;
    return Math.max(total(), reserve) - (last ? last.start + last.size : 0);
  };
  const read = () => {
    frame = 0;
    if (!scroller) return;
    setView({ top: Math.max(0, scroller.scrollTop - origin), height: scroller.clientHeight });
    saved = { offset: scroller.scrollTop, count: options.count() };
    sync();
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(read);
  };
  const save = () => {
    if (!storageKey || !saved || restore()) return;
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(saved));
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
    if (!root || !enabled()) return;
    untrack(() => {
      let parent = root.parentElement;
      while (parent && !/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) parent = parent.parentElement;
      scroller = parent ?? document.documentElement;
      core = createVirtualizer({
        count: options.count,
        estimate: options.height,
        overscan: VIRTUAL_OVERSCAN,
        get scrollMargin() {
          return origin;
        },
        keep: () => [focus(), sticky()].filter((index): index is number => index !== undefined),
      });
      const measure = () => {
        const shown = root.getClientRects().length > 0;
        setVisible(shown);
        if (!shown || !scroller) return;
        options.measure?.();
        origin = root.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
        core?.refresh();
        read();
      };
      const key = options.restoreKey?.();
      if (key) {
        storageKey = `k2-virtual:${location.pathname}${location.search}:${key}`;
        try {
          const value: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
          if (
            value &&
            typeof value === "object" &&
            "offset" in value &&
            "count" in value &&
            typeof value.offset === "number" &&
            Number.isFinite(value.offset) &&
            value.offset >= 0 &&
            typeof value.count === "number" &&
            Number.isSafeInteger(value.count) &&
            value.count >= 0
          )
            setRestore({ offset: value.offset, count: value.count });
        } catch {
          /* An unavailable snapshot starts at the server's first page. */
        }
      }
      const stop = core.subscribe(sync);
      const disconnect = core.connect(scroller);
      measure();
      setMounted(true);
      const target = scroller === document.documentElement ? window : scroller;
      target.addEventListener("scroll", schedule, { passive: true });
      target.addEventListener("scrollend", save);
      window.addEventListener("pagehide", save);
      document.addEventListener("click", save, true);
      const observer = new ResizeObserver(measure);
      observer.observe(root);
      observer.observe(scroller);
      const focusIn = (event: FocusEvent) => {
        if (!(event.target instanceof Element)) return;
        const row = event.target.closest<HTMLElement>("[data-virtual-index]");
        if (row && root.contains(row)) setFocus(Number(row.dataset.virtualIndex));
      };
      const focusOut = (event: FocusEvent) => {
        if (!recycling && !(event.relatedTarget instanceof Node && root.contains(event.relatedTarget))) setFocus(undefined);
      };
      root.addEventListener("focusin", focusIn);
      root.addEventListener("focusout", focusOut);
      onCleanup(() => {
        recycleVersion++;
        retainedFocus = undefined;
        retainedOffset = undefined;
        recycling = false;
        setVisible(false);
        save();
        if (frame) cancelAnimationFrame(frame);
        observer.disconnect();
        disconnect();
        stop();
        target.removeEventListener("scroll", schedule);
        target.removeEventListener("scrollend", save);
        window.removeEventListener("pagehide", save);
        document.removeEventListener("click", save, true);
        root.removeEventListener("focusin", focusIn);
        root.removeEventListener("focusout", focusOut);
        core = undefined;
      });
    });
  });
  createEffect(() => {
    if (!mounted() || !enabled()) return;
    // Data/row shape changes invalidate the core geometry; scroll/focus changes do not.
    for (let index = 0; index < options.count(); index++) options.height(index);
    untrack(() => {
      core?.refresh();
      sync();
    });
  });
  createEffect(() => {
    focus();
    sticky();
    if (mounted()) untrack(sync);
  });
  createEffect(() => {
    if (!mounted() || !enabled() || !visible()) return;
    const restoring = restore();
    if (restoring) {
      if (options.count() < restoring.count && options.more?.()) options.load?.();
      else {
        if (scroller) scroller.scrollTop = restoring.offset;
        setRestore(undefined);
        untrack(() => {
          core?.refresh();
          read();
          retainedOffset = restoring.offset;
        });
      }
    } else if (total() - view().top - view().height <= VIRTUAL_PREFETCH_PX && options.more?.()) options.load?.();
  });
  return {
    indices,
    tail,
    sticky,
    ready: () => mounted() && visible(),
    approaching: () => view().top + view().height + VIRTUAL_PREFETCH_PX,
    gap: (index: number) => gaps().get(index) ?? 0,
    scrollToIndex: (index: number) => {
      core?.scrollToIndex(index);
      read();
    },
  };
};
