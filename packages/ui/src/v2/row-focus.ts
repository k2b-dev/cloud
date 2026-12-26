import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";
import { announce } from "./announce";
import { layerOrigin } from "./behavior/layer-origin";
import { rowKeepers } from "./behavior/row-keepers";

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
const nameOf = (element: HTMLElement) => {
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
const controlsOf = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>(controls)];
const takes = (element: HTMLElement) =>
  !element.matches(":disabled, [inert], [inert] *") && element.checkVisibility({ visibilityProperty: true });

/** The outermost thing that is open inside the row (a menu, a list of options, a popover) around an element. */
const popupIn = (row: HTMLElement, element: HTMLElement) => {
  let popup: HTMLElement | undefined;
  for (let node = element.parentElement; node && node !== row && row.contains(node); node = node.parentElement)
    if (node.matches("[popover], [role='menu'], [role='listbox'], [role='dialog']")) popup = node;
  return popup;
};
/**
 * The control of `row` that an element belongs to: the element itself, or for one inside something that opened in the
 * row (a menu, its submenu, a list of options, a popover) the button it opened from, which names it.
 */
const controlIn = (row: HTMLElement, element: HTMLElement) => {
  const popup = element.matches("[popover]") ? element : popupIn(row, element);
  if (!popup) return element;
  const openers = [...row.querySelectorAll<HTMLElement>(":is([aria-haspopup], [role='combobox'])[aria-controls]")];
  const names = (each: HTMLElement) =>
    each
      .getAttribute("aria-controls")
      ?.split(/\s+/)
      .some((id) => id && popup.contains(byId(each, id)));
  return openers.find((each) => !popup.contains(each) && names(each)) ?? element;
};
/** The controls of `row` of the same kind as `control`, in their order. */
const alike = (row: HTMLElement, control: HTMLElement) =>
  controlsOf(row).filter(
    (each) => each.tagName === control.tagName && each.getAttribute("role") === control.getAttribute("role") && !popupIn(row, each),
  );
/** Where a control stands among those of its kind, for a row drawn again whose button says its new value. */
type Place = { index: number; count: number };
const placeOf = (row: HTMLElement, control: HTMLElement): Place => {
  const all = alike(row, control);
  return { index: all.indexOf(control), count: all.length };
};

const uniqueName = (candidates: HTMLElement[], name: string | undefined) => {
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
   * `again` is the row's new element when the data still holds the row and only drew it again; a list whose rows keep
   * their element has none.
   */
  data?: {
    mark: (row: HTMLElement) => Mark | undefined;
    neighbour: (mark: Mark) => HTMLElement | null | undefined;
    again?: (mark: Mark) => HTMLElement | null | undefined;
  };
};

