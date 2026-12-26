import type { Clock } from "./clock";
import { clamp } from "./days";

/** The curve of every motion the calendar draws itself, and how long they take in ms. */
export const easeOut = (share: number): number => 1 - (1 - share) ** 3;
/** The same feeling for motion that CSS or an animation of the browser draws. */
export const EASE_CSS = "cubic-bezier(.2, 0, 0, 1)";
export const GLIDE = { page: 200, rest: 190, hours: 170, view: 170, back: 150, spring: 140 } as const;

export type Glide = {
  /** Draws from 0 to 1. A motion under way is stopped where it is, and the new one starts from there. */
  run: (duration: number, draw: (share: number) => void, done?: () => void) => void;
  /** Brings the motion to its end at once, so that a click in the middle of it counts for the final picture. */
  finish: () => void;
  /** Leaves the motion where it is, because a finger or the wheel takes over from there. */
  stop: () => void;
  running: () => boolean;
};

/** No motion: "reduce motion" is on, or the page is hidden and its frames never come. */
export const isStill = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches || document.hidden;

/** `still` is true for "reduce motion" and for a hidden page, whose frames never come: then it stands at the end at once. */
export const createGlide = (clock: Clock, still: () => boolean): Glide => {
  let under: { cancel: () => void; finish: () => void } | undefined;
  const stop = () => {
    under?.cancel();
    under = undefined;
  };
  return {
    run(duration, draw, done) {
      stop();
      if (still()) {
        draw(1);
        done?.();
        return;
      }
      const start = clock.now();
      const finish = () => {
        stop();
        draw(1);
        done?.();
      };
      const tick = () => {
        const share = clamp((clock.now() - start) / duration, 0, 1);
        if (share === 1) return finish();
        draw(easeOut(share));
        if (under === motion) motion.cancel = clock.frame(tick);
      };
      const motion = { cancel: clock.frame(tick), finish };
      under = motion;
    },
    finish: () => under?.finish(),
    stop,
    running: () => under !== undefined,
  };
};
