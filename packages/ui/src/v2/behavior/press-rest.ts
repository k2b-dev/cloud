/**
 * Keeps a press from doing what nobody meant (internal). The cells of an actions column change under a pointer that
 * stands still: a click approves a row and the answer turns the same place into "Undo", the row leaves and the next one
 * moves up, or a scroll brings another row. One rule covers all of it, whoever caused the change:
 *
 * An action takes a click at once where the pointer moved onto it. After a click its place rests until the pointer leaves
 * it or 0.8 s pass without one, and any other action that comes under a still pointer takes a click after 0.3 s.
 *
 * A click in that time does nothing and begins it anew. The keyboard rests after a press in the same way, at the focus. A
 * switch, which stays the same thing after a press, never rests.
 *
 * One set of listeners serves the whole table and reads the page itself, so a cell costs nothing for it and a row that
 * is drawn again, moves or goes needs no word to anybody.
 */
export const REST_MS = 800;
/**
 * What comes under a still pointer by itself. Somebody who has begun to click cannot stop within the quarter of a second
 * it takes to see a change; whoever clicks later has seen what stands there now.
 */
export const ARRIVED_MS = 300;

/** One action of a cell, and the cell. The styles and the tests know them by the same names. */
const PART = ".k2-act";
const CELL = "td[data-actions]";

/** What the table knows of its rows: the one an element stands in, and whether a row is still in the list. */
export type RowsOf = { of: (element: Element) => string | undefined; has: (row: string) => boolean };
type Seen = { part: Element | null; row: string | undefined; sign: string };
/** What the pointer stands on, the room around it, and where the table stood then. */
type Place = Seen & {
  box: DOMRect;
  table: DOMRect;
  /** The place before this one, while the pointer stands on no action, such as on the line between two rows. */
  before?: Place;
};
type Held = Seen & { cell: Element | null };

/** What a part offers now. Its name holds the action, its state and the row; a switch is one thing in both positions. */
const signOf = (part: Element | null) => (part?.hasAttribute("aria-pressed") ? "switch" : (part?.getAttribute("aria-label") ?? ""));
const isSwitch = (part: Element) => part.hasAttribute("aria-pressed");
/** The room that rests with a part: words share their cell one after the other, a symbol keeps its own place. */
const roomOf = (part: Element) => (part.closest("td[data-actions=words]") ? (part.closest(CELL) ?? part) : part).getBoundingClientRect();

const partOf = (target: EventTarget | null) => (target instanceof Element ? target.closest(PART) : null);
const within = ({ left, right, top, bottom }: DOMRect, x: number, y: number) => x >= left && x < right && y >= top && y < bottom;
const isPress = (key: string) => key === "Enter" || key === " ";

