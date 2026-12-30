import { afterAwake, type Clock } from "./clock";
import { beginsStroke, freshStroke, type Swipe } from "./swipe";
import type { Zoom } from "./zoom";

/** What the calendar reads from a `WheelEvent`, so that a test can play one. */
export type WheelStep = Pick<
  WheelEvent,
  "deltaX" | "deltaY" | "deltaMode" | "ctrlKey" | "shiftKey" | "timeStamp" | "clientX" | "clientY" | "preventDefault"
> & { readonly wheelDeltaX?: number; readonly wheelDeltaY?: number };

/** What a view does with the wheel. Everything it does not name, the browser scrolls by itself. */
export type WheelUse = {
  /** Pages that follow the fingers along an axis, one movement a page; a notch of a wheel along it turns one too. */
  readonly pages?: { readonly axis: "x" | "y"; readonly swipe: Swipe };
  /**
   * Rows that one notch would not get past: the browser would pull them back. When this says yes, a notch turns one row.
   */
  readonly tallRows?: () => boolean;
  /** Someone rolls up or down by some px, and the browser scrolls unless this says that the view has done it already. */
  readonly rolls?: (by: number) => boolean;
};

/**
 * A mouse wheel with notches rather than a trackpad: it counts lines, or reports 120 for each notch whatever the way in
 * px is. A trackpad reports three times its way.
 */
const isNotch = (mode: number, delta: number, wheelDelta: number | undefined): boolean =>
  mode === 1 || (!!wheelDelta && wheelDelta % 120 === 0 && Math.abs(Math.abs(wheelDelta) - 3 * Math.abs(delta)) > 1);

/** A small window lies on the picture below the pointer. `scrolls`: what the pointer is on there has more than it shows. */
export type WheelCover = { readonly scrolls: boolean };

const PAUSE = 140;
/** So much of a pause the page itself must have lived through. Less than all of it, because it looks only once a frame. */
const LIVED = 120;
/** The least time between two notches that each turn a page or a row. */
const PAGE_NOTCH = 110;
const ROW_NOTCH = 60;
/** One notch of zooming. A step this long is one as well, whatever the device says of itself. */
export const ZOOM_NOTCH = 1.2;
const LONG_ZOOM = 60;

export const createWheel = (options: {
  clock: Clock;
  use: () => WheelUse | undefined;
  zoom: Pick<Zoom, "by" | "end">;
  /** Turns whole pages, rows or years, counted from where the last turn leads. */
  turn: (by: 1 | -1, what: "page" | "row") => void;
  /** Height of the picture, for a wheel that counts pages. */
  height: () => number;
  /** Text was typed that must not get lost: nothing zooms, and only pages side by side still move. */
  locked: () => boolean;
  /** Someone begins anew to roll, swipe or zoom the picture, before anything of that moves. */
  begins: () => void;
}): { step: (event: WheelStep, cover?: WheelCover) => void; drop: () => void } => {
  let last = Number.NEGATIVE_INFINITY;
  /** The last step of any kind, whether the page saw a pause after it, and whether a movement began that has not reached the picture yet. */
  let lastStep = Number.NEGATIVE_INFINITY;
  let paused = true;
  let cancelPause = () => {};
  let isNew = false;
  let lastNotch = Number.NEGATIVE_INFINITY;
  let notches = false;
  /** The pages that the last step went to. */
  let swipe: Swipe | undefined;
  const stroke = freshStroke();
  let dropped = false;
  let upright = false;
  /** What is left of a movement that a jump ended. It is over with a pause, or when the fingers begin anew. */
  const isRest = (x: number, y: number, time: number): boolean => {
    const [a, b] = [Math.abs(x), Math.abs(y)];
    const turned = upright ? a > 5 && a > 3 * b : b > 5 && b > 3 * a;
    if (beginsStroke(stroke, a > b ? x : y, time) || turned) {
      dropped = false;
      stroke.spent = false;
      upright = b > a;
    }
    return dropped;
  };
  const notch = (time: number, pause: number, run: () => void) => {
    if (time - lastNotch <= pause) return;
    lastNotch = time;
    run();
  };
  // Over a small window up and down belong to what scrolls inside it, and never reach the picture below.
  const step = (event: WheelStep, cover?: WheelCover) => {
    // The rest of a movement also comes long after its last step when the page hung meanwhile.
    if (paused && event.timeStamp - lastStep > PAUSE) isNew = true;
    lastStep = event.timeStamp;
    paused = false;
    cancelPause();
    cancelPause = afterAwake(options.clock, LIVED, () => {
      paused = true;
    });
    if (isNew && (!cover || event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))) {
      isNew = false;
      options.begins();
    }
    // The browser reports a pinch as a wheel with Ctrl. The page itself must never zoom from here.
    if (event.ctrlKey) {
      event.preventDefault();
      if (!event.deltaY || options.locked()) return;
      const whole = isNotch(event.deltaMode, event.deltaY, event.wheelDeltaY) || Math.abs(event.deltaY) >= LONG_ZOOM;
      const factor = whole ? (event.deltaY < 0 ? ZOOM_NOTCH : 1 / ZOOM_NOTCH) : Math.exp(-event.deltaY / 75);
      options.zoom.by(factor, { x: event.clientX, y: event.clientY }, whole);
      return;
    }
    options.zoom.end();
    const use = options.use();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? options.height() : 1;
    let [x, y] = [event.deltaX * unit, event.deltaY * unit];
    // Safari and Firefox leave turning the axes to the page, Chromium has done it already.
    if (event.shiftKey && !x) [x, y] = [y, 0];
    // Decided once, at the beginning of a movement: a trackpad can report a step in between that looks like a notch.
    const before = last;
    const begins = event.timeStamp - before > PAUSE;
    if (begins) {
      notches = isNotch(event.deltaMode, event.deltaX || event.deltaY, event.wheelDeltaX || event.wheelDeltaY);
    }
    last = event.timeStamp;
    // Each notch is meant by itself, so none is the rest of another.
    const rest = !notches && isRest(x, y, event.timeStamp);
    if (rest) event.preventDefault();
    const rolls = () => {
      if (y && !rest && !cover && use?.rolls?.(y)) event.preventDefault();
    };
    const pages = use?.pages;
    // Another view opened while a trackpad still rolls out: the rest was meant for the one before and turns nothing here.
    if (pages && pages.swipe !== swipe && !begins) pages.swipe.drop(before);
    swipe = pages?.swipe;
    if (cover || (pages?.axis === "y" && options.locked())) {
      if (!cover?.scrolls || !y) event.preventDefault();
      if (pages?.axis !== "x") return;
    }
    if (pages) {
      const [along, across] = pages.axis === "x" ? [x, y] : [y, x];
      if (notches) {
        // The year has nothing else to scroll, so its wheel never reaches the page behind it.
        if (along || pages.axis === "y") event.preventDefault();
        if (along) notch(event.timeStamp, PAGE_NOTCH, () => options.turn(along > 0 ? 1 : -1, "page"));
        else rolls();
      } else if (pages.swipe.step(along, across, event.timeStamp) || pages.axis === "y") event.preventDefault();
      else rolls();
      return;
    }
    if (notches && y && !x && use?.tallRows?.()) {
      event.preventDefault();
      notch(event.timeStamp, ROW_NOTCH, () => options.turn(y > 0 ? 1 : -1, "row"));
    } else rolls();
  };
  return {
    step,
    /** A jump: what still comes of this movement does nothing. */
    drop() {
      dropped = true;
      stroke.spent = true;
    },
  };
};
