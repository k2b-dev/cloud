import type { Clock } from "./clock";

/** Px that a browser rounds away are no movement. */
const ROUNDED = 1;
/** So long after its last sign the browser can still be about to scroll on. */
const SIGN = 250;
/**
 * The brake comes off after this long at the latest. A swipe snaps within a second, and the end of it is told
 * (`scrollend`); a wheel has nothing left that nobody hears of.
 */
const SNAPS = 2000;
const ROLLS = 300;
/** Setting a place tells of an end too, in the next frame. */
const ECHO = 100;
/** A new swipe ends what is left of the last one within this time, and until then is no further than this from its finger. */
const TAKES = 100;
const NEAR = 30;

export type Brake = {
  /** A jump begins: from here on the browser scrolls nothing until it is done or a new gesture begins. True when it did. */
  pull: () => boolean;
  pulled: () => boolean;
  /** The wheel rolls, and the browser scrolls with it. */
  wheeled: () => void;
  /** A finger lies on it. */
  finger: () => boolean;
  /** It is hidden, and a finger that lay on it is gone. */
  lift: () => void;
  dispose: () => void;
};

/**
 * What the browser scrolls by itself: under a finger, rolling out and snapping after it, and with a wheel. Another place
 * does not end that. Chromium snaps to a goal of its own, and jumps back to its way there after someone has set a place.
 * Only an element that nobody can scroll stays where it is meanwhile, so that is what the brake makes of it (`data-held`).
 *
 * `place`: where the element belongs right now. What the browser still did before it heard of the brake is taken back.
 */
export const createBrake = (
  clock: Clock,
  scroller: HTMLElement,
  options: { place: () => { left: number; top: number }; onLetGo: () => void },
): Brake => {
  let finger = false;
  /** The browser snaps after a finger, or rolls with a wheel. */
  let snaps = false;
  let signed = Number.NEGATIVE_INFINITY;
  /** When it last scrolled while the brake was on, which only the calendar does then. */
  let put = Number.NEGATIVE_INFINITY;
  let pulled = false;
  let cancelOff = () => {};
  /** The finger came after the jump. */
  let fresh = false;
  /** A new swipe takes the brake off: where it began, where its finger is now, and until when the old one can still disturb. */
  let anew: { left: number; top: number; from: Touch; at: Touch; until: number } | undefined;
  const listening = new AbortController();
  const listen = (target: EventTarget, type: string, run: (event: Event) => void) =>
    target.addEventListener(type, run, { passive: true, signal: listening.signal });

  const off = () => {
    cancelOff();
    pulled = false;
    delete scroller.dataset.held;
  };
  const waitForOff = () => {
    cancelOff();
    if (!finger) cancelOff = clock.after(snaps ? SNAPS : ROLLS, off);
  };
  const lifted = (event: Event) => {
    finger = (event as TouchEvent).touches.length > 0;
    signed = clock.now();
    anew = undefined;
    if (pulled) waitForOff();
    options.onLetGo();
  };
  /**
   * The first way of a new swipe. Chromium ends its old one only when the new one scrolls, and for that the brake has to be
   * off a frame before. So the finger waits for one step: Chromium begins to scroll with the next one that it is given.
   */
  const swiped = (event: Event) => {
    const { touches } = event as TouchEvent;
    if (anew) anew.at = touches[0]!;
    if (!pulled || !fresh || touches.length > 1) return;
    if (event.cancelable) event.preventDefault();
    anew = { ...options.place(), from: touches[0]!, at: touches[0]!, until: clock.now() + TAKES };
    off();
  };
  listen(scroller, "touchstart", (event) => {
    finger = snaps = true;
    const { target } = event;
    // What it touched may leave the page meanwhile, and only that itself still hears of the end then.
    for (const end of ["touchend", "touchcancel"]) if (target) listen(target, end, lifted);
    // A second finger goes on with the gesture of the first one.
    if (!pulled || (event as TouchEvent).touches.length > 1) return;
    // Safari would not scroll at all with a finger whose first step was taken from it.
    if ("GestureEvent" in window) return off();
    fresh = true;
    target?.addEventListener("touchmove", swiped, { passive: false, signal: listening.signal });
  });
  listen(scroller, "wheel", () => pulled && waitForOff());
  listen(scroller, "scroll", () => {
    if (!pulled) {
      if (clock.now() - signed < SIGN) signed = clock.now();
      if (!anew || clock.now() > anew.until) return;
      const { left, top, from, at } = anew;
      const isFar = (way: number, fingers: number) => Math.abs(way) > NEAR + 4 * Math.abs(fingers);
      const strays =
        isFar(scroller.scrollLeft - left, at.clientX - from.clientX) || isFar(scroller.scrollTop - top, at.clientY - from.clientY);
      if (strays) scroller.scrollTo({ left, top, behavior: "instant" });
      return;
    }
    put = clock.now();
    const { left, top } = options.place();
    if (Math.abs(scroller.scrollLeft - left) >= ROUNDED) scroller.scrollLeft = left;
    if (Math.abs(scroller.scrollTop - top) >= ROUNDED) scroller.scrollTop = top;
  });
  listen(scroller, "scrollend", () => {
    if (pulled && !finger && clock.now() - put > ECHO) off();
  });
  return {
    pull() {
      if (!finger && clock.now() - signed >= SIGN && !pulled) return false;
      pulled = true;
      fresh = false;
      anew = undefined;
      put = clock.now();
      scroller.dataset.held = "";
      waitForOff();
      return true;
    },
    pulled: () => pulled,
    wheeled() {
      signed = clock.now();
      snaps = false;
    },
    finger: () => finger,
    lift() {
      finger = false;
    },
    dispose() {
      cancelOff();
      listening.abort();
    },
  };
};
