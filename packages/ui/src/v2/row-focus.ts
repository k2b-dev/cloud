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

/** A field a person types in: also one with a list of options, a date's text or a number. */
const typesIn = (control: HTMLElement) =>
  control.matches(
    "textarea, input:not([type='checkbox'], [type='radio'], [type='button'], [type='submit']), [contenteditable]:not([contenteditable='false'])",
  );

/** The outermost thing that is open inside the row (a menu, a list of options, a popover) around an element. */
const popupIn = (row: HTMLElement, element: Element) => {
  let popup: Element | undefined;
  for (let node: Element | null = element; node && node !== row; node = node.parentElement)
    if (node.matches("[popover], [role='menu'], [role='listbox'], [role='dialog']")) popup = node;
  return popup;
};
/** The button or field of `row` that a popup in the row opened from, which names it. */
const openerIn = (row: HTMLElement, popup: Element) =>
  [...row.querySelectorAll<HTMLElement>(":is([aria-haspopup], [role='combobox'])[aria-controls]")].find(
    (each) =>
      !popup.contains(each) &&
      each
        .getAttribute("aria-controls")
        ?.split(/\s+/)
        .some((id) => id && popup.contains(byId(each, id))),
  );
/** The controls of `row` of the same kind as `control`, in their order. */
const alike = (row: HTMLElement, control: HTMLElement) =>
  controlsOf(row).filter(
    (each) => each.tagName === control.tagName && each.getAttribute("role") === control.getAttribute("role") && !popupIn(row, each),
  );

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

