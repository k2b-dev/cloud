type Moves = {
  move: (dx: number, dy: number, event: PointerEvent) => void;
  end: () => void;
  cancel: () => void;
  /** A press without a drag. With it, a hand that is not quite still makes no drag. */
  click?: () => void;
};
/** So far the pointer may move in a click, in pixels. */
const still = 5;

/** One drag with a mouse, a pen or a finger, from the press to the release. It returns the handler for `onPointerDown`. */
export const drag = (begin: (event: PointerEvent) => Moves) => (event: PointerEvent & { currentTarget: HTMLElement }) => {
  if (event.button !== 0 || !event.isPrimary) return;
  const element = event.currentTarget;
  const { clientX, clientY, pointerId } = event;
  const moves = begin(event);
  let moved = false;
  element.setPointerCapture(pointerId);
  const stop = new AbortController();
  const { signal } = stop;
  const on = (type: "pointermove" | "pointerup" | "pointercancel", handler: (event: PointerEvent) => void) =>
    element.addEventListener(type, (event: PointerEvent) => event.pointerId === pointerId && handler(event), { signal });
  const end = (kept: boolean) => {
    stop.abort();
    if (kept && moved) moves.end();
    // A press that waits for a click has changed nothing yet. Text that a person writes beside it stays.
    else if (moved || !moves.click) moves.cancel();
    if (kept && !moved) moves.click?.();
  };
  on("pointermove", (event) => {
    const [dx, dy] = [event.clientX - clientX, event.clientY - clientY];
    moved ||= !moves.click || Math.hypot(dx, dy) > still;
    if (moved) moves.move(dx, dy, event);
  });
  on("pointerup", () => end(true));
  on("pointercancel", () => end(false));
  element.addEventListener("lostpointercapture", () => end(false), { signal });
  // A second finger means the photo below.
  window.addEventListener("pointerdown", (event) => event.pointerId !== pointerId && end(false), { signal, capture: true });
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      end(false);
    },
    { signal, capture: true },
  );
};
