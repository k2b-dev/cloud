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
 * The first point also holds for a button that puts something else in its own place, such as "All icons" of an icon
 * picker: it calls `replaced`.
 *
 * There is one pointer on a page, so there is one state for all lists. It outlives the list that was pressed, because a
 * choice can close it, and what lies below must not get the second press either.
 *
 * What only a list needs, the places of its rows, is in press-rows.ts: a page loads this file from the start, for the
 * crosses of chips and to hear a press before any layer does, and that one with its first list.
 */
/**
 * How long a press in the place of the row just taken still means that row. A double click lasts up to 500 ms (the
 * default of Windows, the longest of the common systems), and nobody reads a row that just came and presses it sooner.
 */
const AGAIN_MS = 500;
/** Away from the rows: how far beside its first tap the second one of a finger can land and still mean the same. */
const NEAR_PX = 24;

/** The lists that lie on the page. */
export const POPUPS = ".k2-menu, .k2-picker";
export const CONTROLS = "a[href], button, input, textarea, select";

export type Place = { row: Element; box: DOMRect; text: string | null };
export type Taken = {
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
export let taken: Taken | undefined;
/** What a list adds, from the moment the code of one is on the page (press-rows.ts). */
type Lists = {
  /** A press begins: the rows go back to where they were. */
  look: () => void;
  /** This press on no row just taken was meant for a row that stood there until now. */
  missed: (x: number, y: number, target: Element | null, row: HTMLElement | undefined) => boolean;
  /** A press begins on this row. */
  press: (row: HTMLElement, event: PointerEvent) => void;
  /** This row is taken: its list and what stands around it, or nothing for a row of no list. */
  took: (row: HTMLElement) => Pick<Taken, "list" | "rows" | "pane" | "form"> | undefined;
  follow: () => void;
  forget: () => void;
};
let lists: Lists | undefined;
/** The button whose click the page hears right now: where it stood, and where on it the press was. */
let pressed: Pick<Taken, "box" | "x" | "y"> | undefined;
/** What the key that is down did put something else under the focus. */
let turned = false;
export const listen = (heard: Lists) => {
  lists = heard;
};
/** The press that is under way means the row just taken. */
let again = false;
/** What the press under way was compared with, and whether a finger or a pen made it. */
let compared: Taken | undefined;
let finger = false;
export const closest = (target: EventTarget | null, selector: string) =>
  (target instanceof Element && target.closest<HTMLElement>(selector)) || undefined;
export const inside = (box: DOMRect, x: number, y: number) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
export const recent = (since: number, ms = AGAIN_MS) => performance.now() - since < ms;
export const placesIn = (list: Element | null | undefined, rows = '[role="option"]'): Place[] =>
  [...(list?.querySelectorAll(rows) ?? [])].map((row) => ({ row, box: row.getBoundingClientRect(), text: row.textContent }));
export const paneOf = (list: HTMLElement) => list.closest<HTMLElement>(POPUPS) ?? list;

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
  return !!lists?.missed(x, y, target, row);
};

const swallow = (event: Event) => {
  event.preventDefault();
  event.stopImmediatePropagation();
};

const forget = () => {
  taken = undefined;
  // a busy page hears the next key before the timer that ends the click
  pressed = undefined;
  lists?.forget();
};

const hear = (event: Event) => {
  if (event instanceof PointerEvent && event.type === "pointerdown") {
    if (event.button) return;
    finger = event.pointerType !== "mouse";
    lists?.look();
    again = meansTaken(event);
    compared = taken;
    if (again) return swallow(event);
    const row = closest(event.target, '[role="option"]');
    if (row) lists?.press(row, event);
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
  const button = event.detail ? closest(event.target, "button") : undefined;
  if (button) {
    pressed = { box: button.getBoundingClientRect(), x: event.clientX, y: event.clientY };
    // what an application changes later by itself is no answer to this press
    setTimeout(() => {
      pressed = undefined;
    });
  }
  const row = closest(event.target, '[role="option"]:not([aria-disabled="true"]), .k2-chip-x');
  if (!row) return;
  const chip = row.matches(".k2-chip-x");
  const around = lists?.took(row);
  if (!chip && !around) return;
  taken = {
    row,
    ...(around ?? { rows: placesIn(row.closest(".k2-chip")?.parentElement, ".k2-chip-x"), form: [] }),
    box: row.getBoundingClientRect(),
    x: event.clientX,
    y: event.clientY,
    since: performance.now(),
  };
  lists?.follow();
};
/**
 * Say so, before the click is over, when the button that a person presses puts something else in its place, goes away or
 * moves. The second press of a double click or double tap then still means that button, and Enter that is held down does
 * nothing more.
 */
export const replaced = () => {
  turned = true;
  // the row of a list or the cross of a chip knows more about its place
  if (pressed && !taken?.rows.length) taken = { ...pressed, rows: [], form: [], since: performance.now() };
};
const hold = (event: KeyboardEvent) => {
  if (!event.repeat) turned = false;
  else if (turned && event.key === "Enter") swallow(event);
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
  window.addEventListener("keydown", hold, true);
  for (const type of ["keydown", "input", "wheel", "pointercancel"])
    window.addEventListener(type, moveOn, { capture: true, passive: true });
}