const uses = ["pointerup", "click", "keydown", "beforeinput"] as const;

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
 * the change. When none of those is left but rows are (the list drew its rows again as new objects), it goes to the
 * row at the same place, and nothing is said. Else it goes to the list itself, which then says that no entry is left. The same control is the one in
 * the same slot (see `slotOf`), whatever its words say now; for a control the app drew, the one control of the same
 * element, role and accessible name (see `nameOf`), when the neighbour has exactly one. Else the focus goes to the row
 * itself: the row where it takes the focus, else the link or button that opens it, else the row, which takes the
 * focus for as long as it holds it. Nothing happens when the focus was elsewhere, or when it has moved on by the end of
 * the task that took the row (the app or an overlay put it somewhere, also in the app's own update after the change). The focus moves without scrolling: the neighbour stands where the row stood, and a list that holds or
 * brings back its place keeps it; a windowed list mounts the neighbour of its data first.
 *
 * A row that only came anew because a person used a control of it is still that row, and its new control takes the
 * focus: after a press on a button, and after a choice in what opened from a button or a field (a menu, a list of
 * options, a calendar, a popover, a question). A field a person types in is no such control: what they type on would be
 * a wrong value that nobody notices.
 *
 * `scope` is an element that outlives the rows (and, for a table that turns into its empty state, the table). Returns
 * the function that stops watching.
 */
export const keepRowFocus = <Mark = never>(scope: HTMLElement, options: RowFocusOptions<Mark>) => {
  if (typeof MutationObserver === "undefined") return () => {};
  // the control itself: it leaves with its row and still says its slot and its last words then
  // `place`: where the row stood among the rows of its element
  // `seat`: where the control stands among those of its kind, for a button that says its value and says a new one now
  // `inPopup`: the focus is in something that opened from the control
  type Seat = { index: number; count: number };
  type Held = {
    row: HTMLElement;
    parent: HTMLElement | null;
    place: number;
    control?: HTMLElement;
    seat?: Seat;
    inPopup: boolean;
    order: HTMLElement[];
    mark?: Mark;
  };
  let held: Held | undefined;
  // the control the person used last, and the one that took the focus for it in a row drawn again
  let used: HTMLElement | undefined;
  let standIn: HTMLElement | undefined;
  let returning = false;
  const rows = () => [...options.rows()];
  const placeOf = (row: HTMLElement, order: HTMLElement[]) => order.filter((each) => each.parentElement === row.parentElement).indexOf(row);
  /** An element of the list, or the one in it that a menu or a panel at the end of the page (`PageLayer`) belongs to. */
  const inList = (target: EventTarget | null) => {
    let at = target instanceof Element ? target : undefined;
    while (at && !scope.contains(at)) at = layerOrigin(at);
    return at;
  };
  /** The control an element belongs to: for one inside something that opened in the row, what it opened from. */
  const controlOf = <E extends Element>(row: HTMLElement, element: E): E | HTMLElement => {
    const popup = popupIn(row, element);
    return (popup && openerIn(row, popup)) ?? element;
  };
  const seatOf = (row: HTMLElement, control: HTMLElement): Seat => {
    const all = alike(row, control);
    return { index: all.indexOf(control), count: all.length };
  };
  const arrived = (event: FocusEvent) => {
    const target = inList(event.target);
    // elsewhere on the page: `departed` lets the row go
    if (!target) return;
    const order = rows();
    const row = order.find((each) => each.contains(target));
    const control = row && controlOf(row, target);
    if (!row || !(control instanceof HTMLElement)) {
      held = undefined;
      return;
    }
    const inPopup = control !== target || target !== event.target;
    // the focus is in something that opened from the control, or comes back from there: to the control, or at once on to
    // the field beside it (a date)
    if (held?.row === row && held.inPopup && !inPopup) {
      returning = true;
      queueMicrotask(() => {
        returning = false;
      });
    }
    if (inPopup || returning || control === standIn) used = control;
    else if (control !== used) used = undefined;
    held = {
      row,
      parent: row.parentElement,
      place: placeOf(row, order),
      control: control === row ? undefined : control,
      seat: control === row ? undefined : seatOf(row, control),
      inPopup,
      order,
      mark: options.data?.mark(row),
    };
  };
  /** A person presses a button of the row, or chooses in a list of options that leaves the focus in its field. */
  const acted = (event: Event) => {
    const target = inList(event.target);
    if (!held || !target || !held.row.contains(target)) return;
    const opener = controlOf(held.row, target);
    const control = held.control ?? held.row;
    // a person types; a script that sets a value sends "input" alone
    if (event.type === "beforeinput") {
      if (target instanceof HTMLElement && typesIn(target)) used = undefined;
      return;
    }
    if (event instanceof KeyboardEvent && event.key !== "Enter" && event.key !== " ") {
      // the person leaves the popup themselves
      if (event.key === "Tab") held.inPopup = false;
      return;
    }
    if (!control.contains(opener)) return;
    // a field the person goes to, unless its list is open
    used = typesIn(control) && opener === target && control.getAttribute("aria-expanded") !== "true" ? undefined : control;
  };
  // A focus that moves out of the rows (a dialog, the page) lets the row go; one that is lost with its row keeps it for
  // the change that took the row (a browser may say "focusout" while it takes the row away).
  const departed = () => {
    const was = held;
    queueMicrotask(() => {
      if (!was || held?.row !== was.row || !was.row.isConnected || (was.control && !was.row.contains(was.control))) return;
      if (!was.row.contains(inList(document.activeElement) ?? null)) held = undefined;
    });
  };
  /** The control of `row` that is the one that had the focus; `again` when `row` is the same row, drawn again. */
  const counterpart = (row: HTMLElement, was: Held, again: boolean) => {
    if (!was.control) return;
    const ready = controlsOf(row).filter(takes);
    const slot = slotOf(was.control, was.row);
    if (slot) return ready.find((each) => slotOf(each, row) === slot);
    const named = uniqueName(
      ready.filter((each) => !slotOf(each, row)),
      nameOf(was.control),
    );
    if (named || !again || !was.seat) return named;
    const now = alike(row, was.control);
    const there = now.length === was.seat.count ? now[was.seat.index] : undefined;
    return there && ready.includes(there) ? there : undefined;
  };
  const itself = (row: HTMLElement) => {
    if (row.hasAttribute("tabindex")) return takes(row) ? row : undefined;
    return controlsOf(row).find((each) => takes(each) && slotOf(each, row) === "open") ?? rowItself(row);
  };
  /**
   * The new element of a row that came anew. It says what the old one said, wherever a new order put it; when it says
   * something new, it is the one left once the other rows that went have found theirs.
   */
  const drawnAgain = (was: Held) => {
    if (was.mark !== undefined) return options.data?.again?.(was.mark) ?? undefined;
    const now = rows().filter((each) => each.parentElement === was.parent);
    const fresh = now.filter((each) => !was.order.includes(each));
    const same = fresh.filter((each) => each.textContent === was.row.textContent);
    if (same.length === 1) return same[0];
    const went = was.order.filter((each) => each !== was.row && each.parentElement !== was.parent).map((each) => each.textContent);
    const left = fresh.filter((each) => !went.includes(each.textContent));
    return left.length === 1 ? left[0] : undefined;
  };
  const wasUsed = (was: Held) => used !== undefined && used === (was.control ?? was.row);
  const lost = () => {
    const active = document.activeElement;
    return !active || active === document.body || !active.isConnected;
  };
  /**
   * The new control of a row drawn again, when the person used the old one. Nothing while the old one stands, and when
   * the new one cannot take the focus (a button that moves a row and is disabled at the end): the app may know a better
   * one, and `handOn` comes after it.
   */
  const controlAgain = (was: Held) => {
    const { row, control } = was;
    if (!wasUsed(was) || (row.isConnected && (!control || row.contains(control)))) return;
    const again = row.isConnected ? row : drawnAgain(was);
    standIn = again && counterpart(again, was, true);
    return standIn;
  };
  // A menu that is still open as its row goes may look for a place for the focus before `changed` has seen the row go.
  const keeper = () => held && controlAgain(held);
  rowKeepers.add(keeper);
  /** At once, before a menu that closes with the row gives the focus to the next control of the page, in another row. */
  const focusAgain = (was: Held) => {
    if (lost()) controlAgain(was)?.focus({ preventScroll: true });
  };
  const handOn = (was: Held) => {
    if (!lost()) return;
    const again = wasUsed(was) ? drawnAgain(was) : undefined;
    // null: no row is left
    let row = again ?? (options.data && was.mark !== undefined ? options.data.neighbour(was.mark) : undefined);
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
    const target = row && (counterpart(row, was, again !== undefined) ?? itself(row));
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
      const control =
        active instanceof HTMLElement && active !== was.row && was.row.contains(active) ? controlOf(was.row, active) : was.control;
      const order = rows();
      const there = control && was.row.contains(control);
      held = {
        ...was,
        control,
        seat: there ? seatOf(was.row, control) : was.seat,
        order,
        place: placeOf(was.row, order),
        mark: options.data?.mark(was.row),
      };
      if (control && !there) focusAgain(was);
      return;
    }
    held = undefined;
    focusAgain(was);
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
  // on the page: a row's context menu and a menu's panel stand outside the list
  document.addEventListener("focusin", arrived);
  // before the control hears it: its own answer may draw the row again
  for (const type of uses) scope.addEventListener(type, acted, true);
  scope.addEventListener("focusout", departed);
  return () => {
    for (const wait of waits) clearTimeout(wait);
    waits.clear();
    watch.disconnect();
    rowKeepers.delete(keeper);
    document.removeEventListener("focusin", arrived);
    for (const type of uses) scope.removeEventListener(type, acted, true);
    scope.removeEventListener("focusout", departed);
    held = undefined;
  };
};
