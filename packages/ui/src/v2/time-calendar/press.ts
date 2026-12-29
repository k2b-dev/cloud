import { noteOpened } from "../../internal/open-layers";
import type { Clock } from "./clock";
import { isInFront, isShown } from "./layers";
import type { Point } from "./zoom";

/** Something the pointer lifted and now carries. */
export type Carried = {
  /** In every frame, also while the pointer keeps still, so that it goes on while the picture rolls below it. */
  move: (at: Point, frame: { time: number; ms: number }) => void;
  drop: (at: Point, keys: { alt: boolean }) => void;
  /** Escape, a lost pointer, or a button that was let go outside of the window. Nothing has happened then. */
  cancel: () => void;
};

/** What a press could become. Ask for nothing (`undefined`) where only the browser's own click counts. */
export type Pressed = {
  /**
   * The pointer went far enough, or a finger held long enough. `alt` says whether that key is held at this moment. Leave it
   * out where nothing can be carried.
   */
  lift?: (at: Point, how: { finger: boolean; alt: boolean }) => Carried | undefined;
  /**
   * The element under the pointer, with what its click does. Between pressing and letting go new data can draw it again,
   * or the picture rolls on and something else lies there. The browser then sends its click to neither of them, or to
   * what is around both, and this runs instead: what lay under the pointer when it was pressed counts, and only once.
   */
  on?: { element: Element; click: () => void };
};

/** What can come after a press, until it ends. */
const STEPS = ["pointermove", "pointerup", "pointercancel"] as const;
const MOUSE_WAY = 4;
const FINGER_HOLD = 380;
/** A finger that holds still moves up to this many px. */
export const FINGER_WOBBLE = 9;

export type Press = {
  /** Something is carried right now. */
  carrying: () => boolean;
  /** Follows a press that something else noticed, as if it had been found below the pointer. */
  take: (event: PointerEvent, pressed: Pressed) => void;
  cancel: () => void;
  /**
   * The page hid all of it and shows it again. The browser may have told nobody that a finger let go meanwhile, so that
   * press ends. What the mouse pressed still counts when the button is let go, also when its window has closed.
   */
  appear: () => void;
  dispose: () => void;
};

/**
 * Presses inside `root`: a click stays a click, a mouse drags from 4 px on, and a finger lifts after holding still for a
 * moment, because one that moves on wants to scroll. The click after a drag is swallowed.
 */
