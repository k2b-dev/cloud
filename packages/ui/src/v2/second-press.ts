import { createSignal, onCleanup } from "solid-js";
import { afterPress } from "./press-end";

/**
 * How long a press in the place of the row just taken still means that row. A double click lasts up to 500 ms (the
 * default of Windows, the longest of the common systems), and nobody reads a row that just came and presses it sooner.
 * It counts only in that place: a press on any other row is never held back.
 */
const AGAIN_MS = 500;

const rowOf = ({ target }: Event) => (target instanceof Element && target.closest<HTMLElement>('[role="option"]')) || undefined;

/**
 * The presses on a list whose rows change while a person chooses. The list keeps its rows while the main button or a
 * finger is down on one (`held`), so the browser alone decides what a click is and whom it takes. After a choice the
 * pointer rests while other rows come: the second press of a double click, or the next Enter, would take one of them,
 * which nobody chose.
 */
export const watchPresses = () => {
  const [held, setHeld] = createSignal(false);
  let pressed: AbortController | undefined;
  /** The press comes too soon in the place of the row just taken. */
  let late = false;
  let taken: DOMRect | undefined;
  /** The place of the row that changed the list, and since when the rows of now stand there. */
  let last: { box: DOMRect; since: number } | undefined;
  /** Where the pointer rests on the list; unknown where the list opened under it. */
  let rest: { x: number; y: number } | undefined;
  let scrolled = false;
  const free = () => {
    pressed?.abort();
    setHeld(false);
  };
  onCleanup(free);
  const press = (event: PointerEvent) => {
    const { clientX: x, clientY: y } = event;
    rest = { x, y };
    const box = last && performance.now() - last.since < AGAIN_MS ? last.box : undefined;
    late = !!box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    if (event.button || !rowOf(event)) return;
    pressed?.abort();
    pressed = afterPress(event, free);
    setHeld(true);
  };
  // When the list opens or other rows come, the browser sends a move to the row that is now under the resting pointer.
  // That would mark it, and the next Enter would take it, unasked. Rows that the person scrolls there may be marked.
  const move = (event: PointerEvent) => {
    const rests = !scrolled && (!rest || (rest.x === event.clientX && rest.y === event.clientY));
    rest = { x: event.clientX, y: event.clientY };
    scrolled = false;
    if (rests) event.stopPropagation();
  };
  const wheel = () => {
    scrolled = true;
  };
  const click = (event: MouseEvent) => {
    if (late || (last && event.detail > 1)) return event.stopPropagation();
    last = undefined;
    taken = rowOf(event)?.getBoundingClientRect();
  };
  return {
    /** A press is on a row: the list keeps the rows it shows until the press is over. */
    held,
    /** Ends the press for the list, such as when it closes. */
    free,
    watch: (list: HTMLElement) => {
      rest = undefined;
      list.addEventListener("pointerdown", press, true);
      list.addEventListener("pointermove", move, true);
      list.addEventListener("wheel", wheel, { capture: true, passive: true });
      list.addEventListener("click", click, true);
    },
    /** The choice of this press changes the list. */
    changes: () => {
      last = taken && { box: taken, since: performance.now() };
      taken = undefined;
    },
    /** Other rows stand in the list now. */
    changed: () => {
      if (last) last.since = performance.now();
    },
    /** The person typed or closed the list: what comes now is new to them. */
    forget: () => {
      last = undefined;
      // else a choice with Enter would count as the press before it
      taken = undefined;
    },
  };
};
