/**
 * The presses on lists whose rows change while a person chooses (`Select` with a search, `Picker`, `Lookup`,
 * `TagsInput`, `Combobox`) and on the crosses of chips. One double click or double tap has the effect of one press:
 * - After a choice other rows can come under the pointer. A press in the place of the row just taken still means that
 *   row, so it does nothing. A press on another row counts at once.
 * - While the main button or a finger is down on a row, the list keeps its rows (`held`), so the browser alone decides
 *   what a click is and whom it takes.
 * - A press just after an answer brought other rows was aimed at the row that stood there, so it takes nobody.
 * - A row stays on the screen where it was pressed when the field above the list grows by a line. Where that cannot be,
 *   a quick press takes nobody instead of the row that came there.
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
/** How far beside its first tap the second one of a finger can land and still mean the same: less than a row is high. */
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
  /** The rows of the list, where the person saw them. */
  rows: Place[];
  /** Since when what is there now stands in its place. */
  since: number;
};
let taken: Taken | undefined;
/**
 * Where a list and its rows stood until they changed: a press beside the shorter list was meant for it, and must not
 * close it. `chosen` says that a choice brought the change.
 */
let left: { pane: HTMLElement; box: DOMRect; rows: Place[]; chosen: boolean; since: number } | undefined;
/** The press that is under way means the row just taken. */
let again = false;
/** What the press under way was compared with, and whether a finger or a pen made it. */
let compared: Taken | undefined;
let finger = false;
/** The lists on the page, and what a press on one of their rows does. */
const lists = new Map<HTMLElement, (event: PointerEvent) => void>();

const closest = (target: EventTarget | null, selector: string) =>
  (target instanceof Element && target.closest<HTMLElement>(selector)) || undefined;
const inside = (box: DOMRect, x: number, y: number) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
const recent = (since: number, ms = AGAIN_MS) => performance.now() - since < ms;
const placesIn = (list: HTMLElement | undefined): Place[] =>
  [...(list?.querySelectorAll('[role="option"]') ?? [])].map((row) => ({ row, box: row.getBoundingClientRect(), text: row.textContent }));
const paneOf = (list: HTMLElement) => list.closest<HTMLElement>(POPUPS) ?? list;
const listOf = (row: HTMLElement) => [...lists.keys()].find((list) => list.contains(row));

const meansTaken = ({ clientX: x, clientY: y }: MouseEvent) => {
  // the place on the page: a list that `stay` moved back just now stands there again
  const target = document.elementFromPoint(x, y);
  if (taken && recent(taken.since)) {
    const { list, row, rows, box } = taken;
    // The same rows still stand there. Whatever moved them, a press counts only for the one that the person saw there.
    const under = closest(target, '[role="option"]');
    if (row && under && list?.contains(under)) {
      const moved = rows.find((place) => inside(place.box, x, y))?.row !== under;
      // who still presses the old places has not looked up yet
      if (moved) taken.since = performance.now();
      if (moved || under === row) return true;
    }
    const open = !list || list.isConnected;
    // A button that came to the place of a wide row is no other row: a person may press it at once.
    const control = !!list && !paneOf(list).contains(target) && !!closest(target, CONTROLS);
    if (open && !control && inside(box, x, y)) return true;
    // There, and below a list that closed, only the same spot belongs to the row: a second tap and one meant for the button
    // look the same there.
    if ((finger || !open || control) && Math.hypot(x - taken.x, y - taken.y) < NEAR_PX) return true;
  }
  if (!left || !recent(left.since) || !left.pane.isConnected || !inside(left.box, x, y)) return false;
  // Only a list that lies on the page closes with a press beside it. A control that it covered counts as soon as a person
  // can have seen it.
  if (!left.pane.contains(target)) return left.pane.matches(POPUPS) && (!closest(target, CONTROLS) || recent(left.since, SEEN_MS));
  const row = closest(target, '[role="option"]');
  const before = left.rows.find(({ box }) => inside(box, x, y));
  if (!row || !before || before.text === row.textContent || !recent(left.since, SEEN_MS)) return false;
  // After typing, a row that is gone did not fit the text, so nobody meant it, nor one that moved to the chosen ones above
  // the results. One that moved up among them, because the text left out others, may be meant. A row that moved down
  // belongs to a text that the person took back.
  if (left.chosen) return true;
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
const forget = () => {
  taken = undefined;
  left = undefined;
};

const hear = (event: Event) => {
  if (event instanceof PointerEvent && event.type === "pointerdown") {
    if (event.button) return;
    finger = event.pointerType !== "mouse";
    // also for a press beside the rows: a browser may give the tap of a finger there to the nearest row
    again = meansTaken(event);
    compared = taken;
    if (again) return swallow(event);
    const row = closest(event.target, '[role="option"]');
    const list = row && listOf(row);
    if (list) lists.get(list)?.(event);
    return;
  }
  if (!(event instanceof MouseEvent)) return;
  if (event.type !== "click") {
    if (!event.button && again) swallow(event);
    return;
  }
  // The browser counts the clicks in one place, and 0 is one without a press (a screen reader, voice control): it
  // always counts. WebKit counts each tap of a finger as the first, so there the place and the time tell.
  // Of two taps without a pause the second can begin before the `click` of the first one: then it is compared here.
  if (event.detail && (again || (taken && (event.detail > 1 || (taken !== compared && meansTaken(event)))))) return swallow(event);
  forget();
  const row = closest(event.target, '[role="option"]:not([aria-disabled="true"]), .k2-chip-x');
  const list = row && listOf(row);
  if (!row || !(list || row.matches(".k2-chip-x"))) return;
  const box = row.getBoundingClientRect();
  taken = { list, row, rows: placesIn(list), box, x: event.clientX, y: event.clientY, since: performance.now() };
};
/** The person types, goes on with the keys or scrolls: what they press next is new to them. */
const moveOn = (event: Event) => {
  if (event.isTrusted) forget();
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
      lists.set(list, (event) => {
        press?.abort();
        press = afterPress(event, free);
        setHeld(true);
        for (const part of [field, paneOf(list)])
          if (part) moves.observe(part, { subtree: true, childList: true, attributeFilter: ["style"] });
      });
      // The field gets its chip at once, and a popup outside it follows a frame later. Each is put right before anything
      // else happens on the page, so no press can begin on one row and end on another.
      const moves = new MutationObserver(() => {
        if (taken?.list === list && recent(taken.since)) stay();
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
      const since = performance.now();
      const pane = paneOf(shown);
      const chosen = taken?.list === shown;
      left = { pane, box: pane.getBoundingClientRect(), rows: placesIn(shown), chosen, since };
      if (taken && chosen) {
        taken.since = since;
        taken.row = undefined;
      }
      settle();
    },
  };
};