export function restPresses(table: HTMLElement, rows: RowsOf): () => void {
  // where the pointer stands and on what, and what the last press of a key or the focus stands on
  let at: { x: number; y: number } | undefined;
  let place: Place | undefined;
  let held: Held | undefined;
  let resting: { ms: number; timer: ReturnType<typeof setTimeout> } | undefined;
  let keyRest: ReturnType<typeof setTimeout> | undefined;
  let marked: Element | undefined;

  const seen = (part: Element | null): Seen => ({ part, row: part ? rows.of(part) : undefined, sign: signOf(part) });
  const mine = (target: EventTarget | null) => {
    const part = partOf(target);
    return part && table.contains(part) ? part : null;
  };

  const wake = () => {
    clearTimeout(resting?.timer);
    resting = undefined;
    marked?.removeAttribute("data-resting");
    marked = undefined;
    if (place?.part?.isConnected) place.box = place.part.getBoundingClientRect();
  };
  const rest = (ms: number) => {
    clearTimeout(resting?.timer);
    resting = { ms, timer: setTimeout(wake, ms) };
    const cell = place?.part?.closest(CELL) ?? undefined;
    if (cell === marked) return;
    marked?.removeAttribute("data-resting");
    // the place answers the pointer with no colour while it takes no press
    cell?.setAttribute("data-resting", "");
    marked = cell;
  };
  const endKeys = () => {
    clearTimeout(keyRest);
    keyRest = undefined;
  };
  const restKeys = () => {
    endKeys();
    keyRest = setTimeout(endKeys, REST_MS);
  };

  /** The pointer moved onto a part, or off all of them. */
  const enter = (part: Element | null) => {
    if (!part && !place) return;
    place = undefined;
    wake();
    if (!part) return;
    place = { ...seen(part), box: part.getBoundingClientRect(), table: table.getBoundingClientRect() };
    watch();
  };
  /** Looks whether something else stands where the pointer or the focus was left. */
  const look = () => {
    changes.takeRecords();
    if (place && at) {
      const now = seen(mine(document.elementFromPoint(at.x, at.y)));
      const stood = table.getBoundingClientRect();
      if (now.sign !== place.sign || now.row !== place.row) {
        // Where a scroll stops between two rows on its way, the row from before the stop is still the one to ask about.
        const before = (!place.part && place.before) || place;
        // The answer to a click changes the row itself, or takes it out of the list. Where a scroll carried the row away
        // from the pointer, the one that came has nothing to do with the click.
        const [dx, dy] = [stood.left - before.table.left, stood.top - before.table.top];
        const scrolled = before.row !== undefined && rows.has(before.row) && !within(before.box, at.x - dx, at.y - dy);
        const own = now.row === place.row || (resting?.ms === REST_MS && !scrolled);
        place = { ...now, box: now.part ? roomOf(now.part) : before.box, table: stood, before: now.part ? undefined : before };
        rest(own ? REST_MS : ARRIVED_MS);
      } else if (now.part && (now.part !== place.part || stood.top !== place.table.top || stood.left !== place.table.left)) {
        place = { ...now, box: resting ? roomOf(now.part) : now.part.getBoundingClientRect(), table: stood };
        if (resting) rest(resting.ms);
      }
    }
    if (held) {
      const { cell } = held;
      // the part itself; where it made way for a result, what took its place in the cell
      const part = held.part?.isConnected ? held.part : cell?.isConnected ? cell.querySelector(PART) : null;
      const now = seen(part);
      if (now.sign !== held.sign) {
        held = { ...now, cell };
        restKeys();
      }
    }
    if (!place && !held) changes.disconnect();
  };
  const changes = new MutationObserver(look);
  const watch = () =>
    changes.observe(table, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-label", "aria-pressed"] });

  /** The pointer is at a point, by its own move or press, or because the browser says again what came under it. */
  const point = (event: PointerEvent) => {
    const { clientX: x, clientY: y } = event;
    const part = mine(event.target);
    const touch = event.pointerType === "touch";
    if (!touch && at && Math.abs(x - at.x) < 1 && Math.abs(y - at.y) < 1) {
      if (place) return look();
      if (!part) return;
      // an action came where none stood
      enter(part);
      if (place) rest(ARRIVED_MS);
      return;
    }
    // what changed before the pointer moved on is a change under a still pointer
    if (!touch && place && part !== place.part) look();
    at = { x, y };
    if (place && resting && within(place.box, x, y)) {
      // moving inside the place that rests does not end the rest
      place = { ...place, ...seen(part) };
      return;
    }
    if (place && part === place.part && !touch) return;
    enter(part);
  };
  // the pointer is gone, or the browser follows the finger from here on and scrolls with it
  const gone = () => {
    at = undefined;
    enter(null);
  };
  const out = (event: PointerEvent) => {
    // a finger leaves with every tap, and its place goes on resting
    if (event.pointerType !== "touch") gone();
  };
  const down = (event: PointerEvent) => {
    endKeys();
    held = undefined;
    point(event);
  };
  const scroll = () => {
    if (place) look();
  };

  const hold = (part: Element | null) => {
    held = part ? { ...seen(part), cell: part.closest(CELL) } : undefined;
    if (held) watch();
  };
  const focus = (event: FocusEvent) => {
    // a row that went hands its focus to the next one: the rest it began stays
    look();
    hold(partOf(event.target));
  };
  const keydown = (event: KeyboardEvent) => {
    if (!isPress(event.key)) {
      if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) endKeys();
      return;
    }
    // a key held down presses once
    if (event.repeat && partOf(event.target)) event.preventDefault();
  };

  const press = (event: MouseEvent) => {
    // a click without a pointer comes from a key or from assistive technology
    const keyed = event.detail === 0;
    look();
    const part = partOf(event.target);
    let refused = false;
    if (keyed) {
      refused = keyRest !== undefined && part !== null && (!held?.cell?.isConnected || held.cell.contains(part));
      if (!refused && part) hold(part);
      if (part && (refused || !isSwitch(part))) restKeys();
    } else {
      refused = resting !== undefined && place !== undefined && within(place.box, event.clientX, event.clientY);
      if (refused && resting) rest(resting.ms);
      else if (part && place?.part === part && event.type === "click" && !isSwitch(part)) {
        // the second click of a double click never counts, also where the application shows the new state only later
        place.box = roomOf(part);
        rest(REST_MS);
      }
    }
    if (!refused) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const quiet = { capture: true, passive: true };
  // the pointer is followed on the whole page: a scroll may bring the table under it from anywhere
  const page = document.documentElement;
  document.addEventListener("pointermove", point, quiet);
  document.addEventListener("pointerover", point, quiet);
  document.addEventListener("pointerdown", down, quiet);
  document.addEventListener("pointercancel", gone, quiet);
  document.addEventListener("scroll", scroll, quiet);
  page.addEventListener("pointerleave", out);
  table.addEventListener("focusin", focus);
  table.addEventListener("click", press, true);
  table.addEventListener("auxclick", press, true);
  table.addEventListener("keydown", keydown, true);
  return () => {
    gone();
    endKeys();
    changes.disconnect();
    document.removeEventListener("pointermove", point, quiet);
    document.removeEventListener("pointerover", point, quiet);
    document.removeEventListener("pointerdown", down, quiet);
    document.removeEventListener("pointercancel", gone, quiet);
    document.removeEventListener("scroll", scroll, quiet);
    page.removeEventListener("pointerleave", out);
    table.removeEventListener("focusin", focus);
    table.removeEventListener("click", press, true);
    table.removeEventListener("auxclick", press, true);
    table.removeEventListener("keydown", keydown, true);
  };
}
