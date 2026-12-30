import { createBrake } from "./brake";
import type { Clock } from "./clock";
import { clamp, type Day } from "./days";
import { createEdgeSteps, edgeOf, WEEK_PACE } from "./edge";
import { createGlide, GLIDE } from "./glide";
import { type BandSize, restingTop, wholeRow } from "./measures";
import type { Point } from "./zoom";

/** Rows of the band, each a week. Only a few hold one; the others are there because the browser snaps only to real ones. */
export const BAND_ROWS = 521;
export const MIDDLE_ROW = 260;
/** Closer to an end than this the band moves its rows to the middle again, but only while it rests. */
const LEAST_ROW = 40;
const MOST_ROW = BAND_ROWS - 60;
/** Rows that a glide of the browser may pass. */
const NEAR = 8;
/** After this long without scrolling, the next scroll is a new movement of the band. */
const PAUSE = 250;
/**
 * The band rests when it has not scrolled for this long; a glide of the browser may take a moment to begin. A browser that
 * tells when it stops is not waited for.
 */
const REST = 140;
const GLIDE_REST = 700;

export type BandOptions = {
  clock: Clock;
  still: () => boolean;
  /** The element that scrolls, and the row with the weekdays above it, which takes what is left over. */
  scroller: HTMLElement;
  head: HTMLElement;
  headHeight: number;
  room: () => number;
  /** The first row of the band is another week now. */
  onBase: (base: Day) => void;
  /**
   * What to draw: the first row in the picture, the number of weeks and their height. `at` is the place of the upper edge in
   * rows, between two of them while the band moves. Called in the frame in which it changes, and never twice for the same.
   */
  draw: (view: { top: number; at: number; weeks: number; rowHeight: number; stretching: boolean }) => void;
  /** Another week is the first one, or the band rests at it. */
  arrive: (week: Day, resting: boolean) => void;
  /**
   * The band moved below what lies on it. `rolled` is false where nobody moves it: on the browser's or its own late way to
   * a whole week, and with another size.
   */
  onMoved: (rolled: boolean) => void;
};

export type Band = ReturnType<typeof createBand>;

/**
 * The band of weeks: where it stands, how it rolls and how its rows stretch. The browser scrolls and snaps. The height of
 * a row is one value on the scrolling element and nothing here is a signal, because all of it changes in every frame.
 */
