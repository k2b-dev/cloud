import type { Clock } from "./clock";

/**
 * A picture that rolls again after resting for longer than this closes what lies on it. It is that long because a browser can
 * hang in the middle of a movement, and nobody can tell that from a rest. A person who begins anew is told by `begins`.
 */
const PAUSE = 1000;

export type Rolls = {
  /**
   * Every view calls it whenever its picture moves, also in the middle of a glide of its own: rolling, swiping, snapping.
   * It closes the small windows that a new movement has to close. `since` is when someone set the picture in motion: a busy
   * page may show the first of it only much later, and a window that opened in between still opened while it rolled.
   */
  rolled: (since?: number) => void;
  /**
   * A person begins to turn the wheel or to move on the trackpad after a pause. What is open by then closes as soon as the
   * picture rolls, however short its rest was.
   */
  begins: () => void;
  /** The application shows another place: what is open belonged to the one before and closes, however early that comes. */
  leaves: () => void;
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
  type Shown = { opened: number; close: () => void };
  const open = new Set<Shown>();
  /** Those that were open when a person began anew. */
  const over = new Set<Shown>();
  const forget = (shown: Shown) => {
    open.delete(shown);
    over.delete(shown);
  };
  const closeThose = (isOver: (shown: Shown) => boolean) => {
    for (const shown of [...open].filter(isOver)) {
      forget(shown);
      shown.close();
    }
  };
  return {
    rolled(since = clock.now()) {
      const now = clock.now();
      if (now - last > PAUSE) began = since;
      last = now;
      closeThose((shown) => over.has(shown) || began - shown.opened > PAUSE);
    },
    begins() {
      for (const shown of open) over.add(shown);
    },
    leaves: () => closeThose(() => true),
    closeOnRoll(close) {
      const shown = { opened: clock.now(), close };
      open.add(shown);
      return () => forget(shown);
    },
  };
};
