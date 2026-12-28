import type { Point } from "./zoom";

type Pinch = { by: (factor: number, at: Point) => unknown; end: () => void };
/** `drop`: what the two fingers still do counts for nothing until they lift. */
type Fingers = { drop: () => void; dispose: () => void };

const spanOf = ([a, b]: TouchList) => ({
  distance: Math.max(1, Math.hypot(a!.clientX - b!.clientX, a!.clientY - b!.clientY)),
  at: { x: (a!.clientX + b!.clientX) / 2, y: (a!.clientY + b!.clientY) / 2 },
});

/**
 * Two fingers on the hours stretch them. Safari tells of that by itself (`gesturechange`), and other browsers only say where
 * the fingers are.
 */
export const watchFingers = (area: HTMLElement, pinch: Pinch): Fingers => {
  if ("GestureEvent" in window) return { drop: () => {}, dispose: () => {} };
  let stop: AbortController | undefined;
  let dropped = false;
  const end = () => {
    if (!stop) return;
    stop.abort();
    stop = undefined;
    pinch.end();
  };
  const start = (event: TouchEvent) => {
    end();
    const targets = [...event.touches].map(({ target }) => target);
    if (targets.length !== 2 || !targets.every((one) => one instanceof Element && one.closest(".k2-tcal-hours"))) return;
    let { distance } = spanOf(event.touches);
    dropped = false;
    stop = new AbortController();
    const move = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      if (event.cancelable) event.preventDefault();
      const now = spanOf(event.touches);
      if (dropped || now.distance === distance) return;
      pinch.by(now.distance / distance, now.at);
      distance = now.distance;
    };
    // On what they touch, because that can leave the page with its view, and then nothing around it hears of them.
    for (const target of new Set(targets)) {
      for (const [type, run] of [
        ["touchmove", move],
        ["touchend", end],
        ["touchcancel", end],
      ] as const)
        target.addEventListener(type, run as (event: Event) => void, { passive: false, signal: stop.signal });
    }
  };
  area.addEventListener("touchstart", start, { passive: true });
  return {
    drop: () => {
      dropped = true;
    },
    dispose() {
      stop?.abort();
      area.removeEventListener("touchstart", start);
    },
  };
};
