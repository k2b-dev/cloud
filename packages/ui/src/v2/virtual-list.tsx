import {
  type Accessor,
  createEffect,
  createMemo,
  createSignal,
  DEV,
  For,
  type JSX,
  onCleanup,
  onMount,
  children as resolveChildren,
  Show,
  untrack,
} from "solid-js";
import {
  focusSoon,
  type RowsHandle,
  shows,
  useRowHeights,
  useVirtualPaging,
  useVirtualRows,
  type VirtualOptions,
  type VirtualPaging,
  virtualTailHeight,
} from "./behavior/virtual";
import { chooseInRange, ListRows } from "./content";
import { Failed } from "./failed";
import { ListGroupHead, type ListGroupProps } from "./list-group";
import { keepRowFocus, useRowFocusLeft } from "./row-focus";
import { safeProps } from "./safe-props";
import { type LoadingProps, LoadingRows, LoadingStatus } from "./states";
import { heights } from "./tokens";
import { useVirtualMessages } from "./virtual-messages";

/**
 * How a row is made: `children` with the row's object and its place now, made again when either changes; or `row`, a
 * row that stays by its `rowKey` and reads its object and its place as they change.
 */
export type VirtualListRender<T> =
  | {
      /**
       * Makes the row from its object and its place; a new object or another place makes it again, so focus and an open
       * menu inside it do not stay then. Use `row` for lists with focus, menus or live data.
       */
      children: (item: T, index: number) => JSX.Element;
      row?: never;
    }
  | {
      /**
       * Makes the row once for its `rowKey`, as Solid's `Index` does: `item()` is its object now and `index()` its place
       * now. When rows come or go before it, or a fresh response brings a new object with the same key, the row stays,
       * and so do its focus and an open menu.
       */
      row: (item: Accessor<T>, index: Accessor<number>) => JSX.Element;
      children?: never;
    };

export type VirtualListProps<T> = VirtualOptions &
  VirtualListRender<T> & {
    /** The app flattens query.pages() into rows and owns updates and deduplication. */
    items: readonly T[];
    /** Stable row identity; never an array index or an already rendered element. A repeated key shows its first row only. */
    rowKey: (item: T) => string;
    /**
     * The same row shape as its children; the primitive owns the corresponding height. Each row is exactly that slot: each
     * of its lines is cut to one line with "…", and with two or three lines a mark or a person is 32 px at every width.
     */
    lines?: 1 | 2 | 3;
    /** Three-line message links with read actions, separate selection boxes and previews of clipped words. */
    messages?: boolean;
    /** Keep the full-width divider of a `List cut` beside a leading avatar or mark. Sections keep their spacing. */
    fullDividers?: boolean;
    /** A mark or avatar in a one-line row needs its standard 44 px place. */
    marked?: boolean;
    label: string;
    /**
     * What the app draws above the rows, such as the names of its columns (a screen ported from its mockup). It stays in
     * view while the rows scroll; the heads of groups and a row that is brought into view stand below it. Columns of data
     * belong in a `Table`.
     */
    head?: JSX.Element;
    /** Rows of each group must be consecutive. The current head sticks while its rows scroll. */
    group?: (item: T) => ListGroupProps & { key: string };
    /** The app's createInfinite continuation state; items stay app-owned. */
    paging?: VirtualPaging;
    /** Reveals a row by its `rowKey` from the app, such as a shortcut that moves to the next row (`RowsHandle`). */
    ref?: RowsHandle | ((handle: RowsHandle) => void);
    /**
     * One loading row in the app's own row markup, in skeleton form: the shape of the rows to come. While the next page
     * loads, the end of the list draws three of them in row slots, on the rows' edge. Without it, the end shows the
     * generic loading rows of `lines`.
     */
    loadingRow?: () => JSX.Element;
    /**
     * What the `Row`s hold besides their `lines`, as `Loading` takes it (`lead`, `time`, `action`, `end`, `marks`), so
     * the generic loading rows at the end have the shape of the rows to come: `{ lead: "avatar", time: true }` for rows
     * of a person with a time, or `{ lead: "timeline" }` with `lines={2}` for a virtual `Digest.Event timeline`,
     * which then also sets the height of its slot: two lines in a narrow list, one line from 700 px.
     * Leave it out with `loadingRow`.
     */
    loadingShape?: Pick<LoadingProps, "lead" | "time" | "action" | "end" | "marks">;
    /**
     * The height in px of every row's slot, its line included, for rows the app draws in its own markup at a fixed
     * height of their own (a screen ported from its mockup); not an estimate. The window, a restored place and the end
     * of the list use it instead of the height of `lines`. It is the slot's least height and the row fills it: where the
     * row's own styles make every row taller at a width (a port's container query on a narrow screen), the slots take
     * that height in the server's markup already, and the list measures it. Use `"auto"` for rows that expand:
     * `lines` gives the closed height and each visible row is measured by key. Leave it out for `Row`s: they take the
     * height of their `lines`. A value of 0 or less counts as left out.
     */
    rowHeight?: number | "auto";
  };

