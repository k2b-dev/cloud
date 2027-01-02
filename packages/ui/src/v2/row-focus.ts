import { i18n } from "@k2b/stdlib";
import { isVisible } from "../internal/visible";
import { useLocale } from "../intl/locale";
import { announce } from "./announce";

// The words live with the lists that say them, not in the catalogue every island loads.
const messages = /* @__PURE__ */ i18n.define({
  baseLocale: "en",
  messages: { en: { left: "No entries left." }, de: { left: "Keine Einträge mehr." } },
});

/** What a list says when its last row went, in the page's language: read where the list is drawn, for `left`. */
export const useRowFocusLeft = () => {
  const locale = useLocale();
  return () => messages.resolve([locale()]).t.left;
};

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
/** An element by its id, also in a row that has left the page (the label of a control that went with it). */
const byId = (element: HTMLElement, id: string) => {
  const root = element.getRootNode();
  const found =
    root instanceof Document || root instanceof DocumentFragment
      ? root.getElementById(id)
      : root instanceof Element
        ? root.querySelector(`#${CSS.escape(id)}`)
        : null;
  return found ?? element.ownerDocument.getElementById(id);
};
/**
 * A control's element, role and accessible name, in the order assistive technology reads the name: the elements
 * `aria-labelledby` names, `aria-label`, the words, `title`. A control without a name, or with a label that cannot be
 * found, has none and matches nothing.
 */
export const nameOf = (element: HTMLElement) => {
  const by = element.getAttribute("aria-labelledby")?.trim();
  let name: string | undefined;
  if (by) {
    const labels = by.split(/\s+/).map((id) => byId(element, id));
    name = labels.every((label) => label !== null) ? labels.map((label) => label.textContent).join(" ") : undefined;
  } else {
    name =
      [element.getAttribute("aria-label"), element.textContent, element.getAttribute("title")].find((each) => each?.trim()) ?? undefined;
  }
  name = name?.trim();
  return name ? `${element.tagName}:${element.getAttribute("role") ?? ""}:${name}` : undefined;
};
export const controlsOf = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>(controls)];
const takes = (element: HTMLElement) =>
  !element.matches(":disabled, [inert], [inert] *") && isVisible(element, { visibilityProperty: true });

export const uniqueName = (candidates: HTMLElement[], name: string | undefined) => {
  if (!name) return;
  const found = candidates.filter((each) => nameOf(each) === name);
  return found.length === 1 ? found[0] : undefined;
};

// A row without an action takes focus only until the person moves on. In a window it stands in a wrapper.
const rowItself = (row: HTMLElement) => {
  const own = row.matches(".k2-row, tr") ? row : row.querySelector<HTMLElement>(":scope > :is(.k2-row, tr)");
  if (!own || !takes(own)) return;
  if (own.hasAttribute("tabindex")) return own;
  own.tabIndex = -1;
  own.addEventListener("blur", () => own.removeAttribute("tabindex"), { once: true });
  return own;
};

