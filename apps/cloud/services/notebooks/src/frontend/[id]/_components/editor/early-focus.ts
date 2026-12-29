/**
 * The focus of a person who goes through the early view by keyboard. The editor draws the note and its bar anew, so the
 * element with the focus goes; the same one in the editor takes it, and the next key is for the task they were at. After
 * a press with the mouse or a finger the editor takes the focus as ever, so that the person can write.
 */
import type { EditorView } from "@codemirror/view";
import { editorRow } from "./early-input";

const SURFACE = ".notebook-document-surface";

const nameOf = (element: Element) => element.getAttribute("aria-label") ?? element.textContent ?? "";
const alike = (root: Element, tag: string, name: string) =>
  [...root.querySelectorAll<HTMLElement>(tag)].filter((element) => nameOf(element) === name);

/** Called while the early view still stands. The result gives the focus back in an editor with the same `text`. */
export const earlyFocus = (preview: HTMLElement | null): ((view: EditorView, text: string) => void) => {
  const input = window.notebookEarlyInput;
  const element = document.activeElement;
  const surface = preview?.closest(SURFACE);
  if (!preview || !surface || !(element instanceof HTMLElement) || !surface.contains(element)) return () => {};
  if (!element.matches(":focus-visible")) return () => {};
  const row = element.closest("[data-line]");
  const inText = row && !element.closest(".nb-head");
  const place = {
    note: preview.dataset.note ?? "",
    line: Number(row?.getAttribute("data-line")),
    block: !row?.classList.contains("notebook-note-preview__line"),
  };
  const press = inText && input ? input.pressOf(row, place, element) : null;
  // What stands beside the text, such as the line under the title or the bar, has one of its kind and name in the editor.
  const [tag, name] = [element.localName, nameOf(element)];
  const nth = alike(surface, tag, name).indexOf(element);
  return (view, text) => {
    const lost = document.activeElement === document.body || view.contentDOM === document.activeElement;
    if (element.isConnected || !lost) return;
    let next: HTMLElement | undefined;
    if (press) {
      const drawn = view.state.doc.toString() === text ? editorRow(view, press) : undefined;
      next = drawn && input?.equals(drawn, press)[press.nth];
    } else if (!inText) next = alike(view.dom.closest(SURFACE) ?? view.dom, tag, name)[nth];
    next?.focus({ preventScroll: true });
  };
};
