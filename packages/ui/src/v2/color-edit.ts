/** What a `ColorInput` holds, and how a change in its picker becomes one change to save and one step to undo. */

/**
 * What makes a colour a gradient: it goes from the colour itself to `to` (written as `value` is) in the direction `angle`,
 * in whole degrees from 0 to 359 as CSS counts them: 0 is up, 90 to the right, 180 down.
 */
export type ColorGradient = { to: string; angle: number };

/** A colour (`#rrggbb`, `#rrggbbaa` below 100 %, "" for none), and what makes it a gradient. */
export type ColorFill = { color: string; gradient?: ColorGradient };

const keyOf = ({ color, gradient }: ColorFill) => `${color} ${gradient?.to} ${gradient?.angle}`;
export const sameFill = (a: ColorFill, b: ColorFill) => keyOf(a) === keyOf(b);

/** One change from its begin to its end: a drag, a key that is held, a number typed. */
type Change = {
  by: string;
  /** What it began with: a change that ends there is none. */
  start: ColorFill;
  /** What taking it back returns to: the start, or what came from elsewhere meanwhile. */
  before: ColorFill;
  last: ColorFill;
  asked: Set<string>;
  stop?: () => void;
};

/**
 * Every step of a change shows at once; only its end is saved, and only when something is different then. A new change ends
 * the one before, so none is lost.
 */
export const createColorEdit = (options: { now: () => ColorFill; change: (fill: ColorFill) => void; save: (fill: ColorFill) => void }) => {
  let running: Change | undefined;
  /** The caller hears a step right now. */
  let telling = false;
  const end = () => {
    const ended = running;
    running = undefined;
    ended?.stop?.();
    return ended;
  };
  const finish = () => {
    const ended = end();
    if (ended?.asked.size && !sameFill(ended.start, ended.last)) options.save(ended.last);
  };
  const begin = (by: string) => {
    finish();
    const now = options.now();
    running = { by, start: now, before: now, last: now, asked: new Set() };
  };
  /** The colour as the person sees it: while a change runs the one asked for last, or what came from elsewhere since. */
  const now = () => running?.last ?? options.now();
  const set = (fill: ColorFill) => {
    if (!running || sameFill(running.last, fill)) return;
    running.last = fill;
    running.asked.add(keyOf(fill));
    telling = true;
    try {
      options.change(fill);
    } finally {
      telling = false;
    }
  };
  return {
    now,
    set,
    begin,
    finish,
    /** What stops following the pointer when something else ends the drag. */
    follows: (stop: () => void) => {
      if (running) running.stop = stop;
    },
    /** Takes the change back: everything is as before, and nothing is saved. */
    cancel: () => {
      const ended = end();
      if (ended && !sameFill(ended.before, ended.last)) options.change(ended.before);
    },
    /** A step with a key: the keys that follow while one is held belong to the same change. */
    step: (by: string, fill: ColorFill) => {
      if (running?.by !== by) begin(by);
      set(fill);
    },
    /** A change that is whole at once. */
    once: (fill: ColorFill) => {
      begin("once");
      set(fill);
      finish();
    },
    running: () => running?.by,
    /**
     * Hears each value of the caller, and says whether the picker shows it. Not what the caller makes of a step: the handles
     * stay with the person. A value from elsewhere counts at once: the change goes on from it, and returns to it.
     */
    arrived: (fill: ColorFill): boolean => {
      if (!running) return true;
      if (telling || running.asked.has(keyOf(fill))) return false;
      running.before = fill;
      running.last = fill;
      return true;
    },
  };
};

export type ColorEdit = ReturnType<typeof createColorEdit>;
