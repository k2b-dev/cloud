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
  /** The key the app gave a row; none in a list without keys, where a row drawn again is known by its place. */
  key?: (row: HTMLElement) => string | undefined;
  /** What the list says when its last row went. */
  left: () => string;
  /** What takes the focus when no row is left, given the element the row stood in; the scope by default. */
  home?: (parent: HTMLElement | null) => HTMLElement | null | undefined;
  /**
   * A list that draws only a window of its data: `mark` notes where a row stands in the data while it is there, and
   * `neighbour` mounts and returns the row of the data after it, else before it, or `null` when the data holds none.
   */
  data?: {
    mark: (row: HTMLElement) => Mark | undefined;
    neighbour: (mark: Mark) => HTMLElement | null | undefined;
  };
};

/**
 * The focus in a row that goes away (deleted, moved to the trash, filtered out, taken by a live update) does not fall
 * to the page. It goes to the same control of the row after it, else of the row before it, both as they stood before
 * the change. When none of those is left but rows are (the list drew its rows again as new objects), it goes to the
 * row at the same place, and nothing is said. Else it goes to the list itself, which then says that no entry is left.
 * The same control is the one in the same slot (see `slotOf`), whatever its words say now; for a control the app drew,
 * the one control of the same element, role and accessible name (see `nameOf`), when the neighbour has exactly one.
 * Else the focus goes to the row itself: the row where it takes the focus, else the link or button that opens it, else
 * the row, which takes the focus for as long as it holds it. Nothing happens when the focus was elsewhere, or when it
 * has moved on by the end of the task that took the row (the app or an overlay put it somewhere, also in the app's own
 * update after the change). The focus moves without scrolling: the neighbour stands where the row stood, and a list
 * that holds or brings back its place keeps it; a windowed list mounts the neighbour of its data first.
 *
 * A row that a person used a control of and that was then drawn again is still that row, and its new control takes the
 * focus. The row is known by its key, or in a list without keys by its place (`rowAgain`); there the next row has that
 * place when all rows come as new objects and the row is gone. A control counts as used after a press on a button, and
 * after a choice in what opened from a button or a field (a menu, a list of options, a calendar, a popover, a question).
 * A field a person types in is no such control: what they type on would be a wrong value that nobody notices.
 *
 * `scope` is an element that outlives the rows (and, for a table that turns into its empty state, the table). Returns
 * the function that stops watching.
 */
