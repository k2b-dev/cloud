import { type Accessor, createComputed, createSignal, onCleanup, onMount } from "solid-js";

/** How long after a press its place still belongs to it: a second one there is meant for what stood there before. */
const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_PX = 8;
/** How long a mouse that has moved or scrolled over the list may still be on its way to a click. */
const AIM_MS = 1000;

export type Calm = {
  /** A pointer is down. Nothing under it may change now. */
  pressed: Accessor<boolean>;
  /** A click may be on its way: a pointer is down or was a moment ago, or the mouse has just moved or scrolled over the list. */
  busy: Accessor<boolean>;
  /** A menu is open. The entry it belongs to stays, and so does what stands under the menu when it closes. */
  choosing: Accessor<boolean>;
  /** Tells that other rows stand on the screen now, because the person went somewhere else. */
  changed: () => void;
  /** The same value, but a change of it waits until no click can be on its way. */
  hold: <T>(value: Accessor<T>) => Accessor<T>;
  /**
   * Remembers this moment. The answer says whether the person has done nothing since: no press, no key, no typing, no
   * scrolling. Only then may something that arrives late move the list or the focus. With `aim`, moving the mouse over
   * the list counts too, because somebody may be about to click there.
   */
  since: (options?: { aim?: boolean }) => () => boolean;
};

/**
 * Keeps a list still under the hand. A live change waits until no click can be on its way. Where the person themselves
 * opened something else, the new rows show at once, and the second click of the double click that opened them does
 * nothing, because it was not meant for the row that has come to stand there. The second click on the same row does
 * nothing either: one press is one deed.
 */
export const createCalm = (surface: () => HTMLElement | null): Calm => {
  const [pressed, setPressed] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [choosing, setChoosing] = createSignal(false);
  let deeds = 0;
  let aims = 0;
  let version = 0;
  let last: { at: number; x: number; y: number; version: number } | undefined;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const scrolled = () => {
    for (let element: Element | null = surface(); element; element = element.parentElement) if (element.scrollTop) return element.scrollTop;
    return 0;
  };
  onMount(() => {
    const down = () => {
      deeds++;
      clearTimeout(quiet);
      setPressed(true);
      setBusy(true);
    };
    const up = () => {
      // The click comes after the pointer is up: what it hits must still be there.
      setTimeout(() => setPressed(false));
      clearTimeout(quiet);
      quiet = setTimeout(() => setBusy(false), DOUBLE_CLICK_MS);
    };
    const aiming = () => {
      if (pressed()) return;
      setBusy(true);
      clearTimeout(quiet);
      quiet = setTimeout(() => setBusy(false), AIM_MS);
    };
    const inside = (event: Event) => event.target instanceof Element && (surface()?.contains(event.target) ?? false);
    const swallow = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const click = (event: MouseEvent) => {
      // A key on a link makes a click too, without a place on the screen.
      if (event.detail === 0 || !inside(event) || !(event.target instanceof Element)) return;
      // The heads stay where they are while the rows change: a second press there turns the order around.
      if (event.target.closest("thead")) return;
      const before = last;
      last = { at: event.timeStamp, x: event.clientX, y: event.clientY, version };
      if (!before || event.timeStamp - before.at > DOUBLE_CLICK_MS) return;
      if (Math.hypot(event.clientX - before.x, event.clientY - before.y) > DOUBLE_CLICK_PX) return;
      // A button of the same row, such as its "…", opens and closes.
      if (before.version === version && event.target.closest("button")) return;
      swallow(event);
    };
    const key = (event: KeyboardEvent) => {
      deeds++;
      // A key that is held down presses again and again. On a row one press is one deed.
      if (event.repeat && event.key === "Enter" && inside(event)) swallow(event);
    };
    const deed = () => void deeds++;
    const turn = (event: WheelEvent) => {
      deeds++;
      if (inside(event)) aiming();
    };
    const aim = (event: PointerEvent) => {
      if (event.pointerType === "touch" || !inside(event)) return;
      aims++;
      aiming();
    };
    // An open menu holds the focus. Read once the focus has arrived, because it stands nowhere on its way.
    const look = () => void setTimeout(() => setChoosing(!!document.activeElement?.closest("[role=menu]")));
    const listen = { capture: true };
    const passive = { capture: true, passive: true };
    // On the window, so a deed counts before anything on the page answers it.
    window.addEventListener("pointerdown", down, listen);
    window.addEventListener("pointerup", up, listen);
    window.addEventListener("pointercancel", up, listen);
    // A drag that leaves the window ends without a pointerup.
    window.addEventListener("blur", up);
    window.addEventListener("click", click, listen);
    window.addEventListener("keydown", key, listen);
    window.addEventListener("input", deed, listen);
    window.addEventListener("wheel", turn, passive);
    window.addEventListener("touchmove", deed, passive);
    window.addEventListener("pointermove", aim, passive);
    document.addEventListener("focusin", look);
    document.addEventListener("focusout", look);
    // A focus that goes with its menu tells nobody, so what closes a menu looks too.
    document.addEventListener("click", look);
    document.addEventListener("keyup", look);
    onCleanup(() => {
      clearTimeout(quiet);
      window.removeEventListener("pointerdown", down, listen);
      window.removeEventListener("pointerup", up, listen);
      window.removeEventListener("pointercancel", up, listen);
      window.removeEventListener("blur", up);
      window.removeEventListener("click", click, listen);
      window.removeEventListener("keydown", key, listen);
      window.removeEventListener("input", deed, listen);
      window.removeEventListener("wheel", turn, passive);
      window.removeEventListener("touchmove", deed, passive);
      window.removeEventListener("pointermove", aim, passive);
      document.removeEventListener("focusin", look);
      document.removeEventListener("focusout", look);
      document.removeEventListener("click", look);
      document.removeEventListener("keyup", look);
    });
  });
  return {
    pressed,
    busy,
    choosing,
    changed: () => void version++,
    hold<T>(value: Accessor<T>) {
      const [held, setHeld] = createSignal(value());
      createComputed(() => {
        const next = value();
        if (!pressed() && !busy()) setHeld(() => next);
      });
      return held;
    },
    since({ aim = false } = {}) {
      const [done, aimed, place] = [deeds, aims, aim ? scrolled() : 0];
      return () => deeds === done && (!aim || (aims === aimed && scrolled() === place));
    },
  };
};
