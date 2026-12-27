import { type Accessor, createEffect, createSignal, on, onCleanup, onMount } from "solid-js";

/** How long a new question stands on the screen before it takes an answer: longer than the pause in a double click. */
const SETTLE_MS = 600;

/**
 * For questions that follow each other in the same place: a press that began on one of them never answers the next.
 * `ready` is true once the question has been on the screen for a moment and no key or pointer that was down when it
 * came is held any more. `accepts` refuses the repeats of a held key and the second click of a double click, so they
 * also start nothing again on a question that stays, such as after an error.
 */
export const createQuestionGate = (question: Accessor<string>) => {
  // the question that is ready, not a flag: a new one is not ready from its very first moment on
  const [settled, setSettled] = createSignal<string>();
  const ready = () => settled() === question();
  let held = false;
  let repeating = false;
  // A disabled button tells nobody of a pointer that goes down on it. So a pointer that comes up without having gone down
  // is a press that began while the buttons waited.
  let down = false;
  let early = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = () => {
    clearTimeout(timer);
    if (!ready() && !held) timer = setTimeout(() => setSettled(question()), SETTLE_MS);
  };
  const press = (event: Event) => {
    held = true;
    repeating = event instanceof KeyboardEvent && event.repeat;
    down = event.type === "pointerdown";
    early = false;
    wait();
  };
  const release = (event: Event) => {
    // the window lost the focus, so nothing tells when a key comes up; an element that lost it says nothing of the kind
    if (event.type === "blur" && event.target !== window) return;
    if (event.type === "pointerup") early = !down;
    down = false;
    held = false;
    // a key such as the space bar clicks when it comes up, however long it was held: that is one press
    repeating = false;
    wait();
  };
  createEffect(on(question, wait));
  onMount(() => {
    const presses = ["pointerdown", "keydown"];
    const releases = ["pointerup", "pointercancel", "keyup", "blur"];
    for (const type of presses) window.addEventListener(type, press, true);
    for (const type of releases) window.addEventListener(type, release, true);
    onCleanup(() => {
      clearTimeout(timer);
      for (const type of presses) window.removeEventListener(type, press, true);
      for (const type of releases) window.removeEventListener(type, release, true);
    });
  });
  const accepts = (event: MouseEvent) => ready() && !repeating && !early && event.detail < 2;
  return { ready, accepts };
};
