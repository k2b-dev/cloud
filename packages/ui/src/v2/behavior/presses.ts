/**
 * The presses on lists whose rows change while a person chooses (`Select` with a search, `Picker`, `Lookup`,
 * `TagsInput`, `Combobox`) and on the crosses of chips. A press means the row that the person sees under it:
 * - One double click or double tap has the effect of one press. So for a moment a press in the place of the row just
 *   taken still means that row, whatever stands there by then, and does nothing.
 * - A press on any other row counts at once, unless that row came there so short a time ago that nobody can have seen it.
 *   Then it was aimed at the row before, and takes nobody.
 * - While the main button or a finger is down on a row, the list keeps its rows (`held`), so the browser alone decides
 *   what a click is and whom it takes.
 * - The rows stay on the screen where they were when a choice makes the field higher, so the next press can follow at once.
 *
 * There is one pointer on a page, so there is one state for all lists. It outlives the list that was pressed, because a
 * choice can close it, and what lies below must not get the second press either.
 */
import { type Accessor, createSignal, onCleanup } from "solid-js";

/**
 * How long a press in the place of the row just taken still means that row. A double click lasts up to 500 ms (the
 * default of Windows, the longest of the common systems), and nobody reads a row that just came and presses it sooner.
 */
const AGAIN_MS = 500;
/** Nobody sees a row that just came and presses it sooner than this, so such a press was meant for the one before. */
const SEEN_MS = 200;
/** Away from the rows: how far beside its first tap the second one of a finger can land and still mean the same. */
const NEAR_PX = 24;

/** The lists that lie on the page. */
const POPUPS = ".k2-menu, .k2-picker";
const CONTROLS = "a[href], button, input, textarea, select";

type Place = { row: Element; box: DOMRect; text: string | null };
type Taken = {
  /** The list of the row; a chip has none. */
  list?: HTMLElement;
  /** The row or the cross, until other rows stand in the list. */
  row?: HTMLElement;
  /** Where the row stood when it was pressed, and where on it the press was. */
  box: DOMRect;
  x: number;
  y: number;
  /** The rows of the list, or the crosses of the chips beside this one, and where they stand. */
  rows: Place[];
  /** The part of the page that the list covers. */
  pane?: DOMRect;
  /**
   * What a list above its field moves with, and how far each was scrolled. WebKit scrolls a form by itself to a field that
   * became higher, between two frames. Nobody scrolled, so the form goes back.
   */
  form: [Element, number][];
  since: number;
};
let taken: Taken | undefined;
/**
 * Where a list and its rows stood until they changed or moved: a press beside the shorter list was meant for it, and must not
 * close it. `chosen` says that it came with a choice.
 */
let left: { pane: HTMLElement; box: DOMRect; rows: Place[]; chosen: boolean; since: number } | undefined;
/** The press that is under way means the row just taken. */
let again = false;
/** What the press under way was compared with, and whether a finger or a pen made it. */
let compared: Taken | undefined;
let finger = false;
/** The lists on the page, the field of each, and what a press on one of their rows does. */
const lists = new Map<HTMLElement, { field?: Element; press: (event: PointerEvent) => void }>();

const closest = (target: EventTarget | null, selector: string) =>
  (target instanceof Element && target.closest<HTMLElement>(selector)) || undefined;
const inside = (box: DOMRect, x: number, y: number) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
const recent = (since: number, ms = AGAIN_MS) => performance.now() - since < ms;
const placesIn = (list: Element | null | undefined, rows = '[role="option"]'): Place[] =>
  [...(list?.querySelectorAll(rows) ?? [])].map((row) => ({ row, box: row.getBoundingClientRect(), text: row.textContent }));
const paneOf = (list: HTMLElement) => list.closest<HTMLElement>(POPUPS) ?? list;
const listOf = (row: HTMLElement) => [...lists.keys()].find((list) => list.contains(row));

