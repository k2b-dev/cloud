import type { Clock } from "./clock";
import type { Times } from "./target";
import type { Point } from "./zoom";

/** A hand that goes further than this between pressing and letting go pulls, and that is no click. */
const WAY = 4;

/**
 * A double click on free time. What lay there when it was pressed counts: until the button is let go, the picture can roll
 * on and new data can put something else below the pointer. The browser then sends its double click to another element or
 * not at all, so letting go counts as well, and only once.
 */
export const watchDoubleClicks = (
  area: HTMLElement,
  clock: Clock,
  timesAt: (target: EventTarget | null, at: Point) => Times | undefined,
  open: (times: Times) => void,
): (() => void) => {
  let last: { at: Point; count: number; times?: Times } | undefined;
  let cancel = () => {};
  const isNear = ({ clientX, clientY }: MouseEvent) => !!last && Math.hypot(clientX - last.at.x, clientY - last.at.y) < WAY;
  const down = (event: MouseEvent) => {
    cancel();
    const at = { x: event.clientX, y: event.clientY };
    const times = event.button === 0 ? timesAt(event.target, at) : undefined;
    // Both presses mean free time. The first on an event opened its card.
    last = { at, count: event.detail, times: event.detail === 2 && !last?.times ? undefined : times };
  };
  // Pulled away and back again it is still a pull, which draws something or was put back.
  const pulled = (event: MouseEvent) => {
    if (last?.times && event.buttons & 1 && !isNear(event)) last = { ...last, times: undefined };
  };
  const finish = () => {
    cancel();
    const times = last?.times;
    last = undefined;
    if (times) open(times);
  };
  const up = (event: MouseEvent) => {
    if (last?.count === 2 && isNear(event)) cancel = clock.after(0, finish);
  };
  const double = (event: MouseEvent) => {
    if (last?.count === 2) return isNear(event) ? finish() : undefined;
    // A browser that does not count the taps of a finger.
    const times = timesAt(event.target, { x: event.clientX, y: event.clientY });
    if (times) open(times);
  };
  area.addEventListener("mousedown", down);
  document.addEventListener("mousemove", pulled, { passive: true });
  document.addEventListener("mouseup", up);
  area.addEventListener("dblclick", double);
  return () => {
    cancel();
    area.removeEventListener("mousedown", down);
    document.removeEventListener("mousemove", pulled);
    document.removeEventListener("mouseup", up);
    area.removeEventListener("dblclick", double);
  };
};
