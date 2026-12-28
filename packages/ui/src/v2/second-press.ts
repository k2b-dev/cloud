/**
 * How long a press in the place of the row just taken still means that row. A double click lasts up to 500 ms (the
 * default of Windows, the longest of the common systems), and nobody reads a row that just came and presses it sooner.
 * It counts only in that place: a press on any other row is never held back.
 */
const AGAIN_MS = 500;

type Press = { row?: HTMLElement; box?: DOMRect; late: boolean; moved?: boolean };

const rowOf = ({ target }: Event) => (target instanceof Element && target.closest<HTMLElement>('[role="option"]')) || undefined;
const inside = (box: DOMRect | undefined, { clientX, clientY }: MouseEvent) =>
  !!box && clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom;

/**
 * The presses on a list that a choice changes. The pointer rests while other rows come, so the second press of a double
 * click, or the next Enter, would take one of them, which nobody chose. What a person saw when they pressed down counts.
 */
export const watchPresses = () => {
  let down: Press | undefined;
  let taken: Press | undefined;
  /** The place of the row that changed the list, and since when the rows of now stand there. */
  let last: { box?: DOMRect; since: number } | undefined;
  /** Where the pointer rests on the list. */
  let rest: { x: number; y: number } | undefined;
  const press = (event: PointerEvent) => {
    rest = { x: event.clientX, y: event.clientY };
    const row = rowOf(event);
    const late = !!last && inside(last.box, event) && performance.now() - last.since < AGAIN_MS;
    down = { row, box: row?.getBoundingClientRect(), late };
  };
  const cancel = () => {
    down = undefined;
  };
  // When other rows come, the browser sends a move to the row that is now under the resting pointer. That would mark it,
  // and the next Enter would take it, unasked. Rows that the person scrolls there may be marked.
  const move = (event: PointerEvent) => {
    const rests = rest?.x === event.clientX && rest.y === event.clientY;
    rest = { x: event.clientX, y: event.clientY };
    if (rests) event.stopPropagation();
  };
  const wheel = () => {
    rest = undefined;
  };
  const take = (pressed: Press) => {
    last = undefined;
    taken = pressed;
  };
  // Other rows came during the press. Let go in the same place, it still means the row it began on. A mouse says so with
  // `pointerup`, as a row that moved gets no click; a finger's `pointerup` stays with its row, and its click does not.
  const release = (event: MouseEvent) => {
    if (!down || down.moved || down.row === rowOf(event)) return;
    down.moved = true;
    if (down.late || !inside(down.box, event) || !down.row?.isConnected) return;
    take(down);
    down.row.click();
  };
  const click = (event: MouseEvent) => {
    // a key, or the click of `release`
    if (!event.isTrusted || !down) return;
    release(event);
    if (down.moved || down.late || (last && event.detail > 1)) event.stopPropagation();
    else take(down);
    down = undefined;
  };
  return {
    watch: (list: HTMLElement) => {
      list.addEventListener("pointerdown", press, true);
      list.addEventListener("pointerup", release, true);
      list.addEventListener("pointercancel", cancel, true);
      list.addEventListener("pointermove", move, true);
      list.addEventListener("wheel", wheel, { capture: true, passive: true });
      list.addEventListener("click", click, true);
    },
    /** The choice of this press changes the list. */
    changes: () => {
      last = taken && { box: taken.box, since: performance.now() };
      taken = undefined;
    },
    /** Other rows stand in the list now. */
    changed: () => {
      if (last) last.since = performance.now();
    },
    /** The person typed or closed the list: what comes now is new to them. */
    forget: () => {
      last = undefined;
      // else a choice with Enter would count as the press before it
      taken = undefined;
    },
  };
};