const meansTaken = ({ clientX: x, clientY: y, target: pressed }: MouseEvent) => {
  // the place on the page: a list that `stay` moved back just now stands there again
  const target = document.elementFromPoint(x, y);
  const row = closest(target, '[role="option"]');
  if (taken && recent(taken.since)) {
    const { list, rows, pane, box } = taken;
    // A browser may give the tap of a finger beside the rows to the nearest one. And the list can go back to its place
    // under this press: then the browser would take a row that nobody saw there.
    const given = closest(pressed, '[role="option"], .k2-chip-x');
    if (given && (given === taken.row || (row && row !== given))) return true;
    const open = !list || list.isConnected;
    // A button that came to the place of a wide row is no other row: a person may press it at once.
    const control = !!list && !paneOf(list).contains(target) && !!closest(target, CONTROLS);
    if (open && !control && inside(box, x, y)) return true;
    // Away from the rows only the same spot belongs to the row: there a second tap and one meant for a button that just
    // came look the same. What the list did not cover, and the cross of another chip, stood there before.
    const stood = pane ? !inside(pane, x, y) : rows.some((place) => place.row.contains(target) && inside(place.box, x, y));
    const beside = !(row && list?.contains(row)) && !stood && (finger || !open || control);
    if (beside && Math.hypot(x - taken.x, y - taken.y) < NEAR_PX) return true;
  }
  if (!left || !recent(left.since) || !left.pane.isConnected || !inside(left.box, x, y)) return false;
  // Only a list that lies on the page closes with a press beside it. A control that it covered counts as soon as a person
  // can have seen it.
  if (!left.pane.contains(target)) return left.pane.matches(POPUPS) && (!closest(target, CONTROLS) || recent(left.since, SEEN_MS));
  const before = left.rows.find(({ box }) => inside(box, x, y));
  if (!row || before?.text === row.textContent || !recent(left.since, SEEN_MS)) return false;
  if (left.chosen) return true;
  if (!before) return false;
  // After typing, a row that is gone did not fit the text, so nobody meant it, nor one that moved to the chosen ones above
  // the results. One that moved up among them, because the text left out others, may be meant. A row that moved down
  // belongs to a text that the person took back.
  let above = row.previousElementSibling;
  while (above && above.textContent !== before.text) above = above.previousElementSibling;
  return !!above;
};

const swallow = (event: Event) => {
  event.preventDefault();
  event.stopImmediatePropagation();
};

/** The list scrolls by as much as it moved, so its rows stay where the person saw them. */
const stay = () => {
  if (!taken?.list || !taken.row?.isConnected) return;
  const { list, row, box } = taken;
  const moved = row.getBoundingClientRect().top - box.top;
  if (Math.abs(moved) < 1) return;
  let pane: HTMLElement | null = row.parentElement;
  while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
  // the list scrolls itself, or the popup around it does: never the page or a dialog
  if (!pane || !(list.contains(pane) || pane.contains(list)) || !pane.closest(POPUPS)) return;
  const to = pane.scrollTop + moved;
  const missing = to + pane.clientHeight - pane.scrollHeight;
  if (missing > 0) {
    // too short to scroll that far: room below its last row, within the height it has
    pane.style.maxHeight = `${pane.offsetHeight}px`;
    const last = list.lastElementChild ?? row;
    const rows = last.getBoundingClientRect().bottom - pane.getBoundingClientRect().top - pane.clientTop + pane.scrollTop;
    pane.style.paddingBottom = `${Math.max(0, Math.ceil(to + pane.clientHeight - rows))}px`;
  }
  pane.scrollTop = to;
  stayed = pane;
};
/** The pane that `stay` scrolled, until its rows change. */
let stayed: HTMLElement | undefined;
const settle = () => {
  if (!stayed) return;
  stayed.style.maxHeight = "";
  stayed.style.paddingBottom = "";
  stayed.scrollTop = 0;
  stayed = undefined;
};
/** Puts the rows back where they were. Where that cannot be, others stand in their places from now on. */
const look = () => {
  if (!taken?.list?.isConnected || !recent(taken.since)) return;
  for (const [pane, top] of taken.form) if (pane.scrollTop !== top) pane.scrollTop = top;
  if (!taken.row?.isConnected) return;
  stay();
  const { list, row, rows, pane } = taken;
  const before = rows.find((place) => place.row === row);
  if (!pane || !before || Math.abs(row.getBoundingClientRect().top - before.box.top) < 1) return;
  const since = performance.now();
  // nobody saw rows that stood for a moment only: the person still knows the places before those
  if (left?.chosen && recent(left.since, SEEN_MS)) left.since = since;
  else left = { pane: paneOf(list), box: pane, rows, chosen: true, since };
  taken.rows = placesIn(list);
  taken.pane = paneOf(list).getBoundingClientRect();
};
let next: ReturnType<typeof setTimeout> | undefined;
/** Looks again and again as long as a press can belong to the choice, so whatever moves the list, the time it did counts. */
const follow = () => {
  clearTimeout(next);
  look();
  if (taken?.list && recent(taken.since)) next = setTimeout(follow);
};
const forget = () => {
  taken = undefined;
  left = undefined;
};

