/**
 * The keys that write and delete at the signs of a quote or a heading. They work in the formatted text, where the signs are
 * hidden (`note-signs.ts`), and in the Markdown view, so the same steps give the same text in both.
 */
import { completionStatus } from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import { insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import { type ChangeSpec, type EditorState, type Extension, type Line, Prec } from "@codemirror/state";
import { type Command, type EditorView, keymap } from "@codemirror/view";
import { blank, rowAt, type SignRow, typedSign, writingAt } from "./note-signs";

const singleCaret = ({ selection, readOnly }: EditorState) => !readOnly && selection.ranges.length === 1 && selection.main.empty;
/** Whether nothing but the signs of quotes stands on the line. */
const emptyQuote = ({ line, quotes }: SignRow) => quotes.length > 0 && blank(line.text.slice(quotes.at(-1)!.to - line.from));

/**
 * What keeps a line that leaves a quote out of it. Markdown counts the line below a quote to it as long as no empty line
 * stands between them, so one comes in; an empty last line of the quote becomes it. `index` counts from the outermost quote.
 */
export const setApart = (state: EditorState, { line, quotes, blocks }: SignRow, index: number): ChangeSpec[] => {
  if (line.number === 1 || blocks[index]! >= line.from) return [];
  const above = rowAt(state, state.doc.line(line.number - 1));
  // The signs of the quotes around it, which go on; a line may also stand in a quote without a sign.
  const outer = (line: Line, sign?: { from: number }) => (sign ? line.text.slice(0, sign.from - line.from).trimEnd() : "");
  if (above?.quotes[index] && emptyQuote(above))
    return [{ from: above.line.from + outer(above.line, above.quotes[index]).length, to: above.line.to }];
  return [{ from: line.from, insert: `${outer(line, quotes[index])}\n` }];
};

/** Takes a line out of its innermost quote, as one step to undo. */
const leaveQuote = (view: EditorView, row: SignRow, index: number, userEvent: string) => {
  const { state } = view;
  const sign = row.quotes[index]!;
  const change = state.changes([{ from: sign.from, to: sign.to }, ...setApart(state, row, index)]);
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

/** At the first letter of a line in a quote, and behind a part of a sign that was just typed. */
const backspaceInQuote: Command = (view) => {
  const { state } = view;
  if (!singleCaret(state)) return false;
  const { head } = state.selection.main;
  const at = writingAt(state);
  const line = state.doc.lineAt(at);
  const row = rowAt(state, line);
  const index = row ? row.quotes.findLastIndex(({ to }) => to === at) : -1;
  if (index >= 0) return leaveQuote(view, row!, index, "delete");
  if (at === head || at === line.from) return false;
  view.dispatch({
    changes: { from: at - 1, to: at },
    selection: { anchor: head - 1 },
    // What is left of the typed part can be taken back, too.
    effects: at - 1 > line.from ? typedSign.of(at - 1) : [],
    scrollIntoView: true,
    userEvent: "delete.backward",
  });
  return true;
};

/** Takes back a typed part of a sign, while the caret already stands at the words behind all signs. */
const takeBackSign: Command = (view) => writingAt(view.state) !== view.state.selection.main.head && backspaceInQuote(view);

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

/** Stands before the list keys: their Backspace takes the whole sign of a heading away when the caret stands behind it. */
export const typedSignKeys: Extension = Prec.highest(keymap.of([{ key: "Backspace", run: takeBackSign }]));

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
