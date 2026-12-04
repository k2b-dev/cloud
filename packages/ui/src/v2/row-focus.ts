import { announce } from "./announce";

/** What can hold the focus in a row. */
const controls = "a[href], button, input, select, textarea, [tabindex]";

/**
 * The place a row's own control stands in, set by the primitive that draws it: `open` (the link or button that opens
 * the row), `select` (its selection box), `tick` (a task's tick), and `action`, the row's one deed (`Row action`, which
 * v2.css knows as the first part of the row's end). Words and buttons the app draws inside a row have none.
 */
const slotOf = (control: HTMLElement, row: HTMLElement) => {
  const marked = control.closest<HTMLElement>("[data-k2-slot]");
  if (marked && row.contains(marked)) return marked.dataset.k2Slot;
  const deed = control.closest(".k2-row[data-action] > .k2-row-end > :first-child");
  return deed && row.contains(deed) ? "action" : undefined;
};
const nameOf = (element: HTMLElement) =>
  `${element.tagName}:${element.getAttribute("role") ?? ""}:${(element.getAttribute("aria-label") ?? element.getAttribute("title") ?? element.textContent ?? "").trim()}`;
const controlsOf = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>(controls)];
const takes = (element: HTMLElement) =>
  !element.matches(":disabled, [inert], [inert] *") && element.checkVisibility({ visibilityProperty: true });

export type RowFocusOptions<Mark> = {
  /** The list's rows now, in their order. */
  rows: () => Iterable<HTMLElement>;
  /** What the list says when its last row went. */
  left: () => string;
  /** What takes the focus when no row is left, given the element the row stood in; the scope by default. */
  home?: (parent: HTMLElement | null) => HTMLElement | null | undefined;
  /**
   * A list that draws only a window of its data: `mark` notes where a row stands in the data while it is there, and
   * `neighbour` mounts and returns the row of the data after it, else before it, or `null` when the data holds none.
   */
  data?: { mark: (row: HTMLElement) => Mark | undefined; neighbour: (mark: Mark) => HTMLElement | null | undefined };
};

/**
 * The focus in a row that goes away (deleted, moved to the trash, filtered out, taken by a live update) does not fall
 * to the page. It goes to the same control of the row after it, else of the row before it, both as they stood before
 * the change. Else it goes to the list itself, which then says that no entry is left. The same control is the one in
 * the same slot (see `slotOf`), whatever its words say now; for a control the app drew, the one control of the same
 * element, role and name (`aria-label`, `title` or words), when the neighbour has exactly one. Else the focus goes to
 * the row itself: the row where it takes the focus, else the link or button that opens it. Nothing happens when the focus was elsewhere, or when it has already moved on (the app or an overlay put
 * it somewhere). The focus moves without scrolling: the neighbour stands where the row stood, and a list that holds or
 * brings back its place keeps it; a windowed list mounts the neighbour of its data first.
 *
 * `scope` is an element that outlives the rows (and, for a table that turns into its empty state, the table). Returns
 * the function that stops watching.
 */
export const keepRowFocus = <Mark = never>(scope: HTMLElement, options: RowFocusOptions<Mark>) => {
  if (typeof MutationObserver === "undefined") return () => {};
  // the control itself: it leaves with its row and still says its slot and its last words then
  type Held = { row: HTMLElement; parent: HTMLElement | null; control?: HTMLElement; order: HTMLElement[]; mark?: Mark };
  let held: Held | undefined;
  const rows = () => [...options.rows()];
  const arrived = (event: FocusEvent) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const order = target ? rows() : [];
    const row = target && order.find((each) => each.contains(target));
    held =
      row && target
        ? {
            row,
            parent: row.parentElement,
            control: target === row ? undefined : target,
            order,
            mark: options.data?.mark(row),
          }
        : undefined;
  };
  // A focus that moves out of the rows (a dialog, the page) lets the row go; one that is lost with its row keeps it for
  // the change that took the row (a browser may say "focusout" while it takes the row away).
  const departed = () => {
    const row = held?.row;
    queueMicrotask(() => {
      if (row && held?.row === row && row.isConnected && !row.contains(document.activeElement)) held = undefined;
    });
  };
  /** The control of `row` that stands for the one that had the focus. */
  const same = (row: HTMLElement, control: HTMLElement | undefined, was: HTMLElement) => {
    const ready = controlsOf(row).filter(takes);
    const itself = (row.hasAttribute("tabindex") && takes(row) ? row : undefined) ?? ready.find((each) => slotOf(each, row) === "open");
    if (!control) return itself;
    const slot = slotOf(control, was);
    if (slot) return ready.find((each) => slotOf(each, row) === slot) ?? itself;
    const name = nameOf(control);
    const named = ready.filter((each) => !slotOf(each, row) && nameOf(each) === name);
    return (named.length === 1 ? named[0] : undefined) ?? itself;
  };
  const changed = () => {
    const was = held;
    if (!was) return;
    // while the row stays, its neighbours and its place in the data are read again, so a later change finds them as
    // they stood right before it
    if (was.row.isConnected) {
      // a control drawn again inside the row (new words, another language) is the one that holds the focus now
      const active = document.activeElement;
      const control = active instanceof HTMLElement && active !== was.row && was.row.contains(active) ? active : was.control;
      held = { ...was, control, order: rows(), mark: options.data?.mark(was.row) };
      return;
    }
    held = undefined;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    // null: no row is left
    let row = options.data && was.mark !== undefined ? options.data.neighbour(was.mark) : undefined;
    if (row === undefined) {
      // a neighbour stands in the same element (a table's body, or its phone list beside it)
      const now = new Set([...rows()].filter((each) => each.parentElement === was.parent));
      const at = was.order.indexOf(was.row);
      const after = was.order.slice(at + 1).find((each) => now.has(each));
      const before = was.order
        .slice(0, Math.max(0, at))
        .reverse()
        .find((each) => now.has(each));
      row = after ?? before ?? (now.size > 0 ? undefined : null);
    }
    const target = row && same(row, was.control, was.row);
    if (target) {
      target.focus({ preventScroll: true });
      return;
    }
    const place = options.home ? options.home(was.parent) : scope;
    if (!place?.isConnected) return;
    if (!place.hasAttribute("tabindex")) place.tabIndex = -1;
    place.focus({ preventScroll: true });
    if (row === null) announce(options.left());
  };
  const watch = new MutationObserver(changed);
  watch.observe(scope, { childList: true, subtree: true });
  scope.addEventListener("focusin", arrived);
  scope.addEventListener("focusout", departed);
  return () => {
    watch.disconnect();
    scope.removeEventListener("focusin", arrived);
    scope.removeEventListener("focusout", departed);
    held = undefined;
  };
};
