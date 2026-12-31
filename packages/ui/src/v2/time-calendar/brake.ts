import type { Clock } from "./clock";

/** A browser rounds a place by less than this. A whole px is a movement: a roll often ends with a single one. */
export const ROUNDED = 1;
/*
 * While the page hangs the browser scrolls on. It hears of the brake only with the next frame, and so does the page of what
 * has scrolled. So the waits for the browser begin with a frame, and one that says that nothing scrolls any more ends with
 * one as well. In between they count by the clock, so that a page whose frames are all slow waits hardly longer than another.
 */
/** So long after its last sign the browser can still be about to scroll on. */
const SIGN = 250;
/**
 * The brake comes off after this long at the latest. A swipe snaps within a second, and the end of it is told
 * (`scrollend`); a wheel has nothing left that nobody hears of.
 */
const SNAPS = 2000;
const ROLLS = 300;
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
  /** Runs after one wait and then the next: so many ms, or until the next frame, which begins with what the browser has scrolled. */
  const inTurn = ([wait, ...rest]: readonly (number | "frame")[], run: () => void): (() => void) => {
    let cancel = () => {};
    const next = () => {
      if (rest.length === 0) return run();
      cancel = inTurn(rest, run);
    };
    cancel = wait === "frame" ? clock.frame(next) : clock.after(wait ?? 0, next);
    return () => cancel();
  };
  /** True from `begin` on for `ms`, and until the page has heard of what the browser did in that time. */
  const lasting = (ms: number) => {
    let cancel: (() => void) | undefined;
    const end = () => {
      cancel?.();
      cancel = undefined;
    };
    return {
      begin() {
        end();
        cancel = inTurn(["frame", ms, "frame"], end);
      },
      lasts: () => cancel !== undefined,
      end,
    };
  };
  /** The browser gave a sign that it scrolls, or is about to. */
  const signed = lasting(SIGN);
  /**
   * The calendar set a place, or that has just scrolled. The browser tells of an end then too, always in the frame of that
   * scroll, but between the two the listeners of a slow page can take any time. So an end counts only after this frame.
   */
  let echoes = false;
  let cancelEcho = () => {};
  const waitForEcho = () => {
    cancelEcho();
    echoes = true;
    cancelEcho = clock.frame(() => {
      echoes = false;
    });
  };
  /** What is left of the old swipe can still disturb a new one. */
  const takes = lasting(TAKES);
  let pulled = false;
  let cancelOff = () => {};
  /** The finger came after the jump. */
  let fresh = false;
  /** A new swipe took the brake off: where it began, and where its finger is now. */
  let anew: { left: number; top: number; from: Touch; at: Touch } | undefined;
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
    if (!finger) cancelOff = inTurn(["frame", snaps ? SNAPS : ROLLS], off);
  };
  const lifted = (event: Event) => {
    finger = (event as TouchEvent).touches.length > 0;
    signed.begin();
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
    anew = { ...options.place(), from: touches[0]!, at: touches[0]! };
    takes.begin();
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
      if (signed.lasts()) signed.begin();
      if (!anew || !takes.lasts()) return;
      const { left, top, from, at } = anew;
      const isFar = (way: number, fingers: number) => Math.abs(way) > NEAR + 4 * Math.abs(fingers);
      const strays =
        isFar(scroller.scrollLeft - left, at.clientX - from.clientX) || isFar(scroller.scrollTop - top, at.clientY - from.clientY);
      if (strays) scroller.scrollTo({ left, top, behavior: "instant" });
      return;
    }
    waitForEcho();
    const { left, top } = options.place();
    if (Math.abs(scroller.scrollLeft - left) >= ROUNDED) scroller.scrollLeft = left;
    if (Math.abs(scroller.scrollTop - top) >= ROUNDED) scroller.scrollTop = top;
  });
  listen(scroller, "scrollend", () => {
    if (pulled && !finger && !echoes) off();
  });
  return {
    pull() {
      if (!finger && !signed.lasts() && !pulled) return false;
      pulled = true;
      fresh = false;
      anew = undefined;
      waitForEcho();
      scroller.dataset.held = "";
      waitForOff();
      return true;
    },
    pulled: () => pulled,
    wheeled() {
      signed.begin();
      snaps = false;
    },
    finger: () => finger,
    lift() {
      finger = false;
    },
    dispose() {
      cancelOff();
      cancelEcho();
      for (const waits of [signed, takes]) waits.end();
      listening.abort();
    },
  };
};
