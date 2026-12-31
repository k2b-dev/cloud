/**
 * Keeps a hasty press from doing what nobody meant (internal). The cells of an actions column change under the pointer:
 * a click approves a row, the answer turns the same place into "Undo", or the row leaves and the next one moves up.
 * Whatever stands at the place then takes no press until the pointer leaves it, or until 0.8 s pass without one. The
 * keyboard has the same rest at the focus. A switch, which stays the same thing after a press, never rests.
 *
 * One set of listeners serves the whole table and reads the page itself, so a cell costs nothing for it and a row that
 * is drawn again, moves or goes needs no word to anybody.
 */
export const REST_MS = 800;
/** A long list draws the rows a person scrolled to a moment after the scroll; a busy browser needs its frames for it. */
const DRAWN_MS = 200;

/** One action of a cell, and the cell. The styles and the tests know them by the same names. */
const PART = ".k2-act";
const CELL = "td[data-actions]";

type Seen = { part: Element | null; sign: string };
/** Where the pointer stands, the room around it, and where the table stood then: a scroll moves the whole table. */
type Place = Seen & { x: number; y: number; box: DOMRect; table: DOMRect };
type Held = Seen & { cell: Element | null };

/** What a part offers now. Its name holds the action, its state and the row; a switch is one thing in both positions. */
const signOf = (part: Element | null) => (part?.hasAttribute("aria-pressed") ? "switch" : (part?.getAttribute("aria-label") ?? ""));
/** The room that rests with a part: words share their cell one after the other, a symbol keeps its own place. */
const roomOf = (part: Element) => (part.closest("[data-form=words]") ? (part.closest(CELL) ?? part) : part).getBoundingClientRect();

const partOf = (target: EventTarget | null) => (target instanceof Element ? target.closest(PART) : null);
const within = ({ left, right, top, bottom }: DOMRect, x: number, y: number) => x >= left && x < right && y >= top && y < bottom;
/** What a person does to scroll: the wheel, a finger that the browser follows (it cancels the pointer), Page Down. */
const SCROLLS = ["wheel", "pointercancel", "keydown"] as const;
const isPress = (key: string) => key === "Enter" || key === " ";

