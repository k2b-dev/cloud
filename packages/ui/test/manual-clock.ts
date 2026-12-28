import type { Clock } from "../src/v2/time-calendar/clock";

export type ManualClock = Clock & {
  run: (ms: number) => void;
  /** The page is busy for so long: nothing runs, and what became due meanwhile follows with the next `run`. */
  hang: (ms: number) => void;
  /** The computer sleeps: only the time of day goes on, no timer and no frame. */
  sleep: (ms: number) => void;
  /** Someone sets the clock of the device forward, or back with a number below zero. */
  set: (ms: number) => void;
};

/**
 * A clock that only runs when a test says so. Frames come every 16 ms, as on a screen that keeps up. With `countsSleep` its
 * `now` goes on while the computer sleeps, as in the browsers of Windows.
 */
export const manualClock = ({ countsSleep = false } = {}): ManualClock => {
  let now = 0;
  let next = 0;
  /** What sleep and setting it put the time of day ahead of `now`, and how long it slept in all. */
  let ahead = 0;
  let slept = 0;
  const waiting = new Map<number, { at: number; run: (time: number) => void }>();
  const add = (at: number, run: (time: number) => void) => {
    const id = next++;
    waiting.set(id, { at, run });
    return () => void waiting.delete(id);
  };
  return {
    countsSleep,
    now: () => (countsSleep ? now + slept : now),
    wall: () => now + ahead,
    sleep: (ms) => {
      slept += ms;
      ahead += ms;
    },
    set: (ms) => {
      ahead += ms;
    },
    frame: (run) => add((Math.floor(now / 16) + 1) * 16, run),
    after: (ms, run) => add(now + ms, () => run()),
    hang(ms) {
      now += ms;
    },
    run(ms) {
      const end = now + ms;
      for (;;) {
        const [due] = [...waiting].filter(([, { at }]) => at <= end).sort(([a, one], [b, two]) => one.at - two.at || a - b);
        if (!due) break;
        const [id, { at, run }] = due;
        waiting.delete(id);
        now = Math.max(now, at);
        run(now);
      }
      now = end;
    },
  };
};
