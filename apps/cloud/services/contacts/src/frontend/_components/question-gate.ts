import { type Accessor, createEffect, createSignal, on, onCleanup, onMount } from "solid-js";

/** How long a new question stands on the screen before it takes an answer: longer than the pause in a double click. */
const SETTLE_MS = 600;

/**
 * For questions that follow each other in the same place: a press meant for one of them never answers the next.
 * `accepts` says whether a click on an answer counts: the question has been on the screen for a moment (`ready`), the
 * pointer went down on it only then, and it is not the second click of a double click. A key that is held presses a
 * button once, never again. The buttons stay as they are meanwhile, so the Tab key finds them at any time.
 */
export const createQuestionGate = (question: Accessor<string>) => {
  // the question that is ready, not a flag: a new one is not ready from its very first moment on
  const [settled, setSettled] = createSignal<string>();
  const ready = () => settled() === question();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = () => {
    clearTimeout(timer);
    if (!ready()) timer = setTimeout(() => setSettled(question()), SETTLE_MS);
  };
  createEffect(on(question, wait));
  // the question a pointer went down on, once it was ready; none for a click by a key or by assistive technology
  let pressed: { on?: string } | undefined;
  const pointerDown = () => {
    pressed = ready() ? { on: question() } : {};
  };
  const keyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !event.repeat) return;
    // the browser would click the button again
    if (event.target instanceof Element && event.target.closest("button")) event.preventDefault();
    // after the last question the key would go on to the page below, so its end waits until no repeat comes any more
    wait();
  };
  onMount(() => {
    window.addEventListener("pointerdown", pointerDown, true);
    window.addEventListener("keydown", keyDown, true);
    onCleanup(() => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", pointerDown, true);
      window.removeEventListener("keydown", keyDown, true);
    });
  });
  const accepts = (event: MouseEvent) => {
    const began = event.detail === 0 || !pressed || pressed.on === question();
    pressed = undefined;
    return ready() && began && event.detail < 2;
  };
  return { ready, accepts };
};