/** The event remains, but a refresh can replace its sentence, end action or expanded details. */
export function keepEventFocus(row: HTMLElement) {
  const page = row.ownerDocument;
  const active = page.activeElement;
  if (!(active instanceof HTMLElement) || !row.contains(active) || active.closest(".k2-event") !== row) return;
  const part = active.closest<HTMLElement>(".k2-row-l1, .k2-row-l2, .k2-event-end, .k2-event-detail");
  const name = nameOf(active);
  const href = active.getAttribute("href");
  const match = () => {
    if (!name || !part || !row.contains(part)) return;
    const candidates = controlsOf(part).filter(
      (each) => each.closest(".k2-event") === row && each.getAttribute("href") === href && takes(each),
    );
    return uniqueName(candidates, name);
  };
  // An ambiguous action is still ambiguous if only one of its namesakes survived.
  const known = match() === active;
  queueMicrotask(() => {
    if (!row.isConnected || active.isConnected || (page.activeElement && page.activeElement !== page.body)) return;
    const target = (known ? match() : undefined) ?? row.querySelector<HTMLElement>(":scope > .k2-row > .k2-event-toggle") ?? rowItself(row);
    target?.focus({ preventScroll: true });
  });
}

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
 * the change. When none of those is left but rows are (the list drew its rows again as new objects), it goes to the
 * row at the same place, and nothing is said. Else it goes to the list itself, which then says that no entry is left. The same control is the one in
 * the same slot (see `slotOf`), whatever its words say now; for a control the app drew, the one control of the same
 * element, role and accessible name (see `nameOf`), when the neighbour has exactly one. Else the focus goes to the row
 * itself: the row where it takes the focus, else the link or button that opens it, else the row, which takes the
 * focus for as long as it holds it. Nothing happens when the focus was elsewhere, or when it has moved on by the end of
 * the task that took the row (the app or an overlay put it somewhere, also in the app's own update after the change). The focus moves without scrolling: the neighbour stands where the row stood, and a list that holds or
 * brings back its place keeps it; a windowed list mounts the neighbour of its data first.
 *
 * `scope` is an element that outlives the rows (and, for a table that turns into its empty state, the table). Returns
 * the function that stops watching.
 */
export const keepRowFocus = <Mark = never>(scope: HTMLElement, options: RowFocusOptions<Mark>) => {
  if (typeof MutationObserver === "undefined") return () => {};
  // the control itself: it leaves with its row and still says its slot and its last words then
  // `place`: where the row stood among the rows of its element
  type Held = { row: HTMLElement; parent: HTMLElement | null; place: number; control?: HTMLElement; order: HTMLElement[]; mark?: Mark };
  let held: Held | undefined;
  const rows = () => [...options.rows()];
  const placeOf = (row: HTMLElement, order: HTMLElement[]) => order.filter((each) => each.parentElement === row.parentElement).indexOf(row);
  const arrived = (event: FocusEvent) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const order = target ? rows() : [];
    const row = target && order.find((each) => each.contains(target));
    held =
      row && target
        ? {
            row,
            parent: row.parentElement,
            place: placeOf(row, order),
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
    const itself = () => {
      if (row.hasAttribute("tabindex")) return takes(row) ? row : undefined;
      const open = ready.find((each) => slotOf(each, row) === "open");
      if (open) return open;
      return rowItself(row);
    };
    if (!control) return itself();
    const slot = slotOf(control, was);
    if (slot) return ready.find((each) => slotOf(each, row) === slot) ?? itself();
    return (
      uniqueName(
        ready.filter((each) => !slotOf(each, row)),
        nameOf(control),
      ) ?? itself()
    );
  };
  const handOn = (was: Held) => {
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    // null: no row is left
    let row = options.data && was.mark !== undefined ? options.data.neighbour(was.mark) : undefined;
    if (row === undefined) {
      // a neighbour stands in the same element (a table's body, or its phone list beside it)
      const now = [...rows()].filter((each) => each.parentElement === was.parent);
      const at = was.order.indexOf(was.row);
      const after = was.order.slice(at + 1).find((each) => now.includes(each));
      const before = was.order
        .slice(0, Math.max(0, at))
        .reverse()
        .find((each) => now.includes(each));
      // no row of before is left, yet rows are (drawn again as new objects): the row at the same place
      row = after ?? before ?? now[Math.max(0, Math.min(was.place, now.length - 1))] ?? null;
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
  const changed = () => {
    const was = held;
    if (!was) return;
    // while the row stays, its neighbours and its place in the data are read again, so a later change finds them as
    // they stood right before it
    if (was.row.isConnected) {
      // a control drawn again inside the row (new words, another language) is the one that holds the focus now
      const active = document.activeElement;
      const control = active instanceof HTMLElement && active !== was.row && was.row.contains(active) ? active : was.control;
      const order = rows();
      held = { ...was, control, order, place: placeOf(was.row, order), mark: options.data?.mark(was.row) };
      return;
    }
    held = undefined;
    // The app may still put the focus back in its own update, as a list that draws its rows anew after a move does:
    // the focus is handed on once this task is over, and only when it still lies on the page.
    const wait = setTimeout(() => {
      waits.delete(wait);
      handOn(was);
    });
    waits.add(wait);
  };
  const waits = new Set<ReturnType<typeof setTimeout>>();
  const watch = new MutationObserver(changed);
  watch.observe(scope, { childList: true, subtree: true });
  scope.addEventListener("focusin", arrived);
  scope.addEventListener("focusout", departed);
  return () => {
    for (const wait of waits) clearTimeout(wait);
    waits.clear();
    watch.disconnect();
    scope.removeEventListener("focusin", arrived);
    scope.removeEventListener("focusout", departed);
    held = undefined;
  };
};
