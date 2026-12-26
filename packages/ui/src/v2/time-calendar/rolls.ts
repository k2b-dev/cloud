import type { Clock } from "./clock";

/** A movement this long after the last one is a new one, and only one that begins this long after a window opened closes it. */
const PAUSE = 250;

export type Rolls = {
  /**
   * Every view calls it whenever its picture moves, also in the middle of a glide of its own: rolling, swiping, snapping.
   * It closes the small windows that a new movement has to close.
   */
  rolled: () => void;
  /**
   * A small window opened that rolling closes, such as a card, a list or a menu. One that opens while the picture still
   * rolls goes along until everything stands. Call what it returns once the window is gone.
   */
  closeOnRoll: (close: () => void) => () => void;
};

/** The one place that knows when rolling closes a small window. */
export const createRolls = (clock: Clock): Rolls => {
  let began = Number.NEGATIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  const open = new Set<{ opened: number; close: () => void }>();
  return {
    rolled() {
      const now = clock.now();
      if (now - last > PAUSE) began = now;
      last = now;
      for (const shown of [...open]) {
        if (began - shown.opened <= PAUSE) continue;
        open.delete(shown);
        shown.close();
      }
    },
    closeOnRoll(close) {
      const shown = { opened: clock.now(), close };
      open.add(shown);
      return () => void open.delete(shown);
    },
  };
};
