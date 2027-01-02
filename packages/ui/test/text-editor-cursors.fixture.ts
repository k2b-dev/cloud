// A text that two people write at the same time. The second one is there before the editor opens.
import { yCollab } from "y-codemirror.next";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { createTextEditor } from "../src/text-editor/engine";

const doc = new Y.Doc();
const text = doc.getText("codemirror");
text.insert(0, "First line\nSecond line\nThird line");
const awareness = new Awareness(doc);
const theirs = new Y.Doc();
Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc));
const theirAwareness = new Awareness(theirs);
const move = (anchor: number, head = anchor) => {
  const at = (index: number) => Y.createRelativePositionFromTypeIndex(theirs.getText("codemirror"), index);
  theirAwareness.setLocalState({ user: { name: "Ada", color: "#0a7f5a" }, cursor: { anchor: at(anchor), head: at(head) } });
  applyAwarenessUpdate(awareness, encodeAwarenessUpdate(theirAwareness, [theirs.clientID]), "test");
};
move("First line\nSecond".length);

const history = new Y.UndoManager(text);
const editor = createTextEditor({
  parent: document.getElementById("root")!,
  label: "Text",
  doc: text.toString(),
  extensions: yCollab(text, awareness, { undoManager: history }),
  host: {
    maxLength: 2097152,
    maxPasteCells: 2000,
    cellLabel: (row, column) => `Row ${row}, column ${column}`,
    onError: console.error,
    onRecovery: console.warn,
    undo: () => history.undo(),
    redo: () => history.redo(),
    boundary: () => history.stopCapturing(),
  },
});
window.sharedCursors = {
  move,
  text: () => editor.view.state.doc.toString(),
  select: (anchor, head = anchor) => {
    editor.view.dispatch({ selection: { anchor, head } });
    editor.view.focus();
  },
  own: () => Boolean(awareness.getLocalState()?.cursor),
};
declare global {
  interface Window {
    sharedCursors: {
      /** The other person goes to a place, or selects a part. */
      move: (anchor: number, head?: number) => void;
      text: () => string;
      select: (anchor: number, head?: number) => void;
      /** Whether others can see where this person writes. */
      own: () => boolean;
    };
  }
}