/** Whether a group's head says and does the same: its words, its count and every part of its action, its menu too. */
const sameHead = (before: ListGroupProps, now: ListGroupProps) => {
  const [a, b] = [before.action, now.action];
  return (
    before.label === now.label &&
    before.count === now.count &&
    (a === b ||
      (a !== undefined &&
        b !== undefined &&
        a.label === b.label &&
        a.href === b.href &&
        a.icon === b.icon &&
        a.disabled === b.disabled &&
        a.busy === b.busy &&
        a.onClick === b.onClick &&
        a.onNavigate === b.onNavigate &&
        a.meta === b.meta &&
        a.forward === b.forward &&
        a.items === b.items))
  );
};

/** A List for unbounded data. The ordinary List loads none of this component or its behaviour. */
export const VirtualList = <T,>(incoming: VirtualListProps<T>) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useVirtualMessages();
  const messages = untrack(() => props.lines === 3 && props.messages);
  const continuation = createMemo(() => props.paging);
  type Entry = { row: T; key: string } | { group: ListGroupProps & { key: string } };
  /** An entry's identity in the list: a row by its `rowKey`, a group's head by its key; never its place. */
  const identity = (entry: Entry) => ("row" in entry ? `row:${entry.key}` : `group:${entry.group.key}`);
  let previousEntries = new Map<string, Entry>();
  let warnedDuplicate = false;
  const entries = createMemo(() => {
    const out: Entry[] = [];
    const kept = new Map<string, Entry>();
    let previous: string | undefined;
    props.items.forEach((row) => {
      const key = props.rowKey(row);
      if (kept.has(`row:${key}`)) {
        if (DEV && !warnedDuplicate) {
          warnedDuplicate = true;
          console.warn(`VirtualList: duplicate rowKey "${key}". Row keys must be unique.`);
        }
        return;
      }
      const group = props.group?.(row);
      if (group && group.key !== previous) {
        const head = `group:${group.key}`;
        const before = previousEntries.get(head);
        const entry = before && "group" in before && sameHead(before.group, group) ? before : { group };
        kept.set(head, entry);
        out.push(entry);
      }
      previous = group?.key;
      const before = previousEntries.get(`row:${key}`);
      // the same row stays the same entry wherever it stands, so what draws it stays too
      const entry = before && "row" in before && before.row === row ? before : { row, key };
      kept.set(`row:${key}`, entry);
      out.push(entry);
    });
    previousEntries = kept;
    return out;
  });
  /** Where each entry stands now, and each row's place among the rows. */
  const places = createMemo(() => {
    const index = new Map<string, number>();
    const position = new Map<string, number>();
    let rows = 0;
    entries().forEach((entry, at) => {
      index.set(identity(entry), at);
      if ("row" in entry) position.set(entry.key, rows++);
    });
    return { index, position };
  });
  const [measuredHeight, setMeasuredHeight] = createSignal<number>();
  const rowHeight = () => {
    const value = props.rowHeight;
    return typeof value === "number" && value > 0 ? value : undefined;
  };
  const automatic = () => props.rowHeight === "auto";
  const height = () => measuredHeight() ?? rowHeight() ?? (props.lines === 3 ? 73 : props.lines === 2 ? 53 : props.marked ? 44 : 40);
  const timeline = () => props.loadingShape?.lead === "timeline";
  /** A group's head is as high as one of a table, the day of a history keeps its air (`--k2-virtual-group`, v2.css). */
  const groupHeight = () => (timeline() ? 44 : heights.columns);
  let root: HTMLDivElement | undefined;
  let end: HTMLDivElement | undefined;
  const left = useRowFocusLeft();
  // A row's focus goes to its neighbour in the data when the row leaves it, mounted first: the window keeps the focused
  // row however far it scrolled, so the next mounted row may stand thousands of rows away.
  onMount(() => {
    const list = root;
    if (!list) return;
    const at = (index: number) => list.querySelector<HTMLElement>(`:scope > [data-virtual-index="${index}"]`);
    onCleanup(
      keepRowFocus(list, {
        rows: () => list.querySelectorAll<HTMLElement>(":scope > .k2-virtual-item[data-virtual-key]"),
        left,
        data: {
          mark: (row) => {
            const index = places().index.get(`row:${row.dataset.virtualKey}`);
            return index === undefined ? undefined : { order: entries(), index };
          },
          neighbour: ({ order, index }) => {
            const now = places().index;
            const find = (from: number, step: 1 | -1) => {
              for (let place = from; place >= 0 && place < order.length; place += step) {
                const entry = order[place]!;
                const found = "row" in entry ? now.get(identity(entry)) : undefined;
                if (found !== undefined) return found;
              }
            };
            const next = find(index + 1, 1) ?? find(index - 1, -1);
            if (next === undefined) return null;
            windowed.scrollToIndex(next);
            return at(next) ?? undefined;
          },
        },
      }),
    );
  });
  // a row's deed went below its text or came back (row-deed.ts), also without a new width of the list
  onMount(() => {
    const list = root;
    if (!list) return;
    // once a frame, however many rows moved their deeds in it
    let frame = 0;
    const again = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    list.addEventListener("k2-row-height", again);
    onCleanup(() => list.removeEventListener("k2-row-height", again));
  });
  const sizes = useRowHeights(
    () => root,
    () => places().position,
  );
  // Rows whose deed went below their text (row-deed.ts) stand taller than the slot of their `lines`. From the first of
  // them on, the list measures each drawn row, as it does for `rowHeight="auto"`.
  let uneven = false;
  const taller = ":scope > .k2-virtual-item > .k2-row[data-deed-below]";
  const measure = () => {
    uneven ||= !!root?.querySelector(taller);
    // an event's own line is its closed height, also while its detail is open; other rows that unfold keep the height of `lines`
    const sample = root?.querySelector<HTMLElement>(
      automatic()
        ? ":scope > .k2-virtual-item > .k2-event > .k2-row"
        : ".k2-virtual-item:not([data-group], :has(> .k2-row[data-deed-below]))",
    );
    const measured = sample?.getBoundingClientRect().height;
    if (measured) setMeasuredHeight(measured);
    if (automatic() || uneven) return sizes.measure();
  };
  const windowed = useVirtualRows({
    count: () => entries().length,
    key: (index) => {
      const entry = entries()[index];
      return entry ? identity(entry) : undefined;
    },
    height: (index) => {
      const entry = entries()[index]!;
      if ("group" in entry) return groupHeight();
      return sizes.get(entry.key) ?? height();
    },
    endHeight: () => (continuation()?.hasMore() ? virtualTailHeight(height(), paging.failed()) : 0),
    root: () => root,
    sticky: (index) => "group" in entries()[index]!,
    restoreKey: () => props.restoreKey,
    initialKey: () => (props.initialKey === undefined ? undefined : `row:${props.initialKey}`),
    paging: continuation,
    more: () => continuation()?.hasMore() ?? false,
    failed: () => paging.failed(),
    loading: () => paging.waiting() || (continuation()?.loadingMore() ?? false),
    load: () => void paging.load(),
    measure,
  });
  /** The entries in the window, by identity; a gap in the data (not loaded yet) by its place. */
  const shown = createMemo(
    () =>
      windowed.indices().map((index) => {
        const entry = entries()[index];
        return entry ? identity(entry) : `place:${index}`;
      }),
    undefined,
    { equals: (a, b) => a.length === b.length && a.every((key, at) => key === b[at]) },
  );
  // A new window can have the same total height while different rows are open.
  createEffect(() => {
    shown();
    if (!automatic() && !uneven) return;
    untrack(sizes.measure);
  });
  const paging = useVirtualPaging({
    rows: () => props.items,
    key: (row) => props.rowKey(row),
    paging: continuation,
    restoring: () => windowed.restoring(),
    loaded: (count) => t().loaded({ count }),
    focus: (rowKey, scroll) => {
      const row = root?.querySelector<HTMLElement>(`:scope > [data-virtual-key="${CSS.escape(rowKey)}"]`);
      if (scroll && shows(row)) handle.reveal(rowKey);
      else focusRow(row);
    },
  });
  const move = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !(event.target instanceof HTMLElement) || event.altKey || event.ctrlKey || event.metaKey) return;
    // Text fields and menus retain their own keys; row links/buttons use the list's linear navigation.
    if (event.target.closest("input:not(.k2-mark-input), textarea, select, [role=menu], [contenteditable=true]")) return;
    const row = event.target.closest<HTMLElement>("[data-virtual-index]");
    if (!row) return;
    const current = Number(row.dataset.virtualIndex);
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    let next = event.key === "Home" ? 0 : event.key === "End" ? entries().length - 1 : current + step;
    if (!step && event.key !== "Home" && event.key !== "End") return;
    while (entries()[next] && "group" in entries()[next]!) next += event.key === "End" ? -1 : step || 1;
    if (next < 0 || next >= entries().length) return;
    event.preventDefault();
    const at = (index: number) => root?.querySelector<HTMLElement>(`[data-virtual-index="${index}"]`);
    // Shift+arrow reaches the next row that can be chosen. Only a mounted row says whether it can, so the window follows.
    if (step && event.shiftKey)
      for (; next >= 0 && next < entries().length; next += step) {
        if ("group" in entries()[next]!) continue;
        if (!at(next)) windowed.scrollToIndex(next);
        if (!at(next)?.querySelector(".k2-row[data-select-unavailable]")) break;
      }
    if (next < 0 || next >= entries().length) {
      windowed.scrollToIndex(current);
      return;
    }
    // A drawn row (one step away, mostly) only comes into view, below a sticky group head (its scroll margin); a row
    // not drawn is scrolled to first and set below the head once the window has kept its offset (a microtask).
    let element = at(next);
    if (element) element.scrollIntoView({ block: "nearest" });
    else {
      windowed.scrollToIndex(next);
      const drawn = at(next);
      element = drawn;
      if (drawn) queueMicrotask(() => drawn.isConnected && drawn.scrollIntoView({ block: "nearest" }));
    }
    if (step && event.shiftKey) {
      const current = row.querySelector(".k2-row");
      const target = element?.querySelector(".k2-row");
      if (current && target) {
        chooseInRange.get(current)?.(false);
        chooseInRange.get(target)?.(true);
      }
    }
    focusRow(element);
  };
  /**
   * A row takes the focus on its link or button, else itself, without scrolling: the list brings it into view itself.
   * WebKit brings a focused element into view only at its next rendering update, and would pull a scroll made before it
   * back to the row (#6053).
   */
  const focusRow = (element: HTMLElement | null | undefined) =>
    (element?.querySelector<HTMLElement>("a[href], button:not(:disabled), [tabindex]") ?? element)?.focus({ preventScroll: true });
  // A reveal while the list is hidden (a phone's list behind an open entry, which never drew a row) waits until it
  // shows, and then takes the focus only if it has not gone elsewhere: to a control in view.
  let whenShown: string | undefined;
  createEffect(() => {
    if (!windowed.ready() || whenShown === undefined) return;
    const rowKey = whenShown;
    whenShown = undefined;
    const now = document.activeElement;
    if (!now || now === document.body || now.getClientRects().length === 0) handle.reveal(rowKey);
  });
  const handle: RowsHandle = {
    reveal: (rowKey) => {
      if (!places().index.has(`row:${rowKey}`) || !root) return false;
      whenShown = windowed.ready() ? undefined : rowKey;
      if (whenShown) {
        windowed.prepareReveal();
        return true;
      }
      // A three-line list can become tabular when a reader closes, before the next resize observation.
      if (props.lines === 3) measure();
      // A drawn row only comes into view, below a sticky group head (its scroll margin); a row not drawn yet is
      // scrolled to and focused in the next frame. Rows that came in the same update may have moved the view.
      focusSoon(() => {
        const row = root?.querySelector<HTMLElement>(`:scope > [data-virtual-key="${CSS.escape(rowKey)}"]`);
        if (!row) {
          const index = places().index.get(`row:${rowKey}`);
          if (index !== undefined) windowed.scrollToIndex(index);
          return false;
        }
        windowed.revealRow(row);
        focusRow(row);
        return row.contains(document.activeElement);
      });
      return true;
    },
  };
  if (typeof props.ref === "function") props.ref(handle);
  // made once and read from here: a `Show` that read the prop again would make it again, and a hydrating browser
  // could not claim the second one
  const head = resolveChildren(() => props.head);
  const [headBox, setHeadBox] = createSignal<HTMLElement>();
  // How high the app's head is now: 0 where its own styles hide it. In the server's page the script before the first
  // paint says it (fold-prepaint.ts). Measured in the delivery that changes it and watched from the next frame, as
  // table-room.ts does; it moves what sticks and nothing else, so no size follows from it.
  createEffect(() => {
    const box = headBox();
    const list = root;
    if (!box || !list) return;
    const measure = () => list.style.setProperty("--k2-virtual-head", `${box.getBoundingClientRect().height}px`);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(measure);
    const frame = requestAnimationFrame(() => sizes.observe(box));
    onCleanup(() => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
    });
  });
  const list = (
    <div
      ref={root}
      class="k2-list k2-virtual"
      data-k2-part="VirtualList"
      data-lines={props.lines ?? 1}
      data-messages={messages ? "" : undefined}
      data-full-dividers={messages || props.fullDividers ? "" : undefined}
      data-marked={props.marked ? "" : undefined}
      data-grouped={props.group ? "" : undefined}
      data-row-height={automatic() ? "auto" : rowHeight() ? "" : undefined}
      data-timeline={timeline() ? "" : undefined}
      style={rowHeight() ? { "--k2-virtual-row": `${rowHeight()}px` } : undefined}
      role="list"
      aria-label={props.label}
      onKeyDown={move}
    >
      {/* By identity, not by place: an entry that moves (rows came before it) keeps its element; only entries that come
          into the window are made. */}
      <Show when={windowed.previousFailed()}>
        <Failed quiet text={t().failed} onRetry={windowed.retryPrevious} />
      </Show>
      <ListRows messages={messages} from={() => root}>
        <For each={shown()}>
          {(key) => {
            const index = () => places().index.get(key) ?? -1;
            const entry = () => entries()[index()];
            const row = () => {
              const value = entry();
              return value && "row" in value ? value : undefined;
            };
            const group = () => {
              const value = entry();
              return value && "group" in value ? value.group : undefined;
            };
            /** The row's place among the rows now; a row that left the data keeps its last one until it goes. */
            const position = createMemo<number>((before) => {
              const value = row();
              return (value && places().position.get(value.key)) ?? before;
            }, 0);
            const content = (current: Accessor<{ row: T; key: string }>) => {
              const make = props.row;
              if (make) {
                // made once for its key: the object and the place are read as they change
                const item = createMemo(() => current().row);
                return untrack(() => make(item, position));
              }
              // as `children` always did: made again for a new object or another place
              const children = props.children;
              if (!children) return undefined;
              const made = createMemo(() => ({ entry: current(), at: position() }), undefined, {
                equals: (a, b) => a.entry === b.entry && a.at === b.at,
              });
              return (
                <Show when={made()} keyed>
                  {(value) => untrack(() => children(value.entry.row, value.at))}
                </Show>
              );
            };
            return (
              <>
                <Show when={windowed.gap(index()) > 0}>
                  <div class="k2-virtual-gap" role="presentation" aria-hidden="true" style={{ height: `${windowed.gap(index())}px` }} />
                </Show>
                {/* Every entry is an item of the list, a group's head too, and counts in one sequence: "3 of 14" says where
                  it stands among all that the list holds. */}
                <div
                  class="k2-virtual-item"
                  role="listitem"
                  data-virtual-index={index()}
                  data-virtual-key={row()?.key}
                  data-group={group() ? "" : undefined}
                  data-last={index() === entries().length - 1 && !continuation()?.hasMore() ? "" : undefined}
                  aria-posinset={index() + 1}
                  aria-setsize={continuation()?.hasMore() ? -1 : entries().length}
                  // a group's head takes no focus; the keys move from row to row
                  tabindex={group() ? undefined : -1}
                >
                  <Show when={group()}>{(head) => <ListGroupHead label={head().label} count={head().count} action={head().action} />}</Show>
                  <Show when={row()}>{(entry) => content(entry)}</Show>
                </div>
              </>
            );
          }}
        </For>
      </ListRows>
      <Show when={windowed.tail() > 0}>
        <div class="k2-virtual-gap" role="presentation" aria-hidden="true" style={{ height: `${windowed.tail()}px` }} />
      </Show>
      <Show when={continuation()?.hasMore()}>
        <div
          ref={end}
          class="k2-virtual-end"
          role="listitem"
          data-virtual-index={entries().length}
          style={{ "min-height": `${windowed.size(entries().length)}px` }}
          aria-busy={continuation()?.loadingMore() ? "true" : undefined}
        >
          <Show
            when={paging.failed()}
            fallback={
              <Show when={props.loadingRow} fallback={<LoadingRows {...props.loadingShape} rows={3} lines={props.lines ?? 1} />}>
                {(loadingRow) => (
                  <>
                    <LoadingStatus />
                    <For each={[0, 1, 2]}>
                      {() => (
                        <div class="k2-virtual-slot" aria-hidden="true" inert>
                          {loadingRow()()}
                        </div>
                      )}
                    </For>
                  </>
                )}
              </Show>
            }
          >
            <Failed text={t().failed} onRetry={() => void paging.retry(end)} />
          </Show>
        </div>
      </Show>
    </div>
  );
  return (
    <>
      <Show when={head()}>
        <div ref={setHeadBox} class="k2-virtual-head">
          {head()}
        </div>
      </Show>
      {list}
    </>
  );
};
