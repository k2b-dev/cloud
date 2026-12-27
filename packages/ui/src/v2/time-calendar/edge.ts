import { clamp } from "./days";

/** Something is held near an edge, and the picture goes on in that direction week for week, page for page. */
export type EdgeSteps = {
  /** Call it in every frame with the direction the pointer pulls, 0 for none. True when the next step is due. */
  due: (direction: -1 | 0 | 1, time: number) => boolean;
};

/** Weeks of the band: a moment before the first, so that nobody rolls by accident, and faster from the fifth on. */
export const WEEK_PACE = [430, 380, 380, 380, 210] as const;
/** Pages of day and week. */
export const PAGE_PACE = [800] as const;

export const createEdgeSteps = (pace: readonly number[]): EdgeSteps => {
  let direction = 0;
  let since = 0;
  let steps = 0;
  return {
    due(next, time) {
      if (next !== direction) {
        direction = next;
        since = time;
        steps = 0;
        return false;
      }
      if (!next || time - since <= pace[Math.min(steps, pace.length - 1)]!) return false;
      since = time;
      steps++;
      return true;
    },
  };
};

/** Which end of a stretch a pointer is close to: -1 before it, 1 after it. */
export const edgeOf = (at: number, start: number, end: number, reach: number): -1 | 0 | 1 =>
  at < start + reach ? -1 : at > end - reach ? 1 : 0;

/** Px to scroll through the hours in this frame, the faster the closer to the edge. `ms` is the time since the last one. */
export const edgeScroll = (at: number, start: number, end: number, ms: number, reach = 34): number => {
  const before = start + reach - at;
  const after = at - (end - reach);
  const pull = before > 0 ? -Math.min(before, 60) : after > 0 ? Math.min(after, 60) : 0;
  return (pull * clamp(ms, 0, 40)) / 75;
};
