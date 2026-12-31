/**
 * Runs `end` once the press of this `pointerdown` is over, wherever it ends. A mouse's `click` comes with `pointerup`, a
 * finger's later, so the timer after it outlasts both. A press that sends none ends with that timer (a finger that rested
 * or moved a little), or at once with `pointercancel` (a scroll), a menu or another window. The browser's own drag of a
 * link or a picture ends it with `pointercancel` in Chromium, and with `dragend` alone in WebKit. A mouse that moves with
 * no button down was let go where the page did not hear of it. Aborting the result stops waiting.
 *
 * Use it to keep a list still while one of its rows is pressed: a row that moves between press and release gets no click.
 */
export const afterPress = (event: PointerEvent, end: () => void): AbortController => {
  const press = new AbortController();
  const over = () => {
    if (press.signal.aborted) return;
    press.abort();
    end();
  };
  const lifted = (last: Event) => {
    if (last instanceof PointerEvent && last.type === "pointermove" && last.buttons) return;
    setTimeout(over, last.type === "pointerup" && event.pointerType !== "mouse" ? 500 : 0);
    // typing can come before the timer, and it asks for other rows
    window.addEventListener("input", over, { capture: true, signal: press.signal });
  };
  // the window's own `blur` alone: not captured
  for (const type of ["pointerup", "click", "pointercancel", "dragend", "contextmenu", "pointermove", "blur"])
    window.addEventListener(type, lifted, { capture: type !== "blur", signal: press.signal });
  return press;
};
