import type { EditorView } from "@codemirror/view";
import { placeMarkdownCaret } from "./cursor-zone-field";

/**
 * A block is compared by what it shows, never by its place in the text: an edit above it only moves it. CodeMirror then
 * keeps the drawn element for a newer, equal widget and later calls `destroy` on that one. So what belongs to the
 * drawing, such as a mounted component or a timer, is kept by its element and not on the widget.
 */
const endings = new WeakMap<HTMLElement, () => void>();

/** Runs `end` once the drawn block leaves the editor. */
export const onDrawnBlockRemoved = (element: HTMLElement, end: () => void): void => {
  endings.set(element, end);
};

/** For `WidgetType.destroy`. */
export const drawnBlockRemoved = (element: HTMLElement): void => {
  endings.get(element)?.();
  endings.delete(element);
};

/** Puts the caret into the block that is drawn as `element`, `offset` characters behind its start, which shows its source. */
export const showBlockSource = (view: EditorView, element: HTMLElement, offset = 0): void => {
  view.dispatch({ selection: { anchor: view.posAtDOM(element) + offset }, scrollIntoView: true, effects: placeMarkdownCaret.of() });
  view.focus();
};
