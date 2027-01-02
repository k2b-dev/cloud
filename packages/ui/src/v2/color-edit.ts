/** What a `ColorInput` holds, and how a change in its picker becomes one change to save and one step to undo. */

/**
 * What makes a colour a gradient: it goes from the colour itself to `to` (written as `value` is) in the direction `angle`,
 * in whole degrees from 0 to 359 as CSS counts them: 0 is up, 90 to the right, 180 down.
 */
export type ColorGradient = { to: string; angle: number };

/** A colour (`#rrggbb`, `#rrggbbaa` below 100 %, "" for none), and what makes it a gradient. */
export type ColorFill = { color: string; gradient?: ColorGradient };

/** Something about each of the two things an application holds. */
export type FillParts = { color: boolean; gradient: boolean };

const gradientKey = ({ gradient }: ColorFill) => `${gradient?.to} ${gradient?.angle}`;
/** What of `fill` at least one of the others has otherwise. */
export const differing = (fill: ColorFill, ...others: ColorFill[]): FillParts => ({
  color: others.some(({ color }) => color !== fill.color),
  gradient: others.some((other) => gradientKey(other) !== gradientKey(fill)),
});
export const sameFill = (a: ColorFill, b: ColorFill) => a.color === b.color && gradientKey(a) === gradientKey(b);

/** What a person does from its begin to its end: a drag, a key that is held, a field that is open. */
type Action = {
  by: string;
  start: ColorFill;
  /** The application has heard a step. */
  told?: boolean;
  /** The application passed another colour meanwhile. */
  passed?: boolean;
  stop?: () => void;
};

/**
 * There is one current colour: it shows, every action starts from it, and it is what gets saved. During an action it is the
 * person's, and what the application passes waits. After that it stays the person's until the application passes a new
 * value or a short time is over; then it is the application's.
 */
export const createColorEdit = (options: {
  /** The value of the application. */
  value: () => ColorFill;
  /** The colour of the person, while that is the current one. */
  own: () => ColorFill | undefined;
  setOwn: (fill: ColorFill | undefined) => void;
  /** Tells the application the parts of a colour. */
  change: (fill: ColorFill, parts: FillParts) => void;
  save: (fill: ColorFill) => void;
  /** Runs `over` after the short time, unless what it returns is called before. */
  wait: (over: () => void) => () => void;
}) => {
  let action: Action | undefined;
  let stopWaiting: (() => void) | undefined;
  const now = (): ColorFill => options.own() ?? options.value();
  const show = (own?: ColorFill) => {
    stopWaiting?.();
    stopWaiting = undefined;
    options.setOwn(own);
  };
  const keep = (fill: ColorFill) => {
    show(fill);
    stopWaiting = options.wait(() => show());
  };
  const tell = (fill: ColorFill, ...others: ColorFill[]) => {
    const parts = differing(fill, ...others);
    if (parts.color || parts.gradient) options.change(fill, parts);
  };
  const close = () => {
    const closed = action;
    action = undefined;
    closed?.stop?.();
    return closed;
  };
  /** The end of an action saves once, unless it is back where it began and nothing else came meanwhile. */
  const finish = () => {
    const ended = close();
    if (!ended) return;
    if (!ended.told) return show();
    const last = now();
    keep(last);
    if (!ended.passed && sameFill(last, ended.start)) return;
    // the application ends with what is saved, also where it took another colour after the last step
    if (ended.passed) tell(last, options.value());
    options.save(last);
  };
  const press = (by: string) => {
    finish();
    const start = now();
    action = { by, start };
    show(start);
  };
  const move = (fill: ColorFill) => {
    const last = now();
    if (!action || sameFill(last, fill)) return;
    action.told = true;
    show(fill);
    tell(fill, last);
  };
  /** A step with a key: the keys that follow while one is held belong to the same action. A field that is open goes on. */
  const step = (by: string, fill: ColorFill) => {
    if (action?.by === "field") action.by = by;
    else if (action?.by !== by) press(by);
    move(fill);
  };
  return {
    now,
    press,
    move,
    finish,
    step,
    /** An action that is whole at once. */
    once: (fill: ColorFill) => {
      step("once", fill);
      finish();
    },
    /** Takes the action back: its first colour is the current one again, and nothing is saved. */
    escape: () => {
      const ended = close();
      if (!ended) return;
      if (!ended.told) return show();
      const last = now();
      keep(ended.start);
      tell(ended.start, last, ended.passed ? options.value() : last);
    },
    /** A colour chosen beside the picker, before the application hears of it. */
    took: (fill: ColorFill) => {
      if (action?.told) finish();
      close();
      keep(fill);
    },
    /** What stops following the pointer when something else ends the drag. */
    follows: (stop: () => void) => {
      if (action) action.stop = stop;
    },
    /** Somebody types in a field: nothing is told yet, and what the application passes waits. */
    open: () => {
      if (action?.by !== "field") press("field");
    },
    /** The field is done, whether its text became the colour or not. */
    shut: () => {
      if (action?.by === "field") finish();
    },
    /** A key went up, or its handle lost the focus: the end of its steps. */
    letGo: () => {
      if (action?.by !== "field" && action?.by !== "drag") finish();
    },
    /** The application passed a new value. */
    arrived: (fill: ColorFill) => {
      if (!action) show();
      else if (!sameFill(fill, now())) action.passed = true;
    },
  };
};

export type ColorEdit = ReturnType<typeof createColorEdit>;
