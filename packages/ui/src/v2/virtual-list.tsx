import { type Accessor, createMemo, createSignal, For, type JSX, Show, untrack } from "solid-js";
import { useVirtualPaging, useVirtualRows, type VirtualOptions, type VirtualPaging, virtualTailHeight } from "./behavior/virtual";
import { chooseInRange } from "./content";
import { Failed } from "./failed";
import { ListGroupHead, type ListGroupProps } from "./list-group";
import { safeProps } from "./safe-props";
import { Loading } from "./states";
import { useVirtualMessages } from "./virtual-messages";

export type VirtualListProps<T> = VirtualOptions & {
  /** The app flattens query.pages() into rows and owns updates and deduplication. */
  items: readonly T[];
  /** Stable row identity; never an array index or an already rendered element. */
  rowKey: (item: T) => string;
  /**
   * The same row shape as its children; the primitive owns the corresponding height. Each row is exactly that slot: each
   * of its lines is cut to one line with "…", and with two or three lines a mark or a person is 32 px at every width.
   */
  lines?: 1 | 2 | 3;
  /** A mark or avatar in a one-line row needs its standard 44 px place. */
  marked?: boolean;
  label: string;
  /** Rows of each group must be consecutive. The current head sticks while its rows scroll. */
  group?: (item: T) => ListGroupProps & { key: string };
  /** The app's createInfinite continuation state; items stay app-owned. */
  paging?: VirtualPaging;
  /**
   * Makes only mounted rows; recycled rows keep no JSX or DOM cache. A mounted row stays by its `rowKey` while rows
   * before it come or go, so its focus and an open menu stay with it: `index` is its place when it was made, `position`
   * its place now.
   */
  children: (item: T, index: number, position: Accessor<number>) => JSX.Element;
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
  const continuation = createMemo(() => props.paging);
  type Entry = { row: T; key: string } | { group: ListGroupProps & { key: string } };
  /** An entry's identity in the list: a row by its `rowKey`, a group's head by its key; never its place. */
  const identity = (entry: Entry) => ("row" in entry ? `row:${entry.key}` : `group:${entry.group.key}`);
  let previousEntries = new Map<string, Entry>();
  const entries = createMemo(() => {
    const out: Entry[] = [];
    const kept = new Map<string, Entry>();
    let previous: string | undefined;
    props.items.forEach((row) => {
      const group = props.group?.(row);
      if (group && group.key !== previous) {
        const key = `group:${group.key}`;
        const before = previousEntries.get(key);
        const entry = before && "group" in before && sameHead(before.group, group) ? before : { group };
        kept.set(key, entry);
        out.push(entry);
      }
      previous = group?.key;
      const key = props.rowKey(row);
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
  const height = () => measuredHeight() ?? (props.lines === 3 ? 73 : props.lines === 2 ? 53 : props.marked ? 44 : 40);
  let root: HTMLDivElement | undefined;
  const windowed = useVirtualRows({
    count: () => entries().length,
    key: (index) => {
      const entry = entries()[index];
      return entry ? identity(entry) : undefined;
    },
    height: (index) => ("group" in entries()[index]! ? 44 : height()),
    endHeight: () => (continuation()?.hasMore() ? virtualTailHeight(height(), paging.failed()) : 0),
    root: () => root,
    sticky: (index) => "group" in entries()[index]!,
    restoreKey: () => props.restoreKey,
    more: () => continuation()?.hasMore() ?? false,
    failed: () => paging.failed(),
    loading: () => paging.waiting() || (continuation()?.loadingMore() ?? false),
    load: () => void paging.load(),
    measure: () => {
      const sample = root?.querySelector<HTMLElement>(".k2-virtual-item:not([data-group])");
      if (sample) setMeasuredHeight(sample.getBoundingClientRect().height);
    },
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
  const paging = useVirtualPaging({
    rows: () => props.items,
    key: (row) => props.rowKey(row),
    paging: continuation,
    restoring: () => windowed.restoring(),
    loaded: (count) => t().loaded({ count }),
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
    windowed.scrollToIndex(next);
    const element = at(next);
    if (step && event.shiftKey) {
      const current = row.querySelector(".k2-row");
      const target = element?.querySelector(".k2-row");
      if (current && target) {
        chooseInRange.get(current)?.(false);
        chooseInRange.get(target)?.(true);
      }
    }
    (element?.querySelector<HTMLElement>("a[href], button:not(:disabled), [tabindex]") ?? element)?.focus();
  };
  return (
    <div
      ref={root}
      class="k2-list k2-virtual"
      data-k2-part="VirtualList"
      data-lines={props.lines ?? 1}
      data-marked={props.marked ? "" : undefined}
      role="list"
      aria-label={props.label}
      onKeyDown={move}
    >
      {/* By identity, not by place: an entry that moves (rows came before it) keeps its element, its focus and an open
          menu; only entries that come into the window are made. */}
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
                <Show when={row()} keyed>
                  {(entry) => {
                    const position = () => places().position.get(entry.key) ?? 0;
                    return props.children(entry.row, untrack(position), position);
                  }}
                </Show>
              </div>
            </>
          );
        }}
      </For>
      <Show when={windowed.tail() > 0}>
        <div class="k2-virtual-gap" role="presentation" aria-hidden="true" style={{ height: `${windowed.tail()}px` }} />
      </Show>
      <Show when={continuation()?.hasMore()}>
        <div
          class="k2-virtual-end"
          role="listitem"
          data-virtual-index={entries().length}
          style={{ height: `${windowed.size(entries().length)}px` }}
          aria-busy={continuation()?.loadingMore() ? "true" : undefined}
        >
          <Show when={paging.failed()} fallback={<Loading rows={3} lines={props.lines ?? 1} />}>
            <Failed text={t().failed} onRetry={() => void paging.retry()} />
          </Show>
        </div>
      </Show>
    </div>
  );
};