export function restPresses(table: HTMLElement): () => void {
  // what the pointer stands on, and what the last press of a key or the focus stands on
  let place: Place | undefined;
  let held: Held | undefined;
  let pointerRest: ReturnType<typeof setTimeout> | undefined;
  let keyRest: ReturnType<typeof setTimeout> | undefined;
  let marked: Element | undefined;
  // the rows of a scroll are still being drawn, and the person did what scrolls since the last press
  let drawing = false;
  let scrolling = false;
  let scrolls = 0;

  const unmark = () => {
    marked?.removeAttribute("data-resting");
    marked = undefined;
  };
  const endPointer = () => {
    clearTimeout(pointerRest);
    pointerRest = undefined;
    unmark();
  };
  const wakePointer = () => {
    endPointer();
    if (place?.part?.isConnected) place.box = place.part.getBoundingClientRect();
  };
  const restPointer = () => {
    endPointer();
    const cell = place?.part?.closest(CELL);
    // the place answers the pointer with no colour while it takes no press
    if (cell) {
      cell.setAttribute("data-resting", "");
      marked = cell;
    }
    pointerRest = setTimeout(wakePointer, REST_MS);
  };
  const endKeys = () => {
    clearTimeout(keyRest);
    keyRest = undefined;
  };
  const restKeys = () => {
    endKeys();
    keyRest = setTimeout(endKeys, REST_MS);
  };
  const forget = () => {
    endPointer();
    place = undefined;
  };

  /** Goes along with a view that moved: a small way leaves the pointer on the same action, else its place is over. */
  const follow = () => {
    if (!place) return;
    const now = table.getBoundingClientRect();
    if (now.left === place.table.left && now.top === place.table.top) return;
    const part = partOf(document.elementFromPoint(place.x, place.y));
    if (part && part === place.part)
      place = { ...place, table: now, box: pointerRest === undefined ? part.getBoundingClientRect() : roomOf(part) };
    else forget();
  };
  /** Looks whether something else stands where the pointer or the focus was left. */
  const look = () => {
    changes.takeRecords();
    // the view moves before the page hears of the scroll, and the browser may name the new row or draw rows in between
    if (scrolling) follow();
    if (place) {
      const { x, y } = place;
      const part = partOf(document.elementFromPoint(x, y));
      const sign = signOf(part);
      if (sign !== place.sign || (part !== place.part && !(part && place.part && part.closest("tr") === place.part.closest("tr")))) {
        const drawn = pointerRest === undefined && drawing;
        place = { ...place, part, sign, box: part ? (drawn ? part.getBoundingClientRect() : roomOf(part)) : place.box };
        if (drawn && !part) place = undefined;
        else if (!drawn) restPointer();
      }
    }
    if (held) {
      const { cell } = held;
      // the part itself; where it made way for a result, what took its place in the cell
      const part = held.part?.isConnected ? held.part : cell?.isConnected ? cell.querySelector(PART) : null;
      const sign = signOf(part);
      if (sign !== held.sign) {
        held = { part, sign, cell };
        restKeys();
      }
    }
    if (!place && !held) changes.disconnect();
  };
  const changes = new MutationObserver(look);
  const watch = () =>
    changes.observe(table, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-label", "aria-pressed"] });

  /** The pointer is at a point, by its own move or press. */
  const point = (event: PointerEvent) => {
    const { clientX: x, clientY: y } = event;
    const part = partOf(event.target);
    if (scrolling) follow();
    if (place && within(place.box, x, y)) {
      place = { ...place, x, y, ...(pointerRest === undefined ? {} : { part, sign: signOf(part) }) };
      return;
    }
    if (place) forget();
    if (!part) return;
    place = { part, sign: signOf(part), x, y, box: part.getBoundingClientRect(), table: table.getBoundingClientRect() };
    watch();
  };
  const leave = (event: PointerEvent) => {
    // a finger leaves with every tap; and a table that got shorter leaves the pointer, which itself stayed
    if (event.pointerType !== "touch" && place && !within(place.box, event.clientX, event.clientY)) forget();
  };
  const down = (event: PointerEvent) => {
    endKeys();
    held = undefined;
    point(event);
  };
  const move = (event: Event) => {
    if (event instanceof KeyboardEvent && isPress(event.key) && partOf(event.target)) return;
    scrolling = true;
  };
  // The page moves on under a pointer that stands still: what comes there comes by the person's own doing. Any other
  // scroll during a rest is the browser's, which keeps the rows in place when one above them leaves.
  const scroll = () => {
    if (pointerRest !== undefined && !scrolling) {
      if (place) place.table = table.getBoundingClientRect();
      return;
    }
    drawing = true;
    const turn = ++scrolls;
    const drawn = () => {
      if (turn === scrolls) drawing = false;
    };
    setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(drawn)), DRAWN_MS);
    follow();
  };

  const hold = (part: Element | null) => {
    held = part ? { part, sign: signOf(part), cell: part.closest(CELL) } : undefined;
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
    let resting = false;
    if (keyed) {
      resting = keyRest !== undefined && part !== null && (!held?.cell?.isConnected || held.cell.contains(part));
      if (resting) restKeys();
      else if (part) hold(part);
    } else {
      resting = pointerRest !== undefined && place !== undefined && within(place.box, event.clientX, event.clientY);
      if (resting) restPointer();
      // from here on a change is the answer to this press
      if (part) drawing = scrolling = false;
    }
    if (!resting) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const quiet = { capture: true, passive: true };
  table.addEventListener("pointermove", point, quiet);
  table.addEventListener("pointerover", point, quiet);
  table.addEventListener("pointerdown", down, quiet);
  table.addEventListener("pointerleave", leave);
  table.addEventListener("focusin", focus);
  table.addEventListener("click", press, true);
  table.addEventListener("auxclick", press, true);
  table.addEventListener("keydown", keydown, true);
  for (const type of SCROLLS) document.addEventListener(type, move, quiet);
  document.addEventListener("scroll", scroll, quiet);
  return () => {
    forget();
    endKeys();
    changes.disconnect();
    table.removeEventListener("pointermove", point, quiet);
    table.removeEventListener("pointerover", point, quiet);
    table.removeEventListener("pointerdown", down, quiet);
    table.removeEventListener("pointerleave", leave);
    table.removeEventListener("focusin", focus);
    table.removeEventListener("click", press, true);
    table.removeEventListener("auxclick", press, true);
    table.removeEventListener("keydown", keydown, true);
    for (const type of SCROLLS) document.removeEventListener(type, move, quiet);
    document.removeEventListener("scroll", scroll, quiet);
  };
}
