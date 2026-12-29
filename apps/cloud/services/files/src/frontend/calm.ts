import { type Accessor, createSignal, onCleanup, onMount } from "solid-js";

/** How long after a press its place still belongs to it: a second one there is meant for what stood there before. */
const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_PX = 8;

export type Calm = {
  /** A pointer is down. Nothing under it may change now. */
  pressed: Accessor<boolean>;
  /** A pointer is down or was a moment ago, so a second click may follow. */
  busy: Accessor<boolean>;
  /** Tells that other rows stand on the screen now, because the person went somewhere else. */
  changed: () => void;
};

/**
 * Keeps a list still under the hand. A live change waits until no click can be on its way. Where the person themselves
 * opened something else, the new rows show at once, and the second click of the double click that opened them does
 * nothing, because it was not meant for the row that has come to stand there.
 */
export const createCalm = (surface: () => HTMLElement | null): Calm => {
  const [pressed, setPressed] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  let version = 0;
  let last: { at: number; x: number; y: number; version: number } | undefined;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  onMount(() => {
    const down = () => {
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
    const click = (event: MouseEvent) => {
      // A key on a link makes a click too, without a place on the screen.
      if (event.detail === 0 || !(event.target instanceof Element) || !surface()?.contains(event.target)) return;
      // The heads stay where they are while the rows change: a second press there turns the order around.
      if (event.target.closest("thead")) return;
      const before = last;
      last = { at: event.timeStamp, x: event.clientX, y: event.clientY, version };
      if (!before || before.version === version || event.timeStamp - before.at > DOUBLE_CLICK_MS) return;
      if (Math.hypot(event.clientX - before.x, event.clientY - before.y) > DOUBLE_CLICK_PX) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const listen = { capture: true };
    document.addEventListener("pointerdown", down, listen);
    document.addEventListener("pointerup", up, listen);
    document.addEventListener("pointercancel", up, listen);
    // A drag that leaves the window ends without a pointerup.
    window.addEventListener("blur", up);
    window.addEventListener("click", click, listen);
    onCleanup(() => {
      clearTimeout(quiet);
      document.removeEventListener("pointerdown", down, listen);
      document.removeEventListener("pointerup", up, listen);
      document.removeEventListener("pointercancel", up, listen);
      window.removeEventListener("blur", up);
      window.removeEventListener("click", click, listen);
    });
  });
  return { pressed, busy, changed: () => void version++ };
};