export const watchPress = (root: HTMLElement, clock: Clock, begin: (event: PointerEvent) => Pressed | undefined): Press => {
  type State = {
    id: number;
    finger: boolean;
    start: Point;
    at: Point;
    /** What lay innermost under the pointer, such as a word in an entry. */
    target: EventTarget | null;
    pressed: Pressed;
    /** The small window that was pressed in. */
    within: Element | null;
    carried?: Carried;
    /** Stands for the press, and then for what it carries, in the order of all that opened. It is never in the page. */
    layer: Element;
    time: number;
    stop: () => void;
  };
  let state: State | undefined;
  let swallow = false;
  let taken: PointerEvent | undefined;
  /** A finger lifted something, so the browser must not make a tap of its press as well, which would move the focus. */
  let lifted = false;
  /** Stops waiting for the click that the browser owes for the last press. */
  let owed: (() => void) | undefined;
  const settle = () => {
    owed?.();
    owed = undefined;
  };

  const finish = () => {
    const ended = state;
    state = undefined;
    ended?.stop();
    ended?.target?.removeEventListener("touchmove", held);
    if (ended && root.hasPointerCapture(ended.id)) root.releasePointerCapture(ended.id);
    return ended;
  };
  const cancel = () => finish()?.carried?.cancel();

  const frame = (current: State) => {
    current.stop = clock.frame((time) => {
      if (state !== current) return;
      const ms = time - current.time;
      current.time = time;
      // first, so that a carried thing that cancels itself is not asked again
      frame(current);
      current.carried?.move(current.at, { time, ms });
    });
  };
  const lift = (current: State, take: NonNullable<Pressed["lift"]>, alt: boolean) => {
    current.stop();
    const carried = take(current.start, { finger: current.finger, alt });
    swallow = true;
    lifted = current.finger;
    if (!carried) {
      state = undefined;
      return;
    }
    current.carried = carried;
    noteOpened(current.layer);
    current.time = clock.now();
    try {
      root.setPointerCapture(current.id);
    } catch {
      // the pointer is gone already; its cancel follows
    }
    // What the finger touched can leave the page now, with the list that closes or with new data. From then on only that
    // element hears of the finger, and the browser would scroll and take the pointer away.
    if (current.finger) current.target?.addEventListener("touchmove", held, { passive: false });
    carried.move(current.at, { time: current.time, ms: 0 });
    if (state === current) frame(current);
  };

  const down = (event: PointerEvent) => {
    if (event === taken) return;
    follow(event, () => begin(event));
  };
  const follow = (event: PointerEvent, find: () => Pressed | undefined) => {
    cancel();
    settle();
    swallow = false;
    lifted = false;
    if (event.button !== 0 || !event.isPrimary) return;
    const found = find();
    // Ctrl and a click is the menu on a Mac and a new tab elsewhere, so nothing is lifted with it.
    const pressed = event.ctrlKey || event.metaKey ? found?.on && { on: found.on } : found;
    if (!pressed) return;
    const at = { x: event.clientX, y: event.clientY };
    const finger = event.pointerType === "touch";
    const { pointerId: id, target } = event;
    const within = target instanceof Element ? target.closest("[popover]") : null;
    const layer = document.createElement("i");
    noteOpened(layer);
    const current: State = { id, finger, start: at, at, target, pressed, within, layer, time: 0, stop: () => {} };
    state = current;
    const { lift: take } = pressed;
    if (finger && take) {
      current.stop = clock.after(FINGER_HOLD, () => {
        if (state !== current) return;
        navigator.vibrate?.(8);
        lift(current, take, event.altKey);
      });
    }
  };
  const move = (event: PointerEvent) => {
    if (!state || event.pointerId !== state.id) return;
    // Let go outside of the window, where nobody told us.
    if (!state.finger && !(event.buttons & 1)) return cancel();
    state.at = { x: event.clientX, y: event.clientY };
    if (state.carried) return;
    const way = Math.hypot(state.at.x - state.start.x, state.at.y - state.start.y);
    if (state.finger) {
      if (way > FINGER_WOBBLE) finish();
    } else if (way >= MOUSE_WAY && state.pressed.lift) lift(state, state.pressed.lift, event.altKey);
  };
  /**
   * While someone drags, Safari scrolls by itself towards the pointer, and another week would stand there. It does not once
   * the press is taken from it. The browser then sets no focus either, so that happens here.
   */
  const grabbed = (event: MouseEvent) => {
    if (!state?.pressed.lift || event.defaultPrevented || !(event.target instanceof Element)) return;
    event.preventDefault();
    window.focus();
    const held = event.target.closest<HTMLElement>("a[href], button, [tabindex]");
    if (held) held.focus({ preventScroll: true });
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };
  const up = (event: PointerEvent) => {
    if (!state || event.pointerId !== state.id) return;
    const { carried, layer, pressed, start, finger, target } = finish()!;
    const at = { x: event.clientX, y: event.clientY };
    // What opened in front of it meanwhile is what the person goes on with.
    if (carried) return isInFront(layer) ? carried.drop(at, { alt: event.altKey }) : carried.cancel();
    if (!pressed.on || Math.hypot(at.x - start.x, at.y - start.y) >= (finger ? FINGER_WOBBLE : MOUSE_WAY)) return;
    const { click } = pressed.on;
    const own = () => {
      owed = undefined;
      swallow = true;
      click();
    };
    // Asked of the document, because a finger's events keep the element where it was set down. Safari sends no click when a
    // word in the entry moved away and the entry itself lies there, and none either when only the text of the word changed.
    // So the very same element gets the browser's click where it comes, which is at once, and otherwise this one.
    if (document.elementFromPoint(at.x, at.y) === target) owed = clock.after(0, own);
    else own();
  };
  const lost = (event: PointerEvent) => {
    if (state && event.pointerId === state.id) cancel();
  };
  /**
   * The first step of a quick hand can already end beside `root`, or on a message that lies over it, and `root` hears of
   * nothing there until it carries something. A question of the page that opened meanwhile keeps the pointer to itself.
   */
  const beside = (event: PointerEvent) => {
    if (!state || state.carried || event.pointerId !== state.id || !(event.target instanceof Node) || root.contains(event.target)) return;
    if (event.type !== "pointermove") finish();
    else if (isInFront(state.layer)) move(event);
  };
  const click = (event: MouseEvent) => {
    settle();
    // A click of the keyboard has no count and always means what it says.
    if (!swallow || event.detail === 0) return;
    swallow = false;
    event.preventDefault();
    event.stopPropagation();
  };
  /** Whether the window that was pressed in was still open when the last Escape came. */
  let stood = false;
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    stood = state?.within?.isConnected === true;
    // Something that opened meanwhile, such as a question of the page or a card, takes the key first.
    if (!state?.carried || !isShown(root) || !isInFront(state.layer)) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  };
  /**
   * Asked once everybody has heard the key: when it closed the window, it takes back what was pressed in there as well. A
   * window that was gone before, such as the list that something was dragged out of, says nothing about this key.
   */
  const escaped = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !stood || state?.within?.isConnected !== false) return;
    cancel();
    swallow = true;
  };
  // A link would begin the browser's own drag, and a held finger its menu or scrolling.
  const native = (event: Event) => {
    if (state) event.preventDefault();
  };
  const held = (event: Event) => {
    if (state?.carried && event.cancelable) event.preventDefault();
  };
  const untouched = (event: Event) => {
    if (lifted && event.cancelable) event.preventDefault();
  };
  /** A held finger asks for no menu, and the other button of the mouse puts back what it carries. */
  const menu = (event: Event) => {
    if (!state) return;
    const { carried, finger } = state;
    if (carried || finger) event.preventDefault();
    if (carried) event.stopImmediatePropagation();
    if (!finger) cancel();
  };

  root.addEventListener("pointerdown", down);
  root.addEventListener("mousedown", grabbed);
  root.addEventListener("pointermove", move);
  root.addEventListener("pointerup", up);
  root.addEventListener("pointercancel", lost);
  root.addEventListener("click", click, true);
  root.addEventListener("dragstart", native);
  root.addEventListener("contextmenu", menu, true);
  root.addEventListener("touchmove", held, { passive: false });
  root.addEventListener("touchend", untouched, { passive: false });
  window.addEventListener("keydown", escape, true);
  window.addEventListener("keydown", escaped);
  for (const type of STEPS) window.addEventListener(type, beside, true);
  return {
    carrying: () => state?.carried !== undefined,
    take(event, pressed) {
      taken = event;
      follow(event, () => pressed);
    },
    cancel,
    appear: () => (state?.finger || state?.carried) && cancel(),
    dispose() {
      cancel();
      settle();
      root.removeEventListener("pointerdown", down);
      root.removeEventListener("mousedown", grabbed);
      root.removeEventListener("pointermove", move);
      root.removeEventListener("pointerup", up);
      root.removeEventListener("pointercancel", lost);
      root.removeEventListener("click", click, true);
      root.removeEventListener("dragstart", native);
      root.removeEventListener("contextmenu", menu, true);
      root.removeEventListener("touchmove", held);
      root.removeEventListener("touchend", untouched);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("keydown", escaped);
      for (const type of STEPS) window.removeEventListener(type, beside, true);
    },
  };
};
