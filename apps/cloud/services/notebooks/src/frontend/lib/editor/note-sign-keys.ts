/**
 * The keys that write and delete at the signs of a quote or a heading. They work in the formatted text, where the signs are
 * hidden (`note-signs.ts`), and in the Markdown view, so the same steps give the same text in both.
 */
import { completionStatus } from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import { insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { type ChangeSpec, type EditorState, type Extension, type Line, Prec } from "@codemirror/state";
import { type Command, type EditorView, keymap } from "@codemirror/view";
import { blank, literalSpans, readRows, type SignRow } from "./note-signs";

const rowAt = (state: EditorState, line: Line): SignRow | null => {
  const tree = ensureSyntaxTree(state, line.to, 50);
  return tree && (readRows(state.doc, tree, line.from, line.to, () => literalSpans(state.doc))[0] ?? null);
};
const singleCaret = ({ selection, readOnly }: EditorState) => !readOnly && selection.ranges.length === 1 && selection.main.empty;
/** Whether nothing but the signs of quotes stands on the line. */
const emptyQuote = ({ line, quotes }: SignRow) => quotes.length > 0 && blank(line.text.slice(quotes.at(-1)!.to - line.from));

/**
 * Takes a line out of its innermost quote, as one step to undo. Markdown counts the line below a quote to it as long as no
 * empty line stands between them, so one comes in; an empty last line of the quote becomes it.
 */
const leaveQuote = (view: EditorView, row: SignRow, index: number, userEvent: string) => {
  const { state } = view;
  const { line, quotes, blocks } = row;
  const sign = quotes[index]!;
  const changes: ChangeSpec[] = [{ from: sign.from, to: sign.to }];
  if (line.number > 1 && blocks[index]! < line.from) {
    const above = rowAt(state, state.doc.line(line.number - 1));
    const outer = (row: SignRow) => row.line.text.slice(0, row.quotes[index]!.from - row.line.from).trimEnd();
    if (above?.quotes[index] && emptyQuote(above)) changes.push({ from: above.line.from + outer(above).length, to: above.line.to });
    else changes.push({ from: line.from, insert: `${outer(row)}\n` });
  }
  const change = state.changes(changes);
  view.dispatch({
    changes: change,
    selection: { anchor: change.mapPos(state.selection.main.head, 1) },
    scrollIntoView: true,
    userEvent,
    annotations: isolateHistory.of("full"),
  });
  return true;
};

const enterInQuote: Command = (view) => {
  const { state } = view;
  if (!singleCaret(state) || completionStatus(state) === "active") return false;
  const { head } = state.selection.main;
  const line = state.doc.lineAt(head);
  const row = rowAt(state, line);
  const sign = row?.quotes.at(-1);
  if (!row || !sign || head < sign.to) return false;
  if (emptyQuote(row)) {
    const below = line.number < state.doc.lines ? rowAt(state, state.doc.line(line.number + 1)) : null;
    if ((below?.quotes.length ?? 0) < row.quotes.length) return leaveQuote(view, row, row.quotes.length - 1, "input");
  }
  const step = { scrollIntoView: true, userEvent: "input", annotations: isolateHistory.of("full") };
  if (insertNewlineContinueMarkup({ state, dispatch: ({ changes, selection }) => view.dispatch({ changes, selection, ...step }) }))
    return true;
  // Code in a quote: the next line needs the signs, too.
  const run = row.runs[0]!;
  if (run.from > line.from) return false;
  view.dispatch(state.replaceSelection(`\n${state.sliceDoc(run.from, run.to)}`), step);
  return true;
};

/** At the first letter of a line in a quote. */
const backspaceInQuote: Command = (view) => {
  const { state } = view;
  if (!singleCaret(state)) return false;
  const { head } = state.selection.main;
  const row = rowAt(state, state.doc.lineAt(head));
  const index = row ? row.quotes.findLastIndex(({ to }) => to === head) : -1;
  return index >= 0 && leaveQuote(view, row!, index, "delete");
};

/** At the end of a line, the line below comes up without its signs. */
const deleteBeforeSigns: Command = (view) => {
  const { state } = view;
  if (!singleCaret(state)) return false;
  const { head } = state.selection.main;
  const line = state.doc.lineAt(head);
  if (head < line.to || line.number === state.doc.lines || blank(line.text)) return false;
  const below = state.doc.line(line.number + 1);
  const signs = rowAt(state, below)?.runs[0];
  if (signs?.from !== below.from) return false;
  view.dispatch({
    changes: { from: head, to: signs.to },
    scrollIntoView: true,
    userEvent: "delete.forward",
    annotations: isolateHistory.of("full"),
  });
  return true;
};

/** Deletes to the beginning of the line and leaves the signs, which the person does not see. */
const deleteToWords: Command = (view) => {
  const { state } = view;
  if (!singleCaret(state)) return false;
  const range = state.selection.main;
  const signs = rowAt(state, state.doc.lineAt(range.head))?.runs[0];
  if (!signs || range.head <= signs.to || view.moveToLineBoundary(range, false).head > signs.to) return false;
  view.dispatch({ changes: { from: signs.to, to: range.head }, scrollIntoView: true, userEvent: "delete.backward" });
  return true;
};

/** The keys that write and delete at the signs of a quote or a heading, in the formatted text and in the Markdown view. */
export const noteSignKeys: Extension = Prec.highest(
  keymap.of([
    { key: "Enter", run: enterInQuote },
    { key: "Backspace", run: backspaceInQuote, shift: backspaceInQuote },
    { key: "Mod-Backspace", mac: "Alt-Backspace", run: backspaceInQuote },
    { mac: "Mod-Backspace", run: (view) => backspaceInQuote(view) || deleteToWords(view) },
    { mac: "Ctrl-h", run: backspaceInQuote },
    { key: "Delete", run: deleteBeforeSigns, shift: deleteBeforeSigns },
    { key: "Mod-Delete", mac: "Alt-Delete", run: deleteBeforeSigns },
    { mac: "Ctrl-d", run: deleteBeforeSigns },
    { mac: "Ctrl-k", run: deleteBeforeSigns },
  ]),
);
