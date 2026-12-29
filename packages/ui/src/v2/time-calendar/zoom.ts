import type { Clock } from "./clock";
import { clamp, type Day } from "./days";
import type { BandStep } from "./measures";
import { type ScaleStep, stepBeside, type ViewName } from "./steps";

export type Point = { readonly x: number; readonly y: number };

/**
 * A view that stretches: the height of a week in the band, of an hour in day and week, and a factor for the year, where 1
 * is at rest. It writes straight to its element. Nothing here goes through a signal, because it changes in every frame.
 */
export type Stretch = {
  /** The place that keeps still from now on: the one under a pointer, or a day where it stands in the picture. */
  hold: (at: Point | { day: Day }) => void;
  size: () => number;
  /** The sizes at which the picture of this view is at its flattest and at its highest step. */
  limits: () => { least: number; most: number };
  /** May get sizes a little beyond the limits, up to where the view gives way to the next. */
  to: (size: number) => void;
  /**
   * Let go: come to rest on a proper size, in the band at the size of the step that is given. The band answers with the
   * week that will be its first (`restingTop`), so the title is right while the rows still glide.
   */
  rest: (step?: ScaleStep) => Day | undefined;
};

/**
 * How far beyond its limits a view stretches before the next one takes over: during a gesture, and, already standing at
 * the limit, on letting go.
 */
type Rule = { in: number; out: number; restIn?: number; restOut?: number; least: number; most: number };
const RULES: Partial<Record<ViewName, Rule>> = {
  weeks: { in: 1.4, out: 0.72, least: 0.72, most: 1.4 },
  hours: { in: 1.4, out: 0.72, restIn: 1.15, restOut: 0.87, least: 0.7, most: 1.45 },
  year: { in: 1.3, out: 0, restIn: 1.1, least: 0.6, most: 1.3 },
};

/** A small pull is meant: from here on it goes at least one step further instead of falling back. */
const PULL = 0.07;

/** Without a step for this long, the fingers have let go, and the wheel has come to rest. */
const PAUSE = 170;
const PAUSE_NOTCH = 320;

/** The step the band rests at after a gesture. */
export const restingStep = (
  band: readonly BandStep[],
  offered: readonly ScaleStep[],
  now: { room: number; rowHeight: number; factor: number; step: ScaleStep },
): ScaleStep => {
  const away = (step: BandStep) => Math.abs(Math.log(now.room / step.weeks / now.rowHeight));
  const nearest = band.reduce((best, step) => (away(step) < away(best) ? step : best)).step;
  if (nearest !== now.step || Math.abs(Math.log(now.factor)) <= PULL) return nearest;
  return stepBeside(nearest, offered, now.factor > 1 ? -1 : 1) ?? nearest;
};

/** The place on the slider for a number of weeks, also a little past the band's ends, where the face only leans over. */
export const placeOfWeeks = (weeks: number, band: readonly BandStep[]): number => {
  const [first, last] = [band[0]!, band.at(-1)!];
  const lean = (ratio: number) => Math.min(0.45, Math.log(ratio) * 1.4);
  if (weeks > last.weeks) return last.at + lean(weeks / last.weeks);
  if (weeks <= first.weeks) return first.at > 0 ? first.at - lean(first.weeks / weeks) : first.at;
  const next = band.findIndex((step) => step.weeks >= weeks);
  const [low, high] = [band[next - 1]!, band[next]!];
  return low.at + ((high.at - low.at) * Math.log(weeks / low.weeks)) / Math.log(high.weeks / low.weeks);
};

export type Zoom = {
  /** One step of a gesture. `whole` is a notch of a wheel: one step of the slider, or a fifth more in the hours. */
  by: (factor: number, at: Point, whole?: boolean) => void;
  /** The fingers let go, or something else begins. */
  end: () => void;
  /** A jump: the picture comes to rest at once, and what still comes of this gesture does nothing. A notch is a new one. */
  drop: () => void;
  active: () => boolean;
};

export type ZoomOptions = {
  /** The view in the picture, or nothing where nothing stretches. `id` tells whether it was exchanged. */
  picture: () => { view: ViewName; id: unknown; stretch?: Stretch } | undefined;
  step: () => ScaleStep | undefined;
  offered: () => readonly ScaleStep[];
  /** The steps of the band and the height they share. Only asked while it is in the picture. */
  band: () => { steps: readonly BandStep[]; room: number };
  /** Opens a step with the day under the pointer in the picture. */
  open: (step: ScaleStep, at: Point) => void;
  /** Lets the band come to rest at one of its own steps. */
  rest: (step: ScaleStep) => void;
  /** Holds back what the calendar reports until the returned function runs, so that one gesture is one step in the history. */
  hold: () => () => void;
  /** The number of weeks changes with the gesture, or nothing once it is over: the slider's face goes along. */
  stretched?: (weeks: number | undefined) => void;
};

type Gesture = {
  id: unknown;
  view: ViewName;
  at: Point;
  /** The size it began with, and the factor since then. */
  size: number;
  factor: number;
  done: boolean;
  /** It ends after this long without a step, but not before a view that it opened stands in the picture. */
  pause: number;
  opening: boolean;
  /** A jump ended it, and it has come to rest already. */
  dropped: boolean;
  release: () => void;
  cancelEnd: () => void;
  cancelFrame?: () => void;
};

