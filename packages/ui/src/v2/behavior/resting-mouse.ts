/**
 * Tells a mouse that moved from one that stands still while the page moves under it. WebKit reports a resting mouse
 * again as soon as something else comes under it, with a `pointermove` like that of a hand. Core takes the first one in
 * a menu for a movement, because it knows no earlier place of the mouse, and in a list every one: the entry that slid
 * under the mouse took the choice from the arrow keys, and Enter did another deed (#7205).
 *
 * So the page listens from before anything opens. A move counts unless it is one of 0 at the last place heard of. Where
 * the page cannot know that place (the mouse was in a frame, or there before this code ran), the browser's own count of
 * the movement decides alone: it goes on in a frame and is 0 for a mouse that rests.
 *
 * A leave has no count of its own. It compares with the last place of any report, also of one that something else came
 * under the mouse, and in doubt the mouse has left: then the choice goes, and Enter does nothing.
 */

/** No place on the page: whatever is heard next differs from it, so it counts as moved. */
const nowhere = { x: Number.NaN, y: Number.NaN };
/** Where the mouse last moved to or was pressed. `undefined`: it is on the page, and nobody here heard where. */
let place: { x: number; y: number } | undefined;
/** Where the mouse was at the last report, or `nowhere` after a movement with a button down. */
let seen = nowhere;
/** The moves (and presses, which nobody asks about) of a mouse that did not move. */
const reports = new WeakSet<Event>();
let listening = false;

const isMouse = (event: Event): event is PointerEvent => "pointerType" in event && event.pointerType === "mouse";
const at = (event: PointerEvent, spot: { x: number; y: number }) => event.clientX === spot.x && event.clientY === spot.y;

/** Starts to listen, once for the page. Every behaviour calls it as it is made, so before it can open anything. */
export function followMouse(): void {
  if (listening) return;
  listening = true;
  place = nowhere;
  const hear = (event: PointerEvent) => {
    if (!isMouse(event)) return;
    const spot = { x: event.clientX, y: event.clientY };
    if (event.type === "pointerover") {
      // a frame keeps the moves in it to itself; and one that comes from something on the page was here all along
      if (event.target instanceof HTMLIFrameElement || (place === nowhere && event.relatedTarget)) place = undefined;
    } else {
      if (!event.movementX && !event.movementY && (!place || at(event, place))) reports.add(event);
      place = spot;
    }
    // a movement with a button down leaves no place to compare with: what is pulled may hold the mouse, so that it hears
    // each move and the leave comes at the end, at the place of the last one
    seen = event.type === "pointerdown" || !event.buttons || at(event, seen) ? spot : nowhere;
  };
  for (const type of ["pointermove", "pointerdown", "pointerover"] as const) window.addEventListener(type, hear, true);
  // zooming the page gives a resting mouse other coordinates
  window.addEventListener("resize", () => (place = undefined));
}

/** Whether this `pointermove` or `pointerleave` came to a mouse that stands still. */
export const mouseRests = (event: Event): boolean =>
  // the browser sends a leave before the `pointerover` and the move of the same step, so `seen` is still the place before
  event.type === "pointermove" ? reports.has(event) : isMouse(event) && at(event, seen);
