import {
  type Accessor,
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  DEV,
  For,
  type JSX,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { isServer } from "solid-js/web";
import { useVirtualPaging, useVirtualRows, type VirtualOptions, type VirtualPaging } from "./behavior/virtual";
import { Failed } from "./failed";
import { safeProps } from "./safe-props";
import { useVirtualMessages } from "./virtual-messages";

/**
 * The controls of an element that Tab stops at, in order: those in the sequence (`tabIndex` 0 or more), enabled, drawn
 * and visible, and outside an inert part.
 */
const tabStops = (element: Element) =>
  [...element.querySelectorAll<HTMLElement>("*")].filter(
    (control) =>
      control.tabIndex >= 0 &&
      !control.matches(":disabled") &&
      control.closest("[inert]") === null &&
      control.getClientRects().length > 0 &&
      getComputedStyle(control).visibility === "visible",
  );

export type VirtualTableBodyProps<T> = VirtualOptions & {
  /** The app flattens its query pages into rows and owns updates and deduplication, as with `VirtualList`. */
  items: readonly T[];
  /** Stable row identity; never an array index. A repeated key shows its first row only. */
  rowKey: (item: T) => string;
  /**
   * Makes the item's one `<tr>`, once for its `rowKey`: `item()` is its object now and `index()` its place now, so the
   * row keeps its focus and an open menu while rows come or go before it. The body marks the row it returns with its
   * place (`data-virtual-index`, `aria-rowindex`); a group's head is an item of its own.
   */
  row: (item: Accessor<T>, index: Accessor<number>) => JSX.Element;
  /** How many columns the table has: a spacer row spans all of them. */
  columns: number;
  /**
   * The height in px of the item's row before it was drawn. A drawn row is measured, and a row not drawn yet takes its
   * estimate scaled by how the drawn rows of the same estimate compare to it, so a phone layout with taller rows keeps
   * its scrollbar.
   */
  estimate: (item: T) => number;
  /** Rows of the table's head before the body, so `aria-rowindex` counts from the table's first row (1 by default). */
  headRows?: number;
  /**
   * The app's continuation state, as with `VirtualList` (its `createInfinite` or the same four accessors): the body then
   * loads the next page as the view nears the loaded end, and a reload or Back comes back to a place beyond the first
   * page by loading the pages up to it again, one at a time, until a page adds no rows or fails. The app still draws its
   * own "N more" row with the retry after this body.
   */
  paging?: VirtualPaging;
  /**
   * While true, the app reads rows again that the list held before a reload or Back (in one request, after the server's
   * page): the body waits with the place stored under `restoreKey`, and comes back to its offset once they stand.
   */
  loading?: boolean;
};

/**
 * The body of an app's own `<table>` for unbounded rows, with the same engine as `Table` with `virtual` and
 * `VirtualList`: only the rows in and near the view are in the page, with a spacer row before and after them. The app
 * keeps its markup, its columns and its stylesheet; the body owns which rows exist, their places, the kept focus and the
 * place a reload or Back comes back to (`restoreKey`). With `paging` it loads the next page near the end and the pages
 * up to a stored place; the control for more stays the app's: "N more" in a row of a second `<tbody>` after this one.
 * Set `aria-rowcount` on the table when not every row is loaded.
 *
 * The table lays out its columns fixed (`table-layout: fixed`, widths on the head's cells) and has no vertical
 * `border-spacing`: the window holds only some rows, so columns sized by their content would change as it scrolls, and
 * spacing between rows lies outside the measured heights. Development builds warn when the table does otherwise.
 */
export const VirtualTableBody = <T,>(incoming: VirtualTableBodyProps<T>) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  let root: HTMLTableSectionElement | undefined;
  let warnedDuplicate = false;
  let warnedRow = false;
  /** The rows by key, the first of a repeated key only, and where each stands. */
  const entries = createMemo(() => {
    const keys: string[] = [];
    const rows: T[] = [];
    const index = new Map<string, number>();
    for (const item of props.items) {
      const key = props.rowKey(item);
      if (index.has(key)) {
        if (DEV && !warnedDuplicate) {
          warnedDuplicate = true;
          console.warn(`VirtualTableBody: duplicate rowKey "${key}". Row keys must be unique.`);
        }
        continue;
      }
      index.set(key, keys.length);
      keys.push(key);
      rows.push(item);
    }
    return { keys, index, rows };
  });
  // Drawn heights by key; a new width (the phone layout) measures again.
  const measured = new Map<string, number>();
  let measuredWidth: number | undefined;
  const [version, setVersion] = createSignal(0);
  /**
   * How the drawn rows compare to their estimates: the scale for a row not drawn yet, from the drawn rows of its own
   * estimate, else from all drawn rows. Rows and group heads grow apart on the phone (58 px rows estimated at 44, heads
   * of 34 that stay near it); one scale for both missed a list's end by rows after a first view of few rows (#4942).
   */
  const scale = createMemo(() => {
    version();
    const byEstimate = new Map<number, { drawn: number; estimated: number }>();
    const all = { drawn: 0, estimated: 0 };
    const { keys, rows } = entries();
    keys.forEach((key, index) => {
      const height = measured.get(key);
      if (height === undefined) return;
      const estimate = props.estimate(rows[index]!);
      const same = byEstimate.get(estimate) ?? { drawn: 0, estimated: 0 };
      for (const sum of [same, all]) {
        sum.drawn += height;
        sum.estimated += estimate;
      }
      byEstimate.set(estimate, same);
    });
    const ratio = (sum: { drawn: number; estimated: number }) => (sum.drawn && sum.estimated ? sum.drawn / sum.estimated : undefined);
    const overall = ratio(all) ?? 1;
    return (estimate: number) => {
      const same = byEstimate.get(estimate);
      return (same && ratio(same)) ?? overall;
    };
  });
  const measure = () => {
    if (!root) return;
    const width = root.getBoundingClientRect().width;
    let changed = false;
    if (width !== measuredWidth) {
      changed = measured.size > 0;
      measured.clear();
      measuredWidth = width;
    }
    for (const row of root.querySelectorAll<HTMLElement>(":scope > tr[data-virtual-key]")) {
      const height = row.getBoundingClientRect().height;
      const key = row.dataset.virtualKey!;
      // a row out of the page's layout (hidden) says nothing about its height
      if (!height || Math.abs((measured.get(key) ?? 0) - height) < 0.5) continue;
      measured.set(key, height);
      changed = true;
    }
    if (changed) setVersion((value) => value + 1);
  };
  const windowed = useVirtualRows({
    count: () => entries().keys.length,
    key: (index) => entries().keys[index],
    height: (index) => {
      version();
      const { keys, rows } = entries();
      const estimate = props.estimate(rows[index]!);
      return measured.get(keys[index]!) ?? estimate * scale()(estimate);
    },
    root: () => root,
    restoreKey: () => props.restoreKey,
    initialKey: () => props.initialKey,
    paging: () => props.paging,
    more: () => props.paging?.hasMore() ?? false,
    failed: () => paging.failed(),
    loading: () => props.loading === true || paging.waiting() || (props.paging?.loadingMore() ?? false),
    load: () => void paging.load(),
    measure,
  });
  const t = useVirtualMessages();
  // A page that adds no rows counts as no progress: after ten in a row the body stops asking (`failed`), so neither the
  // prefetch nor a stored place loops on a continuation that never ends.
  const paging = useVirtualPaging({
    rows: () => props.items,
    key: (item) => props.rowKey(item),
    paging: () => props.paging,
    restoring: () => windowed.restoring(),
    loaded: (count) => t().loaded({ count }),
  });
  // The window holds only some rows: a table that sized its columns by their content would size them by the rows in
  // the window and change them as it scrolls, and vertical spacing between rows lies outside the measured heights.
  if (DEV)
    onMount(() => {
      const table = root?.closest("table");
      if (!table) return;
      const style = getComputedStyle(table);
      const vertical = style.borderSpacing.split(" ").at(-1) ?? "0px";
      if (style.display === "table" && style.tableLayout !== "fixed")
        console.warn("VirtualTableBody: its table needs `table-layout: fixed`, so the columns keep their widths as rows come and go.");
      if (style.borderCollapse === "separate" && Number.parseFloat(vertical) !== 0)
        console.warn("VirtualTableBody: its table needs no vertical `border-spacing`; the rows' heights are measured without it.");
    });
  // rows that came into the window are measured once they stand
  createEffect(() => {
    windowed.indices();
    untrack(measure);
  });
  /** The rows in the window, by key: a row that moves keeps its element; only rows that come into the window are made. */
  const shown = createMemo(() => windowed.indices().flatMap((index) => entries().keys[index] ?? []), undefined, {
    equals: (a, b) => a.length === b.length && a.every((key, at) => key === b[at]),
  });
  const head = () => props.headRows ?? 1;
  /**
   * Tab and Shift+Tab out of a row reach the row next to it in the data, as in a table that holds every row: a focused
   * row the view scrolled away from stands alone, so its neighbour is mounted first, and the browser's own move then
   * lands in it. A group's head without a control is passed over.
   */
  const tab = (event: KeyboardEvent) => {
    if (event.key !== "Tab" || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    const row = target instanceof Element ? target.closest<HTMLElement>("[data-virtual-index]") : null;
    if (!root || !row || row.parentElement !== root) return;
    const own = tabStops(row);
    if (own.length && own[event.shiftKey ? 0 : own.length - 1] !== target) return;
    const step = event.shiftKey ? -1 : 1;
    const count = entries().keys.length;
    for (let next = Number(row.dataset.virtualIndex) + step; next >= 0 && next < count; next += step) {
      let neighbour = root.querySelector<HTMLElement>(`:scope > [data-virtual-index="${next}"]`);
      if (!neighbour) {
        windowed.scrollToIndex(next);
        neighbour = root.querySelector<HTMLElement>(`:scope > [data-virtual-index="${next}"]`);
      }
      if (!neighbour || tabStops(neighbour).length) return;
    }
  };
  return (
    // its role said: an app's phone layout of blocks (`display: block`) takes a table's own roles from it in WebKit
    <tbody ref={root} role="rowgroup" data-k2-part="VirtualTableBody" onKeyDown={tab}>
      <Show when={windowed.previousFailed()}>
        <tr>
          <td colSpan={props.columns}>
            <Failed text={t().failed} onRetry={windowed.retryPrevious} />
          </td>
        </tr>
      </Show>
      <For each={shown()}>
        {(key) => {
          // a row that left the data keeps its last place and object until it goes
          const index = createMemo<number>((before) => entries().index.get(key) ?? before, 0);
          const item = createMemo<T>(
            (before) => {
              const at = entries().index.get(key);
              return at === undefined ? before : entries().rows[at]!;
            },
            untrack(() => entries().rows[index()]!),
          );
          const node = untrack(() => props.row(item, index));
          if (!isServer) {
            if (node instanceof HTMLTableRowElement)
              createRenderEffect(() => {
                node.dataset.virtualKey = key;
                node.dataset.virtualIndex = String(index());
                node.setAttribute("aria-rowindex", String(index() + head() + 1));
              });
            else if (DEV && !warnedRow) {
              warnedRow = true;
              console.warn("VirtualTableBody: `row` must return exactly one <tr>.");
            }
          }
          return (
            <>
              <Show when={windowed.gap(index()) > 0}>
                <tr class="k2-virtual-gap" aria-hidden="true">
                  <td class="k2-virtual-gap-cell" colSpan={props.columns} style={{ height: `${windowed.gap(index())}px` }} />
                </tr>
              </Show>
              {node}
            </>
          );
        }}
      </For>
      <Show when={windowed.tail() > 0}>
        <tr class="k2-virtual-gap" aria-hidden="true">
          <td class="k2-virtual-gap-cell" colSpan={props.columns} style={{ height: `${windowed.tail()}px` }} />
        </tr>
      </Show>
    </tbody>
  );
};
