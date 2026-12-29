import { type Accessor, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { type HeadHeading, keepKeys } from "./note-head";

/** Every place that draws the headings: under the title, the lines at the edge with their list, and the bar's panel. */
const CONTENTS = ".nb-contents, .nb-strokes, .nb-panel-contents";
/** The click of a press comes after the pointer went up; a phone takes a moment for it. */
const CLICK_AFTER_MS = 300;

/** Whether a press on the contents has begun and its click is still to come. */
const contentsPressed = (): Accessor<boolean> => {
  const [pressed, setPressed] = createSignal(false);
  onMount(() => {
    let ends: ReturnType<typeof setTimeout> | undefined;
    const onDown = ({ target }: Event) => {
      clearTimeout(ends);
      setPressed(target instanceof Element && target.closest(CONTENTS) !== null);
    };
    const onEnd = () => {
      clearTimeout(ends);
      ends = setTimeout(() => setPressed(false), CLICK_AFTER_MS);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onEnd, true);
    window.addEventListener("pointercancel", onEnd, true);
    onCleanup(() => {
      clearTimeout(ends);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onEnd, true);
      window.removeEventListener("pointercancel", onEnd, true);
    });
  });
  return pressed;
};

/**
 * The headings of the open note while others write in it: each keeps its key, and none moves away under a press. What
 * was written meanwhile comes right after the press.
 */
export const steadyHeadings = (noteId: Accessor<string | null>, read: Accessor<HeadHeading[]>): Accessor<HeadHeading[]> => {
  const pressed = contentsPressed();
  const steady = createMemo<{ noteId: string | null; headings: HeadHeading[] }>((before) => {
    const known = before?.noteId === noteId() ? before : undefined;
    if (known && pressed()) return known;
    return { noteId: noteId(), headings: known ? keepKeys(known.headings, read()) : read() };
  });
  return () => steady().headings;
};
