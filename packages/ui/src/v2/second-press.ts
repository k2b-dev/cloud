import { createSignal, onCleanup } from "solid-js";
import { afterPress } from "./press-end";

/**
 * How long a press in the place of the row just taken still means that row. A double click lasts up to 500 ms (the
 * default of Windows, the longest of the common systems), and nobody reads a row that just came and presses it sooner.
 * It counts only in that place, or right beside it for a finger (`NEAR_PX`): any other press is never held back.
 */
const AGAIN_MS = 500;
/** How far beside its first tap the second one of a finger can land and still mean the same: less than a row is high. */
const NEAR_PX = 24;

const rowOf = ({ target }: Event) => (target instanceof Element && target.closest<HTMLElement>('[role="option"]')) || undefined;

/**
 * The presses on a list whose rows change while a person chooses. The list keeps its rows while the main button or a
 * finger is down on one (`held`), so the browser alone decides what a click is and whom it takes. After a choice other
 * rows come under the pointer, and the second press of a double click would take one of them, which nobody chose.
 */
export const watchPresses = () => {
  const [held, setHeld] = createSignal(false);
  let pressed: AbortController | undefined;
  /** The press that is under way comes too soon in the place of the row just taken. */
  let again = false;
  /** The row just taken, and where it was pressed. */
  let taken: { box: DOMRect; at: MouseEvent } | undefined;
  /** The one that changed the list, and since when the rows of now stand there. */
  let last: (NonNullable<typeof taken> & { since: number }) | undefined;
  const free = () => {
    pressed?.abort();
    again = false;
    setHeld(false);
  };
  onCleanup(free);
  const press = (event: PointerEvent) => {
    if (event.button) return;
    pressed?.abort();
    // Also for a press beside the rows: a browser may give the tap of a finger there to the nearest row.
    const { clientX: x, clientY: y } = event;
    again = false;
    if (last && performance.now() - last.since < AGAIN_MS) {
      const { box, at } = last;
      const near = event.pointerType !== "mouse" && Math.hypot(x - at.clientX, y - at.clientY) < NEAR_PX;
      again = near || (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom);
    }
    pressed = afterPress(event, free);
    setHeld(!!rowOf(event));
  };
  const click = (event: MouseEvent) => {
    // The browser counts the clicks in one place, and 0 is one without a press (a screen reader, voice control): it
    // always counts. WebKit counts each tap of a finger as the first, so there the place and the time tell.
    if (event.detail && (again || (last && event.detail > 1))) return event.stopPropagation();
    last = undefined;
    const box = rowOf(event)?.getBoundingClientRect();
    taken = box && { box, at: event };
  };
  return {
    /** A press is on a row: the list keeps the rows it shows until the press is over. */
    held,
    /** Ends the press for the list, such as when it closes. */
    free,
    watch: (list: HTMLElement) => {
      list.addEventListener("pointerdown", press, true);
      list.addEventListener("click", click, true);
    },
    /** The choice of this press changes the list. */
    changes: () => {
      last = taken && { ...taken, since: performance.now() };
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