/**
 * Two fingers on a trackpad, or Ctrl and the wheel. The place under the pointer keeps still, the picture rests on a step
 * afterwards, and one gesture changes the view at most once: what is left of it does nothing.
 */
export const createZoom = (clock: Clock, options: ZoomOptions): Zoom => {
  let gesture: Gesture | undefined;
  /** A step that the gesture itself opens does not end it. */
  let opening = false;
  const open = (step: ScaleStep, at: Point) => {
    opening = true;
    options.open(step, at);
    opening = false;
  };

  const waitForEnd = (g: Gesture) => {
    if (g.opening) return;
    g.cancelEnd();
    // On a busy page the time can run out while more steps wait. They come before the next frame, so it ends only then.
    g.cancelEnd = clock.after(g.pause, () => {
      g.cancelEnd = clock.frame(end);
    });
  };
  /** Drawing another view can take longer than the pause. The steps of the same movement that come meanwhile must not begin a new one. */
  const opened = (g: Gesture) => {
    g.done = true;
    g.opening = true;
    g.cancelEnd();
    // The next frame can begin before the browser has painted the new view, the one after it cannot.
    g.cancelEnd = clock.frame(() => {
      g.cancelEnd = clock.frame(() => {
        g.opening = false;
        waitForEnd(g);
      });
    });
  };

  /** Goes on to the step beside the ends of this view. */
  const leave = (g: Gesture, by: 1 | -1): boolean => {
    const band = g.view === "weeks" ? options.band().steps : undefined;
    const from = band ? (by < 0 ? band[0] : band.at(-1))?.step : options.step();
    const next = from && stepBeside(from, options.offered(), by);
    if (!next) return false;
    g.done = true;
    open(next, g.at);
    if (gesture === g) opened(g);
    return true;
  };

  const draw = (g: Gesture) => {
    g.cancelFrame?.();
    g.cancelFrame = undefined;
    const picture = options.picture();
    const rule = RULES[g.view];
    if (g.done || !rule || !picture?.stretch || picture.id !== g.id) return;
    const { least, most } = picture.stretch.limits();
    const size = g.size * g.factor;
    if (size > most * rule.in && leave(g, -1)) return;
    if (size < least * rule.out && leave(g, 1)) return;
    const held = clamp(size, least * rule.least, most * rule.most);
    g.factor = held / g.size;
    picture.stretch.to(held);
    if (g.view === "weeks") options.stretched?.(options.band().room / held);
  };

  const comeToRest = (g: Gesture) => {
    const picture = options.picture();
    const rule = RULES[g.view];
    if (g.view === "weeks") options.stretched?.(undefined);
    if (g.done || !rule || !picture?.stretch || picture.id !== g.id) return;
    const { stretch } = picture;
    if (g.view === "weeks") {
      const { steps, room } = options.band();
      const now = options.step();
      // Only notches: each of them has come to rest already.
      if (g.factor === 1 || !now) return;
      const step = restingStep(steps, options.offered(), { room, rowHeight: stretch.size(), factor: g.factor, step: now });
      if (steps.some((other) => other.step === step)) options.rest(step);
      else open(step, g.at);
      return;
    }
    const { least, most } = stretch.limits();
    if (rule.restIn && g.size >= most - 1 && g.factor > rule.restIn && leave(g, -1)) return;
    if (rule.restOut && g.size <= least + 1 && g.factor < rule.restOut && leave(g, 1)) return;
    stretch.rest();
  };

  const end = () => {
    const g = gesture;
    if (!g || opening) return;
    g.cancelEnd();
    gesture = undefined;
    if (g.dropped) return;
    if (g.cancelFrame) draw(g);
    comeToRest(g);
    g.release();
  };
  const drop = () => {
    const g = gesture;
    if (!g || opening || g.dropped) return;
    end();
    // It stays until its steps pause, so that they do not begin a new one.
    gesture = { ...g, pause: PAUSE, dropped: true, cancelEnd: () => {} };
    if (g.opening) opened(gesture);
    else waitForEnd(gesture);
  };

  return {
    by(factor, at, whole = false) {
      const picture = options.picture();
      if (gesture?.dropped) {
        if (!whole) return waitForEnd(gesture);
        end();
      }
      if (!gesture) {
        if (!picture?.stretch || !RULES[picture.view]) return;
        picture.stretch.hold(at);
        gesture = {
          id: picture.id,
          view: picture.view,
          at,
          size: picture.stretch.size(),
          factor: 1,
          done: false,
          pause: PAUSE,
          opening: false,
          dropped: false,
          release: options.hold(),
          cancelEnd: () => {},
        };
      }
      const g = gesture;
      g.pause = whole ? PAUSE_NOTCH : PAUSE;
      waitForEnd(g);
      if (g.done || !picture?.stretch) return;
      if (whole) {
        const { least, most } = picture.stretch.limits();
        const size = picture.stretch.size();
        if (g.view !== "hours" || (factor > 1 ? size >= most : size <= least)) {
          const now = options.step();
          const next = now && stepBeside(now, options.offered(), factor > 1 ? -1 : 1);
          if (!next) return;
          open(next, at);
          if (options.picture()?.id !== g.id) opened(g);
          return;
        }
      }
      g.factor *= factor;
      g.cancelFrame ??= clock.frame(() => {
        if (gesture === g) draw(g);
      });
    },
    end,
    drop,
    active: () => gesture !== undefined,
  };
};
