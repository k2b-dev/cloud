import { type ChangeDesc, EditorState, type Extension, Facet, StateField, type Text, Transaction } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { strayPropertiesEnd } from "@k2b/editor/markdown/lib/property-block";
import { ySyncAnnotation } from "y-codemirror.next";

/**
 * The block of the properties belongs at the top. When somebody writes at the very start of the note while the first
 * value is on its way, the shared text can put the letters before the block. Nobody wrote it there, so the editor keeps
 * such a block in mind, and `NoteEditor` brings it back to the top. A block that a person writes further down is text.
 */
type Stray = {
  /** Where the block begins now. */
  at: number | null;
  /** This person's own undo or redo put the letters there. */
  own: boolean;
  /** How far the text from its start is new since the note was opened, whoever wrote it. */
  written: number;
};

const undoing = Facet.define<() => boolean>();

const begins = (doc: Text, at: number): boolean => doc.sliceString(at, at + 2) === "@_" && strayPropertiesEnd(doc.toString(), at) > 0;

const grown = (written: number, changes: ChangeDesc): number => {
  let end = changes.mapPos(written, -1);
  changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    if (fromB <= end) end = Math.max(end, toB);
  });
  return end;
};

const strayField = StateField.define<Stray>({
  create: () => ({ at: null, own: false, written: 0 }),
  update(value, transaction) {
    if (!transaction.docChanged) return value;
    const { changes, newDoc, startState } = transaction;
    const arrived = transaction.annotation(ySyncAnnotation) !== undefined || transaction.annotation(Transaction.remote) === true;
    const own = arrived && startState.facet(undoing).some((is) => is());
    const written = grown(value.written, changes);
    if (value.at !== null) {
      const at = changes.mapPos(value.at, 1);
      if (begins(newDoc, at)) return { ...value, at, written };
    }
    if (arrived) {
      // It stood at the top, and something came before it.
      const moved = startState.doc.sliceString(0, 2) === "@_" ? changes.mapPos(0, 1) : 0;
      if (begins(newDoc, moved)) return { at: moved, own, written };
      // It came in behind what somebody wrote at the same moment.
      let at: number | null = null;
      changes.iterChangedRanges((_fromA, _toA, fromB) => {
        if (at === null && fromB <= written && begins(newDoc, fromB)) at = fromB;
      });
      if (at !== null) return { at, own: false, written };
    }
    return { at: null, own: false, written };
  },
});

/** The block that waits for its way back to the top, and whether this person's own undo moved it. */
export const strayProperties = (state: EditorState): { at: number; own: boolean } | null => {
  const { at, own } = state.field(strayField);
  return at === null ? null : { at, own };
};

export const strayPropertiesExtension = (isUndoing: () => boolean): Extension => [strayField, undoing.of(isUndoing)];

const strayRange = (state: EditorState): [number, number] | null => {
  const { at } = state.field(strayField);
  return at === null ? null : [at, strayPropertiesEnd(state.doc.toString(), at)];
};

const hidden = EditorView.decorations.compute([strayField], (state) => {
  const range = strayRange(state);
  return range ? Decoration.set(Decoration.replace({}).range(...range)) : Decoration.none;
});

/** What a person types or deletes around the hidden lines leaves them alone. */
const typedAround = EditorState.changeFilter.of((transaction) => {
  const typed = transaction.isUserEvent("input") || transaction.isUserEvent("delete") || transaction.isUserEvent("move");
  return (typed && !transaction.annotation(Transaction.remote) && strayRange(transaction.startState)) || true;
});

/** The formatted text does not show the lines on their way back either. */
export const strayPropertiesHidden: Extension = [
  hidden,
  EditorView.atomicRanges.of((view) => {
    const range = strayRange(view.state);
    return range ? Decoration.set(Decoration.replace({}).range(...range)) : Decoration.none;
  }),
  typedAround,
];
