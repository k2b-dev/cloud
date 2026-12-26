/** Where gestures and motion get their time from, so that a test can play them step by step. Each call returns its cancel. */
export type Clock = {
  now: () => number;
  frame: (run: (time: number) => void) => () => void;
  after: (ms: number, run: () => void) => () => void;
};

export const browserClock: Clock = {
  now: () => performance.now(),
  frame: (run) => {
    const id = requestAnimationFrame(run);
    return () => cancelAnimationFrame(id);
  },
  after: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};
