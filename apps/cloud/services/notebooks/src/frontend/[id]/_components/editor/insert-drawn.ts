import type { Annotation } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { leaveMarkdownSource, markdownEditorFocused } from "@k2b/editor/markdown";

/**
 * Puts a link, a picture or a file into the text, with the caret behind it. It is an edit of the person, so a table beside
 * it stays one. Chosen in a dialog, it is drawn at once, as the person was not writing in the text.
 */
export const insertDrawn = (view: EditorView, from: number, to: number, insert: string, annotations?: Annotation<unknown>): void => {
  const writing = view.state.field(markdownEditorFocused, false);
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    annotations,
    userEvent: "input.complete",
  });
  // By itself: CodeMirror drops the effect from a change that gets an empty line beside a table.
  if (writing === false) view.dispatch({ effects: leaveMarkdownSource.of() });
};
