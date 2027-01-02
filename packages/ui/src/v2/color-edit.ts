/** What a `ColorInput` holds, and how a change in its picker becomes one change to save and one step to undo. */

/**
 * What makes a colour a gradient: it goes from the colour itself to `to` (written as `value` is) in the direction `angle`,
 * in whole degrees from 0 to 359 as CSS counts them: 0 is up, 90 to the right, 180 down.
 */
export type ColorGradient = { to: string; angle: number };

/** A colour (`#rrggbb`, `#rrggbbaa` below 100 %, "" for none), and what makes it a gradient. */
export type ColorFill = { color: string; gradient?: ColorGradient };

const gradientKey = ({ gradient }: ColorFill) => `${gradient?.to} ${gradient?.angle}`;
const keyOf = (fill: ColorFill) => `${fill.color} ${gradientKey(fill)}`;
export const sameFill = (a: ColorFill, b: ColorFill) => keyOf(a) === keyOf(b);

/** How long something the caller was told counts as on its way back, and may come back once more. */
const ANSWER_MS = 2000;

/** What a caller was told of one kind, and which of it can still come back as its answer. */
const createTold = () => {
  const told = new Map<string, { at: number; answered?: boolean }>();
  const past = (one: { at: number; answered?: boolean }) => one.answered && performance.now() - one.at >= ANSWER_MS;
  return {
    add: (key: string) => {
      for (const [old, one] of told) if (past(one)) told.delete(old);
      // the last one stands last
      told.delete(key);
      told.set(key, { at: performance.now() });
    },
    /** Whether a value that arrives is an answer. It answers what was told before it too: a caller may leave steps out. */
    answer: (key: string): boolean => {
      const found = told.get(key);
      if (!found || past(found)) return false;
      for (const one of told.values()) {
        one.answered = true;
        if (one === found) break;
      }
      return true;
    },
  };
};

/**
 * What the caller was told, and what it makes of it. It may take a colour at once, a moment later (after a request, say),
 * or keep its own. So a value that arrives is an answer, maybe to an earlier change than the one that runs, or it comes
 * from elsewhere.
 */
export const createAnswers = (start: ColorFill) => {
  // a caller may pass back the colour and the gradient one after the other, so each is known by itself
  const colors = createTold();
  const gradients = createTold();
  let seen = start;
  let waiting: { fill: ColorFill; at: number } | undefined;
  return {
    /** To be called right before the caller hears of `fill`, with what of it the caller is told. */
    tell: (fill: ColorFill, parts: { color: boolean; gradient: boolean }) => {
      if (parts.color) colors.add(fill.color);
      if (parts.gradient) gradients.add(gradientKey(fill));
      waiting = { fill, at: performance.now() };
    },
    /** Hears each new value of the caller, and says whether it comes from elsewhere. */
    hear: (fill: ColorFill): boolean => {
      const color = fill.color === seen.color || colors.answer(fill.color);
      const gradient = gradientKey(fill) === gradientKey(seen) || gradients.answer(gradientKey(fill));
      const elsewhere = !color || !gradient;
      seen = fill;
      if (elsewhere || (waiting && sameFill(waiting.fill, fill))) waiting = undefined;
      return elsewhere;
    },
    /** What the caller was told last and has not passed back yet. */
    coming: (): ColorFill | undefined => (waiting && performance.now() - waiting.at < ANSWER_MS ? waiting.fill : undefined),
  };
};

/** One change from its begin to its end: a drag, a key that is held, a number typed. */
type Change = {
  by: string;
  /** The value of the caller at the begin. */
  start: ColorFill;
  /** What taking it back returns to: the colour before it, also one the caller has yet to take, or what came meanwhile. */
  before: ColorFill;
  last: ColorFill;
  /** `last` came from elsewhere, and nobody moved since. */
  given?: boolean;
  asked: Set<string>;
  stop?: () => void;
};

/**
 * Every step of a change shows at once; only its end is saved, and only when something is different then. A new change ends
 * the one before, so none is lost.
 */
export const createColorEdit = (options: {
  /** The value of the caller. */
  value: () => ColorFill;
  /** What it was told last and has not taken yet. */
  coming: () => ColorFill | undefined;
  change: (fill: ColorFill) => void;
  save: (fill: ColorFill) => void;
}) => {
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
    // back where it began is no change, unless another colour came or was saved meanwhile
    if (ended?.asked.size && !(sameFill(ended.start, ended.last) && sameFill(ended.before, ended.last))) options.save(ended.last);
  };
  const begin = (by: string) => {
    finish();
    const last = now();
    running = { by, start: options.value(), before: last, last, asked: new Set() };
  };
  /** The colour as the person set it last, or what came from elsewhere since. */
  const now = (): ColorFill => running?.last ?? options.coming() ?? options.value();
  const set = (fill: ColorFill) => {
    if (!running) return;
    const { asked, given, start, last } = running;
    // a first step is one unless the caller has this colour and was told no other: one it did not take can be asked for again
    if (sameFill(last, fill) && (asked.size || given || sameFill(start, fill))) return;
    running.last = fill;
    running.given = false;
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
      if (ended?.asked.size && !sameFill(ended.before, ended.last)) options.change(ended.before);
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
     * Hears each value of the caller, and says whether the picker shows it. Not what the caller makes of a step or of an
     * earlier change: the handles stay with the person. A value from elsewhere counts at once: the change goes on from it,
     * and returns to it. Until somebody moves, the picker follows the caller then.
     */
    arrived: (fill: ColorFill, elsewhere: boolean): boolean => {
      if (!running) return true;
      if (telling || !(elsewhere || running.given)) return false;
      if (elsewhere) running.before = fill;
      running.last = fill;
      running.given = true;
      return true;
    },
  };
};

export type ColorEdit = ReturnType<typeof createColorEdit>;