/**
 * The focus in a row that goes away (deleted, moved to the trash, filtered out, taken by a live update) does not fall
 * to the page. It goes to the same control of the row after it, else of the row before it, both as they stood before
 * the change. A row that was only drawn again (a choice in it gave the list a new object for it, or the list drew all
 * its rows anew) is still that row: a new row stands at its place, between the same neighbours, and takes the focus,
 * also when the focus was in a menu, a list of options or a panel that opened from the row; nothing is said. When
 * no row is left, it goes to the list itself, which then says so. The same control is the one in
 * the same slot (see `slotOf`), whatever its words say now; for a control the app drew, the one control of the same
 * element, role and accessible name (see `nameOf`), when the neighbour has exactly one; in a row drawn again also the
 * one at its place (see `placeOf`), since a button may name its value. Else the focus goes to the row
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
  // `order`: the rows of its element, the row among them; `gone`: the control left the row, which stayed
  type Held = {
    row: HTMLElement;
    parent: HTMLElement | null;
    control?: HTMLElement;
    place?: Place;
    gone?: true;
    order: HTMLElement[];
    mark?: Mark;
  };
  let held: Held | undefined;
  const rows = () => [...options.rows()];
  const besides = (parent: HTMLElement | null) => rows().filter((each) => each.parentElement === parent);
  /** An element of the list, or the one in it that a menu or a panel at the end of the page (`PageLayer`) belongs to. */
  const inList = (element: Element | null) => {
    let at: Element | undefined = element ?? undefined;
    while (at && !scope.contains(at)) at = layerOrigin(at);
    return at instanceof HTMLElement ? at : undefined;
  };
  const hold = (row: HTMLElement, target: HTMLElement): Held => {
    const control = target === row ? row : controlIn(row, target);
    return {
      row,
      parent: row.parentElement,
      control: control === row ? undefined : control,
      place: control === row ? undefined : placeOf(row, control),
      order: besides(row.parentElement),
      mark: options.data?.mark(row),
    };
  };
  const arrived = (event: FocusEvent) => {
    const target = event.target instanceof Element ? inList(event.target) : undefined;
    // elsewhere on the page: `departed` lets the row go
    if (!target) return;
    const row = rows().find((each) => each.contains(target));
    held = row && hold(row, target);
  };
  // A focus that moves out of the rows (a dialog, the page) lets the row go; one that is lost with its row keeps it for
  // the change that took the row or the control (a browser may say "focusout" while it takes the row away).
  const departed = () => {
    const was = held;
    queueMicrotask(() => {
      if (!was || held?.row !== was.row || !was.row.isConnected || (was.control && !was.row.contains(was.control))) return;
      if (!was.row.contains(inList(document.activeElement) ?? null)) held = undefined;
    });
  };
  /** The control of `row` that is the one that had the focus; `again` when `row` is the same row, drawn again. */
  const counterpart = (row: HTMLElement, was: Held, again: boolean) => {
    const { control, place } = was;
    if (!control) return;
    const ready = controlsOf(row).filter(takes);
    const slot = slotOf(control, was.row);
    if (slot) return ready.find((each) => slotOf(each, row) === slot);
    const named = uniqueName(
      ready.filter((each) => !slotOf(each, row)),
      nameOf(control),
    );
    if (named || !again || !place) return named;
    const now = alike(row, control);
    const there = now.length === place.count ? now[place.index] : undefined;
    return there && ready.includes(there) ? there : undefined;
  };
  /** What takes the focus in `row`: the same control, else the row itself. */
  const same = (row: HTMLElement, was: Held, again: boolean) => {
    const found = counterpart(row, was, again);
    if (found) return found;
    if (row.hasAttribute("tabindex")) return takes(row) ? row : undefined;
    return controlsOf(row).find((each) => takes(each) && slotOf(each, row) === "open") ?? rowItself(row);
  };
  /**
   * The new row that says what the old one said, wherever a new order put it. For a row that says something new, the one
   * left when the other rows that went have found theirs; for a row that moved with others, that is not at its place.
   */
  const sameRow = (was: Held, now: HTMLElement[], between: HTMLElement[]) => {
    const said = (row: HTMLElement) => row.textContent;
    const same = now.filter((each) => !was.order.includes(each) && said(each) === said(was.row));
    if (same.length === 1) return same[0];
    const others = new Set(was.order.filter((each) => each !== was.row && !now.includes(each)).map(said));
    const left = between.filter((each) => !others.has(said(each)));
    return left.length === 1 ? left[0] : undefined;
  };
  /** The rows around the place where the row stood, and the row that stands for it now, if that is a new one. */
  const around = (was: Held) => {
    // a neighbour stands in the same element (a table's body, or its phone list beside it)
    const now = besides(was.parent);
    const at = was.order.indexOf(was.row);
    const after = was.order.slice(at + 1).find((each) => now.includes(each));
    const before = was.order
      .slice(0, at)
      .reverse()
      .find((each) => now.includes(each));
    const fresh = now.slice(before ? now.indexOf(before) + 1 : 0, after && now.indexOf(after)).filter((each) => !was.order.includes(each));
    const place = at - (before ? was.order.indexOf(before) + 1 : 0);
    return { after, before, again: sameRow(was, now, fresh) ?? fresh[Math.min(place, fresh.length - 1)] };
  };
  const drawnAgain = (was: Held) => (was.mark === undefined ? around(was).again : (options.data?.again?.(was.mark) ?? undefined));
  const lost = () => {
    const active = document.activeElement;
    return !active || active === document.body || !active.isConnected;
  };
  const handOn = (was: Held) => {
    if (!lost()) return;
    const again = drawnAgain(was);
    // null: no row is left
    let row = again ?? (options.data && was.mark !== undefined ? options.data.neighbour(was.mark) : undefined);
    if (row === undefined) {
      const { after, before } = around(was);
      row = after ?? before ?? null;
    }
    const target = row && same(row, was, again !== undefined);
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
  /**
   * The control that had the focus in a row that was drawn again, wholly or only around the control (a button that names
   * its value). It gives nothing while the row and its control stand as they were, for a row that went, and when the new
   * row has no such control, or a disabled one: the app may know a better one, and `handOn` comes after it.
   */
  const drawnAnew = (was: Held) => {
    if (was.row.isConnected) return was.control && !was.row.contains(was.control) ? counterpart(was.row, was, true) : undefined;
    const again = drawnAgain(was);
    return again && (was.control ? counterpart(again, was, true) : same(again, was, true));
  };
  /**
   * Right after the app's own update, which may put the focus back itself, and before the menu that closed with the row
   * looks for a place for it: it would take the next control of the page, in another row.
   */
  const focusAgain = (was: Held) =>
    queueMicrotask(() => {
      if (lost()) drawnAnew(was)?.focus({ preventScroll: true });
    });
  // A menu that is still open as its row goes asks here at once, before or after `changed` has seen the row go: `leaving`
  // is the row that went in this task.
  let leaving: Held | undefined;
  const keeper = () => {
    const was = leaving ?? held;
    return was && drawnAnew(was);
  };
  rowKeepers.add(keeper);
  const changed = () => {
    const was = held;
    if (!was) return;
    // while the row stays, its neighbours and its place in the data are read again, so a later change finds them as
    // they stood right before it
    if (was.row.isConnected) {
      // a control drawn again inside the row (new words, another language) is the one that holds the focus now
      const active = document.activeElement;
      const inside = active instanceof HTMLElement && active !== was.row && was.row.contains(active);
      const control = inside ? active : (was.control ?? was.row);
      if (was.row.contains(control)) {
        held = hold(was.row, control);
        return;
      }
      held = { ...was, gone: true, order: besides(was.parent), mark: options.data?.mark(was.row) };
      if (!was.gone) focusAgain(was);
      return;
    }
    held = undefined;
    leaving = was;
    focusAgain(was);
    // The app may still put the focus back in its own update, as a list that draws its rows anew after a move does:
    // the focus is handed on once this task is over, and only when it still lies on the page.
    const wait = setTimeout(() => {
      waits.delete(wait);
      if (leaving === was) leaving = undefined;
      handOn(was);
    });
    waits.add(wait);
  };
  const waits = new Set<ReturnType<typeof setTimeout>>();
  const watch = new MutationObserver(changed);
  watch.observe(scope, { childList: true, subtree: true });
  // on the page: a row's context menu and a menu's panel stand outside the list
  document.addEventListener("focusin", arrived);
  scope.addEventListener("focusout", departed);
  return () => {
    for (const wait of waits) clearTimeout(wait);
    waits.clear();
    watch.disconnect();
    rowKeepers.delete(keeper);
    document.removeEventListener("focusin", arrived);
    scope.removeEventListener("focusout", departed);
    held = undefined;
    leaving = undefined;
  };
};
