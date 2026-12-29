/**
 * Tells a mouse that moved from one that stands still while the page moves under it. WebKit reports a resting mouse
 * again as soon as something else comes under it, with a `pointermove` like that of a hand. Core takes the first one in
 * a menu for a movement, because it knows no earlier place of the mouse, and in a list every one: the entry that slid
 * under the mouse took the choice from the arrow keys, and Enter did another deed (#7205).
 *
 * So the page listens from before anything opens, and compares each report with the last place it heard of. Where it
 * cannot know the place (the mouse was in a frame, or there before this code ran), the browser's own count of the
 * movement decides: it goes on in a frame and is 0 for a mouse that rests.
 */

/** Not on the page yet: the first place heard differs from this one, so a mouse that comes in counts as moved. */
const outside = { x: Number.NaN, y: Number.NaN };
/** Where the mouse was last heard of. `undefined`: it is on the page, and nobody here heard where. */
let place: { x: number; y: number } | undefined;
/** The reports of a mouse that did not move. */
const reports = new WeakSet<Event>();
let listening = false;

const isMouse = (event: Event): event is PointerEvent => "pointerType" in event && event.pointerType === "mouse";
const at = (event: PointerEvent, spot: { x: number; y: number }) => event.clientX === spot.x && event.clientY === spot.y;

/** Starts to listen, once for the page. Every behaviour calls it as it is made, so before it can open anything. */
export function followMouse(): void {
  if (listening) return;
  listening = true;
  place = outside;
  const options = { capture: true, passive: true };
  const hear = (event: PointerEvent) => {
    if (!isMouse(event)) return;
    if (event.type === "pointermove" && (place ? at(event, place) : !event.movementX && !event.movementY)) reports.add(event);
    place = { x: event.clientX, y: event.clientY };
  };
  window.addEventListener("pointermove", hear, options);
  window.addEventListener("pointerdown", hear, options);
  window.addEventListener(
    "pointerover",
    (event) => {
      if (!isMouse(event)) return;
      // a frame keeps the moves in it to itself; and one that comes from something on the page was here all along
      if (event.target instanceof HTMLIFrameElement || (place === outside && event.relatedTarget)) place = undefined;
    },
    options,
  );
  // zooming the page gives a resting mouse other coordinates
  window.addEventListener("resize", () => (place = undefined), options);
}

/** Whether this `pointermove` or `pointerleave` came to a mouse that stands still. */
export const mouseRests = (event: Event): boolean =>
  // the browser sends a leave before the move that caused it, so it still compares with the place before that move
  isMouse(event) && (event.type === "pointermove" ? reports.has(event) : !place || at(event, place));
