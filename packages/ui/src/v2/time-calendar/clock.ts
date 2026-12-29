/** Where gestures and motion get their time from, so that a test can play them step by step. Each call returns its cancel. */
export type Clock = {
  now: () => number;
  /** Whether `now` goes on while the computer sleeps. Browsers do that on Windows only, although the standard asks for it. */
  countsSleep?: boolean;
  /** The time of day of the device in ms. It goes on while the computer sleeps, and jumps when someone sets the clock. */
  wall: () => number;
  frame: (run: (time: number) => void) => () => void;
  after: (ms: number, run: () => void) => () => void;
};

export const browserClock: Clock = {
  now: () => performance.now(),
  countsSleep: globalThis.navigator?.userAgent.includes("Windows"),
  wall: () => Date.now(),
  frame: (run) => {
    const id = requestAnimationFrame(run);
    return () => cancelAnimationFrame(id);
  },
  after: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

/**
 * Counts the ms that really passed, also asleep and with a clock of the device that someone sets. `anew` begins a count of
 * its own.
 *
 * `now` cannot be set, so it counts, and what it misses is sleep: so far the time of day has run ahead of it. Someone who
 * sets the clock forward looks the same, and one that was set back hides as much sleep. So the count can be wrong while the
 * clock of the device is, but it never stands still, and it is right again as soon as that clock is.
 */
export const createPassed = (clock: Clock): ((anew?: boolean) => number) => {
  const [now, wall] = [clock.now(), clock.wall()];
  /** The sleep in the counts before this one, and how far the time of day was ahead when this one began. */
  let [slept, before] = [0, 0];
  return (anew = false) => {
    const way = clock.now() - now;
    const ahead = clock.countsSleep ? 0 : Math.max(0, clock.wall() - wall - way);
    const asleep = Math.max(0, ahead - before);
    if (anew) [slept, before] = [slept + asleep, ahead];
    return way + slept + (anew ? 0 : asleep);
  };
};

const TICK = 20;
/**
 * Runs once the page has been at work for `ms`. Time in which it hung does not count: what happened then reaches the page only
 * afterwards, and a browser joins all of it into one event with the time of the last. So the times of events cannot tell a rest
 * from a page that hung, and only a rest that the page has lived through is one.
 */
export const afterAwake = (clock: Clock, ms: number, run: () => void): (() => void) => {
  let left = ms;
  let cancel = () => {};
  const tick = () => {
    const from = clock.now();
    cancel = clock.after(Math.min(TICK, left), () => {
      const took = clock.now() - from;
      if (took <= 2 * TICK) left -= took;
      if (left > 0) tick();
      else run();
    });
  };
  tick();
  return () => cancel();
};
