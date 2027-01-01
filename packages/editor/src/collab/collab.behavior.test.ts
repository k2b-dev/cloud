import { describe, expect, test } from "bun:test";
import { isolateHistory } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";

describe("@k2b/editor/collab", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  const mount = async () => {
    const dom = createDomTestHarness();
    // lib0 captures document at import time, so load Yjs after the harness.
    const Y = await import("yjs");
    const { Awareness } = await import("y-protocols/awareness");
    const { collab } = await import("./index");
    const doc = new Y.Doc();
    const text = doc.getText("text");
    text.insert(0, "shared");
    const undoManager = new Y.UndoManager(text);
    const awareness = new Awareness(doc);
    const view = new EditorView({
      parent: dom.root,
      state: EditorState.create({ doc: text.toString(), extensions: collab({ text, undoManager, awareness }) }),
    });
    return {
      Y,
      doc,
      text,
      undoManager,
      awareness,
      view,
      type(insert: string, isolate?: "before" | "after" | "full") {
        const at = view.state.selection.main.head;
        view.dispatch({
          changes: { from: at, insert },
          selection: { anchor: at + insert.length },
          userEvent: "input.type",
          annotations: isolate ? isolateHistory.of(isolate) : [],
        });
      },
      [Symbol.dispose]() {
        view.destroy();
        awareness.destroy();
        doc.destroy();
        dom.cleanup();
      },
    };
  };

  test("what follows a grouped step at once is a step of its own, also when the group held a single edit", async () => {
    using page = await mount();
    const { groupUndoSteps } = await import("./index");
    page.undoManager.captureTimeout = Number.POSITIVE_INFINITY;
    page.view.dispatch({ selection: { anchor: 6 } });
    const close = groupUndoSteps(page.undoManager);
    page.type(" cell");
    close();
    page.type(" text");
    page.undoManager.undo();
    expect(page.text.toString()).toBe("shared cell");
    page.undoManager.undo();
    expect(page.text.toString()).toBe("shared");
  });

  test("an undo takes back the step around a change without a step, and leaves that change", async () => {
    using page = await mount();
    const { groupUndoSteps, withoutUndoStep } = await import("./index");
    page.undoManager.captureTimeout = Number.POSITIVE_INFINITY;
    page.view.dispatch({ selection: { anchor: 6 } });
    const close = groupUndoSteps(page.undoManager);
    page.type(" one");
    withoutUndoStep(page.undoManager, () => page.view.dispatch({ changes: { from: 0, insert: "stays " } }));
    page.type(" two");
    close();
    page.undoManager.undo();
    expect(page.text.toString()).toBe("stays shared");
    page.undoManager.redo();
    expect(page.text.toString()).toBe("stays shared one two");
  });

  test("an empty line that the editor adds to a typed letter does not end the undo step, and a line break of its own does", async () => {
    using page = await mount();
    page.undoManager.captureTimeout = Number.POSITIVE_INFINITY;
    page.view.dispatch({ selection: { anchor: 6 } });
    for (const letters of ["\n\na", "b", "\n", "c"]) page.type(letters);
    page.undoManager.undo();
    expect(page.text.toString()).toBe("shared");
    page.view.dispatch({ changes: { from: 6, insert: "a" }, selection: { anchor: 7 }, userEvent: "input.type" });
    page.view.dispatch({ changes: { from: 7, insert: "\n" }, selection: { anchor: 8 }, userEvent: "input" });
    page.type("b");
    for (const text of ["shareda\n", "shareda", "shared"]) {
      page.undoManager.undo();
      expect(page.text.toString()).toBe(text);
    }
  });

  test("local typing reaches the shared text and remote changes reach the view", async () => {
    using page = await mount();
    page.view.dispatch({ selection: { anchor: 6 } });
    page.type("!");
    expect(page.text.toString()).toBe("shared!");
    page.doc.transact(() => page.text.insert(0, "a "), "remote");
    expect(page.view.state.doc.toString()).toBe("a shared!");
  });

  test("a history boundary in CodeMirror closes the Yjs undo step, so one undo removes one step", async () => {
    using page = await mount();
    page.view.dispatch({ selection: { anchor: 6 } });
    page.type(" one");
    page.type(" two", "before");
    page.undoManager.undo();
    expect(page.text.toString()).toBe("shared one");
    page.undoManager.undo();
    expect(page.text.toString()).toBe("shared");
  });

  test("the editor publishes its cursor as relative positions in the shared text", async () => {
    using page = await mount();
    page.view.focus();
    page.view.dispatch({ selection: { anchor: 2, head: 4 } });
    const cursor: unknown = page.awareness.getLocalState()?.cursor;
    if (!cursor || typeof cursor !== "object" || !("anchor" in cursor) || !("head" in cursor)) throw new Error("No cursor");
    const head = page.Y.createAbsolutePositionFromRelativePosition(page.Y.createRelativePositionFromJSON(cursor.head), page.doc);
    expect(head?.index).toBe(4);
  });

  test("focus in another field withdraws the cursor, and returning publishes the current selection", async () => {
    using page = await mount();
    const head = () => {
      const cursor: unknown = page.awareness.getLocalState()?.cursor;
      if (!cursor || typeof cursor !== "object" || !("head" in cursor)) return null;
      return page.Y.createAbsolutePositionFromRelativePosition(page.Y.createRelativePositionFromJSON(cursor.head), page.doc)?.index;
    };
    page.view.focus();
    page.view.dispatch({ selection: { anchor: 2, head: 4 } });
    expect(head()).toBe(4);
    // Another editor on this awareness redraws when the cursor goes; it may be the editor that is updating right now.
    page.awareness.on("change", () => {
      if (page.awareness.getLocalState()?.cursor === null) page.view.dispatch({});
    });

    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    // CodeMirror reports a focus change after 10 ms.
    await Bun.sleep(30);
    expect(page.view.hasFocus).toBe(false);
    expect(page.awareness.getLocalState()?.cursor).toBeNull();

    page.view.dispatch({ selection: { anchor: 5 } });
    page.view.focus();
    await Bun.sleep(30);
    expect(head()).toBe(5);

    // Focus in a control inside the editor, such as a table cell that publishes its own cursor, keeps the cursor.
    const cell = document.createElement("button");
    page.view.dom.append(cell);
    cell.focus();
    await Bun.sleep(30);
    page.view.dispatch({ changes: { from: 0, insert: "a" } });
    expect(page.view.hasFocus).toBe(false);
    expect(page.awareness.getLocalState()?.cursor).not.toBeNull();
  });
});
