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

/** Both clocks of a device differ by less than this between two looks, unless it slept or someone set the time of day. */
const APART = 1000;

/**
 * Counts the ms that really passed, also asleep and with a clock of the device that someone sets. Each call looks at the
 * clocks again, and `anew` begins a count of its own, from which nothing is taken back.
 *
 * `now` cannot be set, so it counts, and what it misses is sleep. Where `now` stands still in sleep, a clock that is set
 * forward looks the same as sleep and counts as well: sleep is common, and a calendar that is hours late afterwards is
 * worse. It is taken back when the clock is put right again.
 */
export const createPassed = (clock: Clock): ((anew?: boolean) => number) => {
  let [now, wall] = [clock.now(), clock.wall()];
  let passed = 0;
  let asleep = 0;
  return (anew = false) => {
    const [way, wayOnWall] = [clock.now() - now, clock.wall() - wall];
    now += way;
    wall += wayOnWall;
    passed += way;
    const missed = clock.countsSleep ? 0 : wayOnWall - way;
    const wasSet = missed < -APART && Math.abs(asleep + missed) < APART;
    if (missed > APART || wasSet) {
      passed += missed;
      asleep = wasSet ? 0 : missed;
    }
    if (anew) asleep = 0;
    return passed;
  };
};
