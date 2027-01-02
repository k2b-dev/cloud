import { expect, test } from "bun:test";
import * as T from "@k2b/ui/text-editor/model";
import * as Y from "yjs";
import { createStructuralFixture } from "../../../scripts/fixtures/shared-text-history";
import { createSharedTextActionHistory } from "../src/browser/shared-text-history";

test("whole-text replacement remains reversible after its own independent deletion was undone", async () => {
  const doc = new Y.Doc();
  const text = doc.getText("codemirror");
  text.insert(0, "abc");
  const manager = new Y.UndoManager(text);
  const history = createSharedTextActionHistory(doc, manager);
  try {
    text.delete(0, 3);
    text.insert(0, "xyz");
    expect(history.undoDepth()).toBe(1);
    manager.stopCapturing();
    text.delete(0, 3);
    expect(text.toString()).toBe("");
    await history.undo();
    expect(text.toString()).toBe("xyz");
    await history.undo();
    expect(text.toString()).toBe("abc");
    await history.redo();
    expect(text.toString()).toBe("xyz");
    await history.redo();
    expect(text.toString()).toBe("");
  } finally {
    history.dispose();
    manager.destroy();
    doc.destroy();
  }
});

test("a held deletion-only edit is acknowledged after a column move only together with the deletion in the new place", async () => {
  const f = createStructuralFixture("| A | B |\n| --- | --- |\n| x | y |");
  try {
    const base = f.peer.cursor;
    const vector = Y.encodeStateVector(f.peer.doc);
    f.peer.text.delete(f.peer.text.toString().indexOf("x"), 1);
    const delta = Y.encodeStateAsUpdate(f.peer.doc, vector);
    expect(Y.decodeUpdate(delta).structs).toHaveLength(0);
    await f.action(f.own, "moveColRight", 0, false);
    const count = f.events.length;
    expect((await f.accept(f.peer, delta, base)).status).toBe("accepted");
    // The change itself comes first. The exact bytes of the sender follow as the acknowledgement.
    expect(f.events).toHaveLength(count + 2);
    expect(f.events.at(-1)!.data.payload).toBe(Buffer.from(delta).toString("base64"));
    const after = (await f.canonical()).text!;
    expect(T.gridLine(T.findTables(after)[0]!, 1)!.cells.map((cell) => cell.text)).toEqual(["y", ""]);
    for (const replica of f.replicas) expect(replica.text.toString()).toBe(after);
  } finally {
    f.destroy();
  }
});
