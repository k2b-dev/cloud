import { type Accessor, createEffect, createSignal, on, onCleanup, onMount } from "solid-js";

/** How long a new question stands on the screen before it takes an answer: longer than the pause in a double click. */
const SETTLE_MS = 600;

/**
 * For questions that follow each other in the same place: a press meant for one of them never answers the next.
 * `accepts` says whether a click on an answer counts: the question has been on the screen for a moment (`ready`), the
 * pointer went down on it only then, and it is not the second click of a double click. A key that is held presses a
 * button once, never again. The buttons stay as they are meanwhile, so the Tab key finds them at any time.
 *
 * While `busy`, no press counts either. A press on a button that does not count takes no focus: it would stay on a button
 * that decides a question the person has not looked at. `refused` hears of its click and brings the focus back to the
 * question, for a person who was on the button already.
 */
export const createQuestionGate = (question: Accessor<string>, options: { busy: Accessor<boolean>; refused: () => void }) => {
  // the question that is ready, not a flag: a new one is not ready from its very first moment on
  const [settled, setSettled] = createSignal<string>();
  const ready = () => settled() === question() && !options.busy();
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
  const counts = (event: MouseEvent) => ready() && event.detail < 2 && (event.detail === 0 || !pressed || pressed.on === question());
  const refuses = (event: MouseEvent) => !counts(event) && event.target instanceof Element && event.target.closest("button") !== null;
  // Not left to the click: the busy button drops it, a dialog cancels the one of a touch that went down on a sign which
  // is gone by now, and without such a sign the browser may send none.
  const mouseDown = (event: MouseEvent) => {
    if (refuses(event)) event.preventDefault();
  };
  const click = (event: MouseEvent) => {
    if (refuses(event)) options.refused();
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
    window.addEventListener("mousedown", mouseDown, true);
    window.addEventListener("click", click, true);
    window.addEventListener("keydown", keyDown, true);
    onCleanup(() => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", pointerDown, true);
      window.removeEventListener("mousedown", mouseDown, true);
      window.removeEventListener("click", click, true);
      window.removeEventListener("keydown", keyDown, true);
    });
  });
  const accepts = (event: MouseEvent) => {
    const answers = counts(event);
    pressed = undefined;
    return answers;
  };
  return { ready, accepts };
};
