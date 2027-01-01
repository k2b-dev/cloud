import { isolateHistory } from "@codemirror/commands";
import { EditorState, type Extension, type Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { ySyncAnnotation } from "y-codemirror.next";
import { mergeDeleteSets, type UndoManager } from "yjs";

/**
 * A transaction's own history boundary; a local line break, such as Enter, is an undo step of its own. One that comes with
 * typed letters is not: an editor adds it, such as the empty line between a table and the text beside it.
 */
const isolation = (tr: Transaction) => {
  const explicit = tr.annotation(isolateHistory);
  if (
    explicit ||
    tr.annotation(ySyncAnnotation) ||
    !tr.isUserEvent("input") ||
    tr.isUserEvent("input.paste") ||
    tr.isUserEvent("input.type")
  )
    return explicit;
  let lineBreak = false;
  tr.changes.iterChanges((_from, _to, _fromB, _toB, text) => {
    if (text.lines > 1) lineBreak = true;
  });
  return lineBreak ? "full" : undefined;
};

/**
 * Honor CodeMirror's history boundaries in the Yjs undo stack: "before" and
 * "full" close the open undo item before yCollab sends the edit to Yjs, and
 * "after" and "full" close it once the edit is in Yjs.
 */
export const isolateYjsHistory = (undoManager: UndoManager): Extension => [
  EditorState.transactionExtender.of((tr) => {
    const isolate = isolation(tr);
    if (isolate === "before" || isolate === "full") undoManager.stopCapturing();
    return null;
  }),
  // Update listeners run after yCollab's view plugin wrote the transaction to Yjs.
  EditorView.updateListener.of((update) => {
    if (
      update.transactions.some((tr) => {
        const value = isolation(tr);
        return value === "after" || value === "full";
      })
    )
      undoManager.stopCapturing();
  }),
];

/**
 * Runs a change of this editor that no undo takes back, and that leaves every step as it is. Pass it as `withoutUndo` to the
 * table host of an editor in which several people write.
 */
export const withoutUndoStep = (undoManager: UndoManager, change: () => void): void => {
  const origins = [...undoManager.trackedOrigins];
  undoManager.trackedOrigins.clear();
  try {
    change();
  } finally {
    for (const origin of origins) undoManager.trackedOrigins.add(origin);
  }
};

/**
 * Opens an undo step in the Yjs undo stack; the returned function closes it. Everything this person did in between is
 * one step then, also after a pause. Pass it as `groupUndo` to the table host of an editor with formulas.
 */
export const groupUndoSteps = (undoManager: UndoManager): (() => void) => {
  undoManager.stopCapturing();
  const before = undoManager.undoStack.at(-1);
  return () => {
    // Also when there is nothing to join: what comes next is a step of its own.
    undoManager.stopCapturing();
    const { undoStack } = undoManager;
    const start = before ? undoStack.indexOf(before) + 1 : 0;
    // Without the step before it, an undo went further back and there is no telling where this one started.
    if (before && start === 0) return;
    const [first, ...rest] = undoStack.slice(start);
    if (!first || !rest.length) return;
    first.insertions = mergeDeleteSets([first, ...rest].map((step) => step.insertions));
    first.deletions = mergeDeleteSets([first, ...rest].map((step) => step.deletions));
    undoStack.length = start + 1;
  };
};
