/**
 * What the text shows, told by the parts that draw it: each widget says which links, files and boxes stand in its element
 * (`HtmlWidget.drawn`). A block that covers other marks, such as a formula or a query, hides them here as on the page.
 */
import { type EditorState, RangeSet } from "@codemirror/state";
import { type Decoration, EditorView } from "@codemirror/view";
import { type DrawnPart, HtmlWidget } from "./_lib/html-widget";

/** The links, files and boxes of a state from `staticState`, in the order of the text. */
export const drawnParts = (state: EditorState): DrawnPart[] => {
  const parts: DrawnPart[] = [];
  const sets = state.facet(EditorView.decorations).flatMap((set) => (typeof set === "function" ? [] : [set]));
  RangeSet.spans<Decoration>(sets, 0, state.doc.length, {
    span() {},
    point(from, to, { spec: { widget } }) {
      if (widget instanceof HtmlWidget) parts.push(...widget.drawn(state, from, to));
    },
  });
  return parts;
};
