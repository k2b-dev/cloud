import type { Clock } from "./clock";
import { clamp } from "./days";

/**
 * What is known of the steps of a wheel or trackpad so far, to tell one movement from the next. Every length is kept
 * twice: as the step came, and for 10 ms of it.
 */
export type Stroke = {
  time: number;
  largest: { step: number; rate: number };
  /** The smallest since the steps began to fade. */
  least: { step: number; rate: number };
  /** The steps have become clearly smaller than the largest: the fingers let go, and the rest rolls out. */
  fading: boolean;
  sign: number;
  /** The way back in small steps since the page was let go. */
  back: number;
  /** The page has been let go already; what still comes belongs to the same movement. */
  spent: boolean;
};

const NOTHING = { step: 0, rate: 0 };
const ENDLESS = { step: 1e9, rate: 1e9 };
export const freshStroke = (): Stroke => ({
  time: Number.NEGATIVE_INFINITY,
  largest: NOTHING,
  least: ENDLESS,
  fading: false,
  sign: 0,
  back: 0,
  spent: false,
});

/** Without a step for this long, the next one starts a new movement. */
const PAUSE = 140;

/**
 * Takes the next step and says whether a new movement begins with it: after a pause, when it turns around after letting
 * go, or when the steps grow again in the middle of rolling out.
 *
 * Steps only count as fading or growing when both their own length and the one per 10 ms say so, because a busy browser
 * spoils one of the two. It joins several steps into one, which is longer but no faster. Or it hands them over at uneven
 * times, and a step looks faster but is no longer. Either one alone would be taken for a second swipe.
 */
export const beginsStroke = (stroke: Stroke, step: number, time: number): boolean => {
  const size = Math.abs(step);
  const since = time - stroke.time;
  const rate = since > PAUSE ? size : (size * 10) / Math.max(10, since);
  // The first steps of a gentle swipe back are small, and a single one can also be the hand that shakes.
  if (step) stroke.back = stroke.spent && step * stroke.sign < 0 ? stroke.back + size : 0;
  let begins = since > PAUSE || stroke.back > 4;
  stroke.time = time;
  if (rate < stroke.largest.rate * 0.5 && size < stroke.largest.step * 0.5) stroke.fading = true;
  if (stroke.fading) {
    if (rate > stroke.least.rate * 2 + 8 && size > stroke.least.step * 2 + 8) begins = true;
    stroke.least = { step: Math.min(stroke.least.step, size), rate: Math.min(stroke.least.rate, rate) };
  }
  if (begins) {
    stroke.largest = NOTHING;
    stroke.least = ENDLESS;
    stroke.fading = false;
    stroke.back = 0;
  }
  stroke.largest = { step: Math.max(stroke.largest.step, size), rate: Math.max(stroke.largest.rate, rate) };
  if (step && !stroke.back) stroke.sign = Math.sign(step);
  return begins;
};

/** Pages side by side or one below the other, all in px along their axis. */
export type Pages = {
  /** The size of a page along the axis. */
  size: () => number;
  /** Where the picture stands now, also in the middle of a glide, and how to put it somewhere without a motion. */
  position: () => number;
  move: (position: number) => void;
  /** The page it rests at or glides to. */
  page: () => number;
  /** The fingers have it now: end a glide where it is. */
  take: () => void;
  /** Let go: glide to this page. Also called with the same page, to go back to its place. */
  turnTo: (page: number) => void;
};

/** Way in px that turns the page, and the way that decides between along and across. */
const TURN = 70;
const DECIDE = 4;

export type Swipe = {
  /** One step of the fingers. True when it belongs to the pages, so the browser must not scroll with it. */
  step: (along: number, across: number, time: number) => boolean;
  /**
   * Ends the movement without turning, such as when a click turns the page. What still comes of it does nothing. `since`:
   * the time of its last step, when that went to the pages of another view.
   */
  drop: (since?: number) => void;
  /** Whether fingers hold the page right now. */
  holding: () => boolean;
};

/** One movement, one page: it follows the fingers up to one page far, and turns once it is let go or clearly far enough. */
export const createSwipe = (clock: Clock, pages: Pages): Swipe => {
  const stroke = freshStroke();
  let along = 0;
  let across = 0;
  let axis: "along" | "across" | undefined;
  let held: { page: number; from: number } | undefined;
  /** Let go before it was far enough: what still comes of this movement goes on with it. */
  let returned = false;
  let dropped = false;
  let cancelWait = () => {};

  const letGo = () => {
    cancelWait();
    if (!held) return;
    const { page } = held;
    held = undefined;
    const turns = Math.abs(along) >= TURN;
    stroke.spent = turns;
    returned = !turns;
    pages.turnTo(page + (turns ? Math.sign(along) : 0));
  };
  /** `way`: what the fingers have gone already. */
  const take = (way: number) => {
    const page = pages.page();
    pages.take();
    held = { page, from: pages.position() - way };
    returned = false;
  };

  return {
    step(stepAlong, stepAcross, time) {
      let begins = beginsStroke(stroke, stepAlong, time);
      const [a, b] = [Math.abs(stepAlong), Math.abs(stepAcross)];
      if ((axis === "across" && a > 5 && a > 3 * b) || (axis === "along" && b > 5 && b > 3 * a)) begins = true;
      if (begins) {
        letGo();
        along = 0;
        across = 0;
        axis = undefined;
        returned = false;
        dropped = false;
        stroke.spent = false;
      }
      along += stepAlong;
      across += stepAcross;
      if (!axis) {
        const mostlyAlong = Math.abs(along) > Math.abs(across);
        if (Math.hypot(along, across) < DECIDE) return mostlyAlong;
        axis = mostlyAlong ? "along" : "across";
        if (mostlyAlong && !dropped) take(0);
      }
      if (axis === "across") return false;
      if (returned) take(along - stepAlong);
      if (!held) return true;
      const size = pages.size();
      const position = clamp(held.from + along, (held.page - 1) * size, (held.page + 1) * size);
      pages.move(position);
      cancelWait();
      const far = Math.abs(position - held.page * size) > size * 0.45;
      const flung = stroke.fading && stroke.largest.step > 12;
      // Taken over early in a glide the page is far from its place, though the fingers have hardly moved.
      if (Math.abs(along) >= TURN && (far || flung)) letGo();
      else cancelWait = clock.after(100, letGo);
      return true;
    },
    drop(since) {
      cancelWait();
      held = undefined;
      returned = false;
      // The way and its axis stay: a trackpad rolls out for a while, and that is no new movement.
      dropped = true;
      stroke.spent = true;
      if (since !== undefined) stroke.time = since;
    },
    holding: () => held !== undefined,
  };
};
