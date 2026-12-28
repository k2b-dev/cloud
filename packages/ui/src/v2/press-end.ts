/**
 * Runs `end` once the press of this `pointerdown` is over, wherever it ends. A mouse's `click` comes with `pointerup`, a
 * finger's later, so the timer after it outlasts both. A press that sends none ends with that timer (a finger that rested
 * or moved a little), or at once with `pointercancel` (a scroll, a drag), a menu or another window. A mouse that moves
 * with no button down was let go where the page did not hear of it. Aborting the result stops waiting.
 */
export const afterPress = (event: PointerEvent, end: () => void): AbortController => {
  const press = new AbortController();
  const lifted = (last: Event) => {
    if (last instanceof PointerEvent && last.type === "pointermove" && last.buttons) return;
    setTimeout(
      () => {
        if (press.signal.aborted) return;
        press.abort();
        end();
      },
      last.type === "pointerup" && event.pointerType !== "mouse" ? 500 : 0,
    );
  };
  // the window's own `blur` alone: not captured
  for (const type of ["pointerup", "click", "pointercancel", "contextmenu", "pointermove", "blur"])
    window.addEventListener(type, lifted, { capture: type !== "blur", signal: press.signal });
  return press;
};
