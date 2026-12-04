import { announce } from "./announce";

/** What can hold the focus in a row; its place among them names "the same deed" in another row. */
const controls = "a[href], button, input, select, textarea, [tabindex]";

/**
 * The focus in a row that goes away (deleted, moved to the trash, filtered out, taken by a live update) does not fall
 * to the page: it goes to the same deed of the row after it, else of the row before it, else to the list itself, which
 * then says that no entry is left. The same deed is the control at the same place among the row's controls; where that
 * one cannot take the focus, the row's first one that can, or the row itself where it takes the focus (a `VirtualList`'s
 * item, a tree's row). Nothing happens when the focus was elsewhere, or when it has already moved on (a dialog that
 * closed and gave it back to a control still there). The focus moves without scrolling: the neighbour stands where the
 * row stood, and a list that holds or brings back its place (`keepPlace`, a `VirtualList`'s `restoreKey`) keeps it.
 *
 * The rows are the children of `container` that match `rows`; `left` is what the list says when its last row went, and
 * `home` what takes the focus then (a table rather than its body). Returns the function that stops watching.
 */
export const keepRowFocus = (
  container: HTMLElement,
  rows: string,
  left: () => string,
  home: () => HTMLElement | null = () => container,
) => {
  if (typeof MutationObserver === "undefined") return () => {};
  /** The row of this list an element stands in; none for an element of another list inside one of its rows. */
  const rowOf = (element: Element) => {
    for (let row = element.closest(rows); row; row = row.parentElement?.closest(rows) ?? null)
      if (row.parentElement === container && row instanceof HTMLElement) return row;
    return null;
  };
  const isRow = (node: Node | null): node is HTMLElement =>
    node instanceof HTMLElement && node.parentElement === container && node.matches(rows);
  /** The row that holds the focus, and the place of the focused control among its controls (-1: the row itself). */
  let held: { row: HTMLElement; at: number } | undefined;
  const ownControls = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>(controls)].filter((each) => rowOf(each) === row);
  const takes = (element: HTMLElement) =>
    !element.matches(":disabled, [inert], [inert] *") && element.checkVisibility({ visibilityProperty: true });
  const arrived = (event: FocusEvent) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const row = target && rowOf(target);
    held = row && target ? { row, at: target === row ? -1 : ownControls(row).indexOf(target) } : undefined;
  };
  // A focus that moves out of the list (a dialog, the page) lets the row go; one that is lost with its row keeps it for
  // the change that took the row (a browser may say "focusout" while it takes the row away).
  const departed = () => {
    const row = held?.row;
    queueMicrotask(() => {
      if (row && held?.row === row && row.isConnected && !row.contains(document.activeElement)) held = undefined;
    });
  };
  /** The first row from `node` on, the way `step` goes. */
  const rowFrom = (node: Node | null, step: "nextSibling" | "previousSibling") => {
    for (let at = node; at?.isConnected; at = at[step]) if (isRow(at)) return at;
    return null;
  };
  const changed = (records: MutationRecord[]) => {
    const was = held;
    if (!was || was.row.isConnected) return;
    held = undefined;
    const active = document.activeElement;
    // the focus already stands somewhere else (moved on, or given back by an overlay): it stays there
    if (active && active !== document.body && active.isConnected) return;
    // the change that took the row first; when its neighbours went too (a filter), the others of the same delivery
    const removal = records.findIndex((record) => [...record.removedNodes].some((node) => node === was.row || node.contains(was.row)));
    const near = removal < 0 ? records : [records[removal]!, ...records.slice(removal + 1), ...records.slice(0, removal)];
    const row =
      near.map((record) => rowFrom(record.nextSibling, "nextSibling")).find(Boolean) ??
      near.map((record) => rowFrom(record.previousSibling, "previousSibling")).find(Boolean) ??
      [...container.children].find(isRow);
    if (row) {
      const own = ownControls(row);
      const same = was.at < 0 ? row : own[was.at];
      const target = [same, ...own, row].find((each) => each && (each !== row || row.hasAttribute("tabindex")) && takes(each));
      if (target) {
        target.focus({ preventScroll: true });
        return;
      }
    }
    const place = home();
    if (!place?.isConnected) return;
    if (!place.hasAttribute("tabindex")) place.tabIndex = -1;
    place.focus({ preventScroll: true });
    if (!row) announce(left());
  };
  const watch = new MutationObserver(changed);
  watch.observe(container, { childList: true, subtree: true });
  container.addEventListener("focusin", arrived);
  container.addEventListener("focusout", departed);
  return () => {
    watch.disconnect();
    container.removeEventListener("focusin", arrived);
    container.removeEventListener("focusout", departed);
    held = undefined;
  };
};