const hear = (event: Event) => {
  if (event instanceof PointerEvent && event.type === "pointerdown") {
    if (event.button) return;
    finger = event.pointerType !== "mouse";
    look();
    again = meansTaken(event);
    compared = taken;
    if (again) return swallow(event);
    const row = closest(event.target, '[role="option"]');
    const list = row && listOf(row);
    if (list) lists.get(list)?.press(event);
    return;
  }
  if (!(event instanceof MouseEvent)) return;
  if (event.type !== "click") {
    if (!event.button && again) swallow(event);
    return;
  }
  // The browser counts the clicks in one place, and 0 is one without a press (a screen reader, voice control): it
  // always counts. Two taps of a finger can be two rows for a person where the browser counts one double tap, and WebKit
  // counts each tap as the first, so there the place and the time tell.
  // Of two taps without a pause the second can begin before the `click` of the first one: then it is compared here.
  if (event.detail && (again || (taken && ((event.detail > 1 && !finger) || (taken !== compared && meansTaken(event))))))
    return swallow(event);
  forget();
  const row = closest(event.target, '[role="option"]:not([aria-disabled="true"]), .k2-chip-x');
  const list = row && listOf(row);
  if (!row || !(list || row.matches(".k2-chip-x"))) return;
  const pane = list && paneOf(list);
  const covers = pane?.getBoundingClientRect();
  const field = list && lists.get(list)?.field;
  const form: Taken["form"] = [];
  if (field && covers && covers.top < field.getBoundingClientRect().top && !pane?.contains(field))
    for (let around = field.parentElement; around; around = around.parentElement) form.push([around, around.scrollTop]);
  taken = {
    list,
    row,
    rows: list ? placesIn(list) : placesIn(row.closest(".k2-chip")?.parentElement, ".k2-chip-x"),
    pane: covers,
    form,
    box: row.getBoundingClientRect(),
    x: event.clientX,
    y: event.clientY,
    since: performance.now(),
  };
  follow();
};
/** Shift, Ctrl, Alt or Cmd by itself. It repeats while a person holds it during their presses, and does nothing yet. */
export const isModifier = (event: KeyboardEvent): boolean => ["Shift", "Control", "Alt", "Meta"].includes(event.key);
/** The person types, goes on with the keys or scrolls: what they press next is new to them. */
const moveOn = (event: Event) => {
  if (event.isTrusted && !(event instanceof KeyboardEvent && isModifier(event))) forget();
};

// Heard from the moment this module loads, so before any layer that opens later: a layer listens on the window as well,
// and would take a second press beside it as the wish to close.
if (typeof window !== "undefined") {
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) window.addEventListener(type, hear, true);
  for (const type of ["keydown", "input", "wheel", "pointercancel"])
    window.addEventListener(type, moveOn, { capture: true, passive: true });
}

/**
 * Runs `end` once the press of this `pointerdown` is over, wherever it ends. A mouse's `click` comes with `pointerup`, a
 * finger's later, so the timer after it outlasts both. A press that sends none ends with that timer (a finger that rested
 * or moved a little), or at once with `pointercancel` (a scroll, a drag), a menu or another window. A mouse that moves
 * with no button down was let go where the page did not hear of it. Aborting the result stops waiting.
 */
export const afterPress = (event: PointerEvent, end: () => void): AbortController => {
  const press = new AbortController();
  const over = () => {
    if (press.signal.aborted) return;
    press.abort();
    end();
  };
  const lifted = (last: Event) => {
    if (last instanceof PointerEvent && last.type === "pointermove" && last.buttons) return;
    setTimeout(over, last.type === "pointerup" && event.pointerType !== "mouse" ? 500 : 0);
    // typing can come before the timer, and it asks for other rows
    window.addEventListener("input", over, { capture: true, signal: press.signal });
  };
  // the window's own `blur` alone: not captured
  for (const type of ["pointerup", "click", "pointercancel", "contextmenu", "pointermove", "blur"])
    window.addEventListener(type, lifted, { capture: type !== "blur", signal: press.signal });
  return press;
};

export type Rows = {
  /** A press is on a row: the list keeps the rows it shows until the press is over. */
  held: Accessor<boolean>;
  /** The element with the rows, while it is on the page, and the field that a choice can make higher. */
  watch: (list: HTMLElement, field?: Element) => void;
  /** Other rows are about to stand in the list. */
  changing: () => void;
  /** A press on a row was the last thing the person did. */
  pressing: () => boolean;
};

/** The rows of one list. Call it in the component of the list, and `watch` in the `ref` of its element. */
export const watchRows = (): Rows => {
  const [held, setHeld] = createSignal(false);
  let shown: HTMLElement | undefined;
  let press: AbortController | undefined;
  const free = () => {
    press?.abort();
    setHeld(false);
  };
  onCleanup(free);
  return {
    held,
    watch: (list, field) => {
      shown = list;
      lists.set(list, {
        field,
        press: (event) => {
          press?.abort();
          press = afterPress(event, free);
          setHeld(true);
          for (const part of [field, paneOf(list)])
            if (part) moves.observe(part, { subtree: true, childList: true, attributeFilter: ["style"] });
        },
      });
      // The field gets its chip at once, and a popup outside it follows a frame later. Each is put right before anything
      // else happens on the page, so no press can begin on one row and end on another.
      const moves = new MutationObserver(() => {
        if (taken?.list === list) look();
      });
      onCleanup(() => {
        moves.disconnect();
        lists.delete(list);
        if (stayed && !stayed.isConnected) stayed = undefined;
        if (shown === list) free();
      });
    },
    pressing: () => !!shown && taken?.list === shown,
    changing: () => {
      if (!shown?.isConnected) return;
      const pane = paneOf(shown);
      const chosen = taken?.list === shown;
      left = { pane, box: pane.getBoundingClientRect(), rows: placesIn(shown), chosen, since: performance.now() };
      if (taken && chosen) taken.row = undefined;
      settle();
    },
  };
};