export const keepRowFocus = <Mark = never>(scope: HTMLElement, options: RowFocusOptions<Mark>) => {
  if (typeof MutationObserver === "undefined") return () => {};
  // the control itself: it leaves with its row and still says its slot and its last words then
  // `order`: the rows of its element
  // `seat`: where the control stands among those of its kind, for a button that says its value and says a new one now
  // `from`: the control, the row itself, or in a windowed list the row in its place's element
  // `inPopup`: the focus is in something that opened from there
  type Seat = { index: number; count: number };
  type Held = {
    row: HTMLElement;
    parent: HTMLElement | null;
    from: HTMLElement;
    control?: HTMLElement;
    seat?: Seat;
    inPopup: boolean;
    order: HTMLElement[];
    key?: string;
    mark?: Mark;
  };
  let held: Held | undefined;
  // the control the person used last, and the one that took the focus for it in a row drawn again
  let used: HTMLElement | undefined;
  // they used it in something that opened from it
  let chosen = false;
  let standIn: HTMLElement | undefined;
  let returning = false;
  const rows = () => [...options.rows()];
  // a neighbour stands in the same element (a table's body, or its phone list beside it)
  const inside = (parent: HTMLElement | null) => rows().filter((each) => each.parentElement === parent);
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
  const controlAt = (row: HTMLElement, from: HTMLElement) => (from !== row && from.matches(controls) ? from : undefined);
  const arrived = (event: FocusEvent) => {
    const target = inList(event.target);
    // elsewhere on the page: `departed` lets the row go
    if (!target) return;
    const row = rows().find((each) => each.contains(target));
    const from = row && controlOf(row, target);
    if (!row || !(from instanceof HTMLElement)) {
      held = undefined;
      return;
    }
    const inPopup = from !== target || target !== event.target;
    // the focus is in something that opened from the control, or comes back from there: to the control, or at once on to
    // the field beside it (a date)
    if (held?.row === row && held.inPopup && !inPopup) {
      returning = true;
      queueMicrotask(() => {
        returning = false;
      });
    }
    if (inPopup || returning) chosen = true;
    if (inPopup || returning || from === standIn) used = from;
    else if (from !== used) used = undefined;
    const control = controlAt(row, from);
    held = {
      row,
      parent: row.parentElement,
      from,
      control,
      seat: control && seatOf(row, control),
      inPopup,
      order: inside(row.parentElement),
      key: options.key?.(row),
      mark: options.data?.mark(row),
    };
  };
  /** A person presses a button of the row, or chooses in a list of options that leaves the focus in its field. */
  const acted = (event: Event) => {
    const target = inList(event.target);
    if (!held || !target || !held.row.contains(target)) return;
    const opener = controlOf(held.row, target);
    const { from } = held;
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
    if (!from.contains(opener)) return;
    const open = from.getAttribute("aria-expanded") === "true";
    chosen = open || opener !== target;
    // a field the person goes to, unless its list is open
    used = typesIn(from) && !chosen ? undefined : from;
  };
  // A focus that moves out of the rows (a dialog, the page) lets the row go; one that is lost with its row keeps it for
  // the change that took the row (a browser may say "focusout" while it takes the row away).
  const departed = () => {
    const was = held;
    queueMicrotask(() => {
      if (!was || held?.row !== was.row || !was.row.isConnected || !was.row.contains(was.from)) return;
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
    const own = row.hasAttribute("tabindex");
    // the place's element in a window holds the focus only when its row has nothing to open
    const open =
      own && !row.matches(".k2-virtual-item") ? undefined : controlsOf(row).find((each) => takes(each) && slotOf(each, row) === "open");
    return open ?? (own ? (takes(row) ? row : undefined) : rowItself(row));
  };
  /** The rows beside each other now, and the nearest ones before and after the row that were there already. */
  const around = (was: Held) => {
    const now = inside(was.parent);
    const at = was.order.indexOf(was.row);
    const after = was.order.slice(at + 1).find((each) => now.includes(each));
    const before = was.order
      .slice(0, Math.max(0, at))
      .reverse()
      .find((each) => now.includes(each));
    return { now, at, after, before };
  };
  /**
   * The new element of a row that was drawn again: the one with its key, or in a list that knows no keys the new row at
   * its place, between the same neighbours. What a row says never decides: another entry may say the same.
   */
  const rowAgain = (was: Held) => {
    if (was.key !== undefined) return inside(was.parent).find((each) => options.key?.(each) === was.key);
    const { now, at, after, before } = around(was);
    const place = before ? now.indexOf(before) + at - was.order.indexOf(before) : at;
    const row = now[place];
    return row && !was.order.includes(row) && (!after || place < now.indexOf(after)) ? row : undefined;
  };
  const wasUsed = (was: Held) => used === was.from;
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
    if (!wasUsed(was) || was.from.isConnected) return;
    const again = was.row.isConnected ? was.row : rowAgain(was);
    standIn = again && (was.control ? counterpart(again, was, true) : itself(again));
    return standIn;
  };
  /** At once, before what closes with the control or the row gives the focus to the next control of the page. */
  const focusAgain = (was: Held) => {
    if (lost()) controlAgain(was)?.focus({ preventScroll: true });
  };
  // A menu that is still open as its row goes looks for a place for the focus in the same task, before or after
  // `changed` has seen the row go: `leaving` is the row that went.
  let leaving: Held | undefined;
  const keeper = () => {
    const was = leaving ?? held;
    return was && controlAgain(was);
  };
  rowKeepers.add(keeper);
  const handOn = (was: Held) => {
    if (!lost()) return;
    const again = wasUsed(was) ? rowAgain(was) : undefined;
    // null: no row is left
    let row = again ?? (options.data && was.mark !== undefined ? options.data.neighbour(was.mark) : undefined);
    if (row === undefined) {
      const { now, at, after, before } = around(was);
      // no row of before is left, yet rows are (drawn again as new objects): the row at the same place
      row = after ?? before ?? now[Math.max(0, Math.min(at, now.length - 1))] ?? null;
    }
    const target = row && (counterpart(row, was, again !== undefined) ?? itself(row));
    if (target) {
      if (again) standIn = target;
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
      const from = active instanceof HTMLElement && active !== was.row && was.row.contains(active) ? controlOf(was.row, active) : was.from;
      const there = was.row.contains(from);
      const control = there ? controlAt(was.row, from) : was.control;
      held = {
        ...was,
        from,
        control,
        seat: there && control ? seatOf(was.row, control) : was.seat,
        order: inside(was.row.parentElement),
        key: options.key?.(was.row),
        mark: options.data?.mark(was.row),
      };
      if (!there) focusAgain(was);
      return;
    }
    held = undefined;
    leaving = was;
    if (chosen) focusAgain(was);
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
    leaving = undefined;
  };
};
