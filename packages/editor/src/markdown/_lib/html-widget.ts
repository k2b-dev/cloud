import type { EditorState } from "@codemirror/state";
import { type EditorView, WidgetType } from "@codemirror/view";

/** The first element of trusted markup: every value in it is escaped by the widget that wrote it. */
export const elementFrom = (document: Document, html: string): HTMLElement => {
  // A template takes every element, also a table row; its content belongs to an inert document until it is imported.
  const template = document.createElement("template");
  template.innerHTML = html;
  const element = document.importNode(template.content, true).querySelector<HTMLElement>("*");
  if (!element) throw new Error("A widget must draw one element");
  return element;
};

/** The widget that drew an element. An equal one takes its place after an edit, and the editor hands that to `destroy`. */
const drawnBy = new WeakMap<HTMLElement, HtmlWidget>();

/**
 * A widget that draws itself as a string. The browser turns the string into its element and `connect` adds what the
 * person can do with it; a server writes the same string into the page (`static-view.ts`), so both draw one thing.
 */
export abstract class HtmlWidget extends WidgetType {
  /** One element, beginning with its tag. */
  abstract html(state: EditorState): string;

  /** Handlers and state the string cannot carry. */
  protected connect(_element: HTMLElement, _view: EditorView): void {}
  /** Ends what `connect` began. */
  protected disconnect(): void {}

  override toDOM(view: EditorView): HTMLElement {
    const element = elementFrom(view.dom.ownerDocument, this.html(view.state));
    this.connect(element, view);
    drawnBy.set(element, this);
    return element;
  }

  override destroy(element: HTMLElement): void {
    drawnBy.get(element)?.disconnect();
  }
}

export { mapHtmlText } from "../../html-text";
