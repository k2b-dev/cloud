import type { Marking } from "./marking";
import { markTools } from "./marks";

/** Where Enter places a mark: on the photo, and on a tool. Everywhere else it presses what has the focus. */
const placesHere = (target: EventTarget | null) =>
  target === document.body || (target instanceof Element && target.matches(".luma-editor, .luma-stage, .luma-mark-tools input"));

/** What Escape does before it closes anything: it takes back the text in the field, then it clears the selection. */
export const takeBack = (marking: Marking): (() => void) | undefined => {
  if (marking.writing()) return () => marking.close(false);
  return marking.selected() && marking.release;
};

/** What a key does with marks, or nothing when it has no meaning for them. */
export const markAction = (marking: Marking, event: KeyboardEvent): (() => void) | undefined => {
  const mark = marking.selected();
  const { key, altKey, ctrlKey, metaKey, shiftKey } = event;
  // Many keyboards type brackets with Option, or with AltGr, which counts as Ctrl and Alt.
  if ((key === "[" || key === "]") && !metaKey && (!ctrlKey || altKey))
    return () => marking.setSize(marking.size() < 0 ? 1 : marking.size() + (key === "]" ? 1 : -1));
  if (ctrlKey || metaKey) return undefined;
  if (altKey) {
    const by = ({ ArrowUp: 1, ArrowDown: -1 } as const)[key];
    return mark && by ? () => marking.raise(mark.id, by) : undefined;
  }
  if (shiftKey) return undefined;
  if (mark && (key === "Delete" || key === "Backspace")) return () => marking.remove(mark.id);
  if (key === "Enter" && placesHere(event.target)) {
    const held = marking.held();
    if (held?.tool === "text") return () => marking.write(held);
    return marking.tool() === "hand" ? undefined : marking.place;
  }
  const face = markTools.find((face) => face.key === key.toLowerCase());
  if (!face) return undefined;
  return () => {
    marking.setTool(face.tool);
    // The next Enter places the mark. On a button, it would press that.
    const editor = event.target instanceof Element ? event.target.closest(".luma-editor") : null;
    editor?.querySelector<HTMLElement>(".luma-stage")?.focus({ preventScroll: true });
  };
};
