import { Annotation, EditorSelection, EditorState, type Extension, Prec, StateField, type Text, Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { propertyBlockEnd } from "@k2b/editor/markdown/lib/property-block";

/** A change that gives a property its value (`NoteEditor`); only such a one of this person reaches the block. */
export const propertyWrite = Annotation.define<boolean>();

/** Where the note's text begins: behind the lines that hold its properties. 0 without any, or where no line follows them. */
export const propertiesEnd = (doc: Text): number => {
  if (doc.sliceString(0, 2) !== "@_") return 0;
  const text = doc.toString();
  const end = propertyBlockEnd(text);
  return text[end - 1] === "\n" ? end : 0;
};

type Lines = { end: number; hidden: DecorationSet };
const linesOf = (doc: Text): Lines => {
  const end = propertiesEnd(doc);
  return { end, hidden: end > 0 ? Decoration.set(Decoration.replace({ block: true }).range(0, end - 1)) : Decoration.none };
};

const lines = StateField.define<Lines>({
  create: ({ doc }) => linesOf(doc),
  // Without a block yet, one can also be completed further down, by somebody who writes it in the Markdown view.
  update: (value, { docChanged, startState, newDoc, changes }) =>
    !docChanged || (value.end > 0 && startState.doc.length > value.end && !changes.touchesRange(0, value.end + 1))
      ? value
      : linesOf(newDoc),
  provide: (field) => [
    EditorView.decorations.from(field, ({ hidden }) => hidden),
    EditorView.atomicRanges.of((view) => view.state.field(field).hidden),
  ],
});

/** The caret stands in the text, never in the hidden lines, whoever put it there. */
const caretBehind = EditorState.transactionFilter.of((transaction) => {
  if (!transaction.docChanged && !transaction.selection) return transaction;
  const end = propertiesEnd(transaction.newDoc);
  const selection = transaction.newSelection;
  if (end === 0 || selection.ranges.every(({ from }) => from >= end)) return transaction;
  const ranges = selection.ranges.map(({ anchor, head }) => EditorSelection.range(Math.max(anchor, end), Math.max(head, end)));
  return [transaction, { selection: EditorSelection.create(ranges, selection.mainIndex), sequential: true }];
});

/** What a person types or deletes in the text leaves the hidden lines alone, such as Backspace at its very beginning. */
const typedBehind = EditorState.changeFilter.of((transaction) => {
  const end = transaction.startState.field(lines).end;
  if (end === 0 || transaction.annotation(propertyWrite) || transaction.annotation(Transaction.remote)) return true;
  return transaction.isUserEvent("input") || transaction.isUserEvent("delete") || transaction.isUserEvent("move") ? [0, end] : true;
});

/**
 * A letter goes in where the caret stands. After a focus by the keyboard a browser can still have its own caret before
 * the hidden lines and write there, and `typedBehind` would drop the letter.
 */
const typedAtCaret = Prec.high(
  EditorView.inputHandler.of((view, from, to, text) => {
    const { end } = view.state.field(lines);
    if (from !== to || from >= end || view.state.selection.main.from < end) return false;
    view.dispatch({ ...view.state.replaceSelection(text), userEvent: "input.type", scrollIntoView: true });
    return true;
  }),
);

/** The formatted text does not show the lines that hold the note's properties: they stand as rows under its title. */
export const propertyLinesDrawn: Extension = lines;
export const propertyLinesExtension: Extension = [lines, caretBehind, typedBehind, typedAtCaret];
