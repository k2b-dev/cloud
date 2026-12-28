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

/**
 * What ends each element. It belongs to the element and not to its widget: an equal widget can take over the element, and
 * the editor can draw a widget again before it drops the first element.
 */
const ends = new WeakMap<HTMLElement, () => void>();

/**
 * A widget that draws itself as a string. The browser turns the string into its element and `connect` adds what the
 * person can do with it; a server writes the same string into the page (`static-view.ts`), so both draw one thing.
 */
export abstract class HtmlWidget extends WidgetType {
  /** One element, beginning with its tag. */
  abstract html(state: EditorState): string;

  /** Handlers and state the string cannot carry. Returns what ends them, if something has to. */
  protected connect(_element: HTMLElement, _view: EditorView): void | (() => void) {}

  override toDOM(view: EditorView): HTMLElement {
    const element = elementFrom(view.dom.ownerDocument, this.html(view.state));
    const end = this.connect(element, view);
    if (end) ends.set(element, end);
    return element;
  }

  override destroy(element: HTMLElement): void {
    ends.get(element)?.();
  }
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
const VOID = new Set(["br", "hr", "img", "input", "wbr"]);

/**
 * Rewrites the text of HTML this editor wrote itself. `change` gets each run of text as the browser would read it and
 * returns HTML, or `null` to leave it. Text inside an element whose start tag matches `skip` stays as it is.
 */
export const mapHtmlText = (html: string, skip: RegExp, change: (text: string) => string | null): string => {
  const open: boolean[] = [];
  return html.replace(/<(?:"[^"]*"|'[^']*'|[^"'>])*>|[^<]+/g, (token) => {
    if (token[0] !== "<") {
      if (open.at(-1)) return token;
      return change(token.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity]!)) ?? token;
    }
    if (token[1] === "/") open.pop();
    else if (!token.endsWith("/>") && !VOID.has(/^<([a-z\d]*)/i.exec(token)![1]!.toLowerCase()))
      open.push(open.at(-1) === true || skip.test(token));
    return token;
  });
};
