import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { cellAt, tableAround } from "@k2b/editor";
import { type Placeholder, placeholderSource } from "../../../../lib/placeholders";

/** Puts a placeholder where the caret stood last, in a table into its cell; at the end of the text while it stood nowhere. */
export const insertPlaceholder = (view: EditorView, placeholder: Placeholder, caretPlaced: boolean): void => {
  const { state } = view;
  const insert = placeholderSource(placeholder);
  const { from, to } = caretPlaced ? state.selection.main : { from: state.doc.length, to: state.doc.length };
  const table = tableAround(state, from);
  const cell = table && cellAt(table, from);
  // Between two cells the caret belongs to the cell beside it; in the line of dashes, to no cell.
  const at = cell ? Math.min(Math.max(from, cell.from), cell.to) : table ? table.to : from;
  const text = table && !cell ? `\n\n${insert}` : insert;
  view.dispatch({
    changes: { from: at, to: table ? at : to, insert: text },
    selection: { anchor: at + text.length },
    annotations: isolateHistory.of("full"),
    userEvent: "input.complete",
    scrollIntoView: true,
  });
  view.focus();
};