export const createBand = (options: BandOptions) => {
  const { clock, scroller, head } = options;
  const glide = createGlide(clock, options.still);
  /** Rolls to a week while the brake is on, because the browser then finishes its own way before it glides anywhere else. */
  const rolled = createGlide(clock, options.still);
  let base = 0;
  let size: BandSize = { weeks: 6, rowHeight: 100, rest: 0 };
  /** The height of a row right now, also between two steps. */
  let height = 100;
  let rest = 0;
  /** Stretching: the first row is worked out, because reading it back would lay out the page in every frame. */
  let free = false;
  let top = MIDDLE_ROW;
  let at = MIDDLE_ROW;
  /** The row the browser glides to. */
  let target: number | undefined;
  /** A row that was set and that the browser may not have taken yet: it does so in a frame that shows, and only with a size. */
  let held: number | undefined;
  /** The upper edge in rows, as the browser named it last. */
  let last = MIDDLE_ROW;
  /** Someone moves the band. What follows without a longer pause still belongs to it. */
  let rolling = false;
  let input = Number.NEGATIVE_INFINITY;
  /** When this movement began. A wheel goes on with it as long as its own times leave no longer pause, however busy the page is. */
  let began = Number.NEGATIVE_INFINITY;
  let wheeledAt = Number.NEGATIVE_INFINITY;
  let scrolledAt = Number.NEGATIVE_INFINITY;
  let cancelRest = () => {};
  let cancelHeld = () => {};
  let cancelFrame: (() => void) | undefined;
  /** Where the band was set last, in px. */
  let put = 0;
  const listening = new AbortController();
  let anchor = { row: 0, offset: 0, pointer: false };

  const weeksNow = () => (free ? Math.max(1, Math.round(options.room() / height)) : size.weeks);
  /**
   * Below `display: none` the band has no size. The browser then ignores every scroll position and answers 0, so whoever
   * reads or sets one asks here first.
   */
  const isHidden = () => scroller.clientHeight === 0;
  const position = () => {
    if (held !== undefined) return held;
    if (!isHidden()) last = scroller.scrollTop / height;
    return last;
  };
  const topRow = () => (free ? top : Math.round(position()));
  const weekOf = (row: number): Day => base + 7 * row;
  const draw = () =>
    options.draw({
      top: topRow(),
      at: free ? at : position(),
      weeks: weeksNow(),
      rowHeight: height,
      stretching: free,
    });
  const setRest = (next: number) => {
    rest = next;
    head.style.height = `${options.headHeight + rest}px`;
    scroller.style.height = `${options.room() - rest}px`;
  };
  const setHeight = (next: number) => {
    height = next;
    scroller.style.gridAutoRows = `${height}px`;
  };
  const scrollTo = (y: number) => {
    put = y;
    scroller.scrollTo({ top: y, behavior: "instant" });
  };
  const takes = () => {
    input = began = clock.now();
  };
  const wheeled = ({ timeStamp }: WheelEvent) => {
    if (timeStamp - wheeledAt > PAUSE) began = clock.now();
    wheeledAt = timeStamp;
    input = clock.now();
  };
  const brake = createBrake(clock, scroller, { place: () => ({ left: 0, top: put }), onLetGo: () => restAfter(REST) });
  const settleHeld = () => {
    if (held === undefined) return;
    if (isHidden()) return waitForSize();
    const y = held * height;
    if (Math.abs(scroller.scrollTop - y) >= 1) scrollTo(y);
    last = held;
    held = undefined;
  };

  /** Puts a week to the top without any motion, and the rows back to the middle when they come close to an end. */
  const place = (week: Day) => {
    rolled.stop();
    let row = (week - base) / 7;
    if (!Number.isInteger(row) || row < LEAST_ROW || row > MOST_ROW) {
      base = week - 7 * MIDDLE_ROW;
      row = MIDDLE_ROW;
      options.onBase(base);
    }
    target = undefined;
    held = row;
    draw();
    scrollTo(row * height);
    cancelHeld();
    cancelHeld = clock.frame(settleHeld);
  };
  /** Between two weeks, or at another one than it glides to: a busy Safari drops the glide on its way. */
  /** A whole px beside it counts. A number like 0.999… comes out for that, because the place is divided by the height first. */
  const isAway = () => held === undefined && Math.abs(position() - (target ?? topRow())) * height > 0.99;
  const settle = () => {
    if (free || brake.finger() || rolled.running()) return;
    if (isAway()) {
      cancelRest();
      cancelRest = clock.after(brake.pulled() ? 0 : GLIDE_REST, straighten);
      return;
    }
    target = undefined;
    const row = topRow();
    options.arrive(weekOf(row), true);
    if (row < LEAST_ROW || row > MOST_ROW) place(weekOf(row));
  };
  const restAfter = (time: number) => {
    cancelRest();
    cancelRest = clock.after(time, settle);
  };
  const rollTo = (week: Day) => {
    const row = (week - base) / 7;
    if (
      options.still() ||
      isHidden() ||
      // Its rows were just set, maybe with another height, and nothing of that is drawn. Firefox breaks a glide from there off.
      held !== undefined ||
      !Number.isInteger(row) ||
      row < NEAR ||
      row > BAND_ROWS - NEAR - size.weeks ||
      Math.abs(row - position()) > NEAR
    ) {
      return place(week);
    }
    const from = position();
    held = undefined;
    target = row;
    if (brake.pulled()) {
      return rolled.run(
        GLIDE.page,
        (share) => scrollTo((from + (row - from) * share) * height),
        () => {
          place(week);
          restAfter(REST);
        },
      );
    }
    scroller.scrollTo({ top: row * height, behavior: "smooth" });
    restAfter(GLIDE_REST);
  };

  /**
   * The browser does not always snap: WebKit on Linux ends between two weeks after a few quick steps of the wheel, Safari
   * leaves out some movements, and Chromium goes on to the old place when the height of a row changes in the middle of its
   * glide. The band then goes to the nearest week itself.
   */
  const straighten = () => {
    if (free || brake.finger() || !isAway()) return;
    if (target === undefined) rollTo(weekOf(topRow()));
    else place(weekOf(target));
    restAfter(GLIDE_REST);
  };
  /**
   * The browser says that it has stopped, so nothing has to be waited for. On the way to a week that was asked for this can
   * still be the end of the scroll before it.
   */
  const stopped = () => {
    if (target === undefined) straighten();
  };

  /** It lost its size or got it back. What was on its way when it went ends where it led to, and stands there afterwards. */
  let waits = false;
  const watch = new ResizeObserver(() => {
    if (isHidden()) {
      waits = true;
      brake.lift();
      if (free) return;
      held ??= target ?? topRow();
      target = undefined;
      draw();
      options.arrive(weekOf(held), true);
      return;
    }
    if (!waits) return;
    waits = false;
    if (free) scrollTo(at * height);
    else settleHeld();
    restAfter(REST);
  });
  /** Watching anew makes the browser answer as soon as there is a size, also when it never told that there was none. */
  const waitForSize = () => {
    waits = true;
    watch.unobserve(scroller);
    watch.observe(scroller);
  };
  watch.observe(scroller);

  const scrolled = () => {
    if (free) return;
    restAfter(REST);
    const now = clock.now();
    if (brake.finger() || input > scrolledAt) rolling = true;
    else if (now - scrolledAt > PAUSE) rolling = false;
    scrolledAt = now;
    cancelFrame ??= clock.frame(() => {
      cancelFrame = undefined;
      if (free) return;
      // Asked before the new weeks are drawn, because the browser would lay all of them out for the answer.
      const row = topRow();
      draw();
      options.arrive(weekOf(row), false);
      options.onMoved(rolling);
    });
  };
  scroller.addEventListener("scroll", scrolled, { passive: true, signal: listening.signal });
  scroller.addEventListener("scrollend", stopped, { passive: true, signal: listening.signal });
  scroller.addEventListener("wheel", wheeled, { passive: true, signal: listening.signal });
  scroller.addEventListener("touchstart", takes, { passive: true, signal: listening.signal });

  /** For as long as a gesture or its end lasts, the browser does not snap. */
  const release = () => {
    if (free) return;
    top = topRow();
    held = target = undefined;
    free = true;
    scroller.dataset.free = "";
  };
  /** A height, with the row `row` (and its fraction) at `offset` px below the upper edge. */
  const stretch = (next: number, row: number, offset: number) => {
    setHeight(wholeRow(next));
    at = row - offset / height;
    top = clamp(Math.round(at), 0, BAND_ROWS - weeksNow());
    draw();
    put = row * height - offset;
    scroller.scrollTop = put;
    options.arrive(weekOf(top), false);
    options.onMoved(true);
  };
  /** Still on its way to a week that was asked for: it counts, so the band stands there before anything takes hold of it. */
  const getThere = () => {
    if (target === undefined) return;
    takes();
    place(weekOf(target));
    options.onMoved(true);
  };
  const box = () => scroller.getBoundingClientRect();
  const edges = createEdgeSteps(WEEK_PACE);

  return {
    place(week: Day) {
      takes();
      place(week);
      // The rows may only have moved to the middle: then other weeks show, but nothing has scrolled.
      options.onMoved(true);
    },
    rollTo(week: Day) {
      takes();
      rollTo(week);
    },
    /** Another size of the calendar or another step without a gesture: the same week stays at the top. */
    resize(next: BandSize, week: Day) {
      glide.stop();
      free = false;
      delete scroller.dataset.free;
      size = next;
      setHeight(next.rowHeight);
      setRest(next.rest);
      place(week);
    },
    /** The end of a stretch still glides, and sets its size itself. */
    gliding: glide.running,
    finish(there = false) {
      glide.finish();
      if (there) getThere();
    },
    /** Someone takes the band over in the middle of a glide of its own. */
    take() {
      const taken = target !== undefined;
      target = undefined;
      rolled.stop();
      return taken;
    },
    /** A jump begins, and what the browser still scrolls ends here. When nothing else follows, the band goes to a whole week. */
    brake() {
      if (!brake.pull() || free || held !== undefined || rolled.running()) return;
      put = position() * height;
      restAfter(REST);
    },
    /** The wheel goes up or down. True when the band has rolled with it already. */
    rolls(by: number): boolean {
      if (!brake.pulled()) {
        brake.wheeled();
        return false;
      }
      scrollTo(scroller.scrollTop + by);
      return true;
    },
    rowHeight: () => height,
    /** When someone set it in motion last. */
    began: () => began,
    weekAt: (row: number) => weekOf(row),
    /** The row under a height of the window, with its fraction. */
    rowAt: (y: number) => position() + (y - box().top) / height,
    rowOf: (day: Day) => Math.floor((day - base) / 7),
    /** Where a row is drawn, in px of the window. */
    edgeOfRow: (row: number) => box().top + (row - position()) * height,
    box,
    /** The first row of the picture, or the one it glides to. */
    leadsTo: () => weekOf(target ?? topRow()),

    hold(at: Point | { offsetOf: Day }) {
      glide.finish();
      getThere();
      if ("offsetOf" in at) {
        const row = Math.floor((at.offsetOf - base) / 7) + 0.5;
        anchor = { row, offset: clamp((row - position()) * height, 0, options.room()), pointer: false };
      } else {
        const offset = clamp(at.y - box().top, 0, options.room());
        anchor = { row: position() + offset / height, offset, pointer: true };
      }
    },
    stretchTo(next: number) {
      release();
      takes();
      stretch(next, anchor.row, anchor.offset);
    },
    /**
     * Glides to the size of a step. Height and first week arrive together. `week` is the first one where the step has its
     * own idea of it, such as a month without a pointer; answers with the one it will be.
     */
    restAt(next: BandSize, week: Day | undefined, done: () => void): Day {
      release();
      takes();
      const { row, offset, pointer } = anchor;
      const natural = restingTop({ row, offset }, next);
      const goal = !pointer && week !== undefined ? (week - base) / 7 : natural.top;
      const lacking = goal - (row - offset / next.rowHeight);
      const from = { height, rest };
      const first = weekOf(goal);
      glide.run(
        GLIDE.rest,
        (share) => {
          setRest(Math.round(from.rest + (next.rest - from.rest) * share));
          stretch(from.height + (next.rowHeight - from.height) * share, row + lacking * share, offset);
        },
        () => {
          free = false;
          delete scroller.dataset.free;
          size = next;
          setHeight(next.rowHeight);
          setRest(next.rest);
          place(first);
          done();
          restAfter(REST);
        },
      );
      return first;
    },
    /**
     * Something is held close to an edge: rolls a week on, faster after a while. A single week turns at its sides. Without
     * a point the next edge begins anew.
     */
    rollAt(at: Point | undefined, time: number, left: number): -1 | 0 | 1 {
      const area = box();
      const pull = !at ? 0 : size.weeks === 1 ? edgeOf(at.x, area.left + left, area.right, 18) : edgeOf(at.y, area.top, area.bottom, 26);
      return edges.due(pull, time) ? pull : 0;
    },
    dispose() {
      glide.stop();
      rolled.stop();
      cancelRest();
      cancelHeld();
      cancelFrame?.();
      brake.dispose();
      listening.abort();
      watch.disconnect();
    },
  };
};
