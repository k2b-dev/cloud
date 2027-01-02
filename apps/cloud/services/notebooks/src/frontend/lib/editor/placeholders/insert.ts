import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { cellAt, tableAround } from "@k2b/editor";
import { type Placeholder, placeholderSource } from "../../../../lib/placeholders";
import { HEADING_MARK } from "./labels";

/** Puts a placeholder where the caret stood last, in a table into its cell; at the end of the text while it stood nowhere. */
export const insertPlaceholder = (view: EditorView, placeholder: Placeholder, caretPlaced: boolean): void => {
  const { state } = view;
  const insert = placeholderSource(placeholder);
  const { from, to } = caretPlaced ? state.selection.main : { from: state.doc.length, to: state.doc.length };
  const table = tableAround(state, from);
  const cell = table && cellAt(table, from);
  // Between two cells the caret belongs to the cell beside it; in the line of dashes, to no cell.
  // At the start of a heading it stands before the hidden mark; what is inserted belongs to the heading's text.
  const line = state.doc.lineAt(from);
  const start = line.from + (HEADING_MARK.exec(line.text)?.[0].length ?? 0);
  const at = cell ? Math.min(Math.max(from, cell.from), cell.to) : table ? table.to : Math.max(from, start);
  const text = table && !cell ? `\n\n${insert}` : insert;
  view.dispatch({
    changes: { from: at, to: table ? at : Math.max(to, at), insert: text },
    selection: { anchor: at + text.length },
    annotations: isolateHistory.of("full"),
    userEvent: "input.complete",
    scrollIntoView: true,
  });
  view.focus();
};
