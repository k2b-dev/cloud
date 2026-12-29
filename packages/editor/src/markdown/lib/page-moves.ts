/** A wheel, a finger that let go or a scroll key sends its next scroll within this time. */
const STILL_MS = 150;
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);

type PageMoves = {
  /** The person scrolls, drags or touches the page right now, or did a moment ago: nobody else may move it. */
  moving: () => boolean;
  /** Call this right after the page scrolled by itself or jumped, so that it does not count as the person's own move. */
  placed: () => void;
  /** Nobody has moved the page since it scrolled by itself. */
  still: () => boolean;
};
const watched = new WeakMap<HTMLElement, PageMoves>();

/** Tells the person's own scrolls, drags and touches on `scroller` from those of the page. One watch serves all who ask. */
export const pageMoves = (scroller: HTMLElement): PageMoves => {
  const known = watched.get(scroller);
  if (known) return known;
  let held = false;
  let touched = false;
  let last = Number.NEGATIVE_INFINITY;
  let own: number | null = null;
  const still = () => own !== null && Math.abs(scroller.scrollTop - own) <= 1;
  const now = () => {
    last = performance.now();
  };
  const moving = () => held || touched || performance.now() - last < STILL_MS;
  const hold = () => {
    held = true;
    const over = new AbortController();
    const release = () => {
      held = false;
      over.abort();
    };
    // The mouse may be let go outside the scroller, and after a scrollbar only its next move tells.
    const options = { capture: true, passive: true, signal: over.signal };
    for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, release, options);
    window.addEventListener("pointermove", ({ buttons }) => buttons === 0 && release(), options);
  };
  scroller.addEventListener("pointerdown", hold, { capture: true, passive: true });
  scroller.addEventListener("wheel", now, { capture: true, passive: true });
  // A finger that scrolls ends its pointer; its touch goes on.
  for (const type of ["touchstart", "touchend", "touchcancel"] as const)
    scroller.addEventListener(
      type,
      ({ touches }) => {
        touched = touches.length > 0;
        now();
      },
      { capture: true, passive: true },
    );
  scroller.addEventListener(
    "keydown",
    ({ key, target }) => {
      if (SCROLL_KEYS.has(key) && !(target as HTMLElement).isContentEditable) now();
    },
    { capture: true, passive: true },
  );
  // A scroll goes on with what began it. One that nothing began is a jump, such as to a heading.
  scroller.addEventListener("scroll", () => !still() && moving() && now(), { passive: true });
  const moves: PageMoves = {
    moving,
    placed: () => {
      own = scroller.scrollTop;
      // The tap or the key that asked for a jump is over with it.
      last = Number.NEGATIVE_INFINITY;
    },
    still,
  };
  watched.set(scroller, moves);
  return moves;
};
