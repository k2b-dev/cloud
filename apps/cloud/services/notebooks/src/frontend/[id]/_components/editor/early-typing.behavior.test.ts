/**
 * Letters typed before a note can be written in, while a second person changes it at random: the cases and rounds without a browser.
 * `early-clicks.browser.test.ts` runs some of the same rounds with a real press in a real page.
 */
import { expect, test } from "bun:test";
import { forceParsing } from "@codemirror/language";
import { ChangeSet, Compartment, EditorState, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { isServer } from "solid-js/web";
import { yCollab } from "y-codemirror.next";
import * as Y from "yjs";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import type { EarlyPos } from "./early-input";
import { chance, EVERYTHING, fenced, NEIGHBOURS, secondPerson, wrongPlace } from "./second-person.fixture";

// The editor's commands load the UI library, which needs a document.
const loading = createDomTestHarness();
const { groupUndoSteps, isolateYjsHistory } = await import("@k2b/editor/collab");
const { basicExtensions, markdownExtension } = await import("@k2b/editor/markdown");
const { changesBetween } = await import("../../../lib/yjs/lazy-collab");
const { startEarlyInput } = await import("./early-input");
const { followEarlyTyping } = await import("./early-typing");
loading.cleanup();

/** Opens a note, lets `place` be pressed and `letters` be typed there, and then brings what the second person saved. */
const opened = async (first: string, saved: string, place: EarlyPos, letters: string) => {
  const dom = createDomTestHarness();
  // CodeMirror asks for it while it measures.
  Reflect.set(globalThis, "Window", dom.window.constructor);
  const doc = new Y.Doc();
  const text = doc.getText("codemirror");
  text.insert(0, saved);
  const undoManager = new Y.UndoManager(text);
  const collab = new Compartment();
  let ready = false;
  const typing = followEarlyTyping({
    noteId: "note01",
    linesShown: Number.POSITIVE_INFINITY,
    port: () => dom.root,
    settling: () => !ready,
    writable: () => ready,
    groupUndo: () => groupUndoSteps(undoManager),
  });
  const view = new EditorView({
    parent: dom.root,
    state: EditorState.create({
      doc: first,
      extensions: [
        basicExtensions(),
        markdownExtension(),
        collab.of([]),
        isolateYjsHistory(undoManager),
        EditorView.updateListener.of(({ transactions }) => {
          for (const tr of transactions) if (tr.docChanged && !tr.annotation(Transaction.remote)) typing.moved(tr);
        }),
      ],
    }),
  });
  try {
    forceParsing(view, first.length, 5000);
    startEarlyInput("notebook-note-preview");
    typing.replay(view);
    const input = window.notebookEarlyInput!;
    input.write("note01", place, new MouseEvent("click"), () => view.dom);
    input.typing!.field.value = letters;
    // As `settleFirstEdits` in NoteEditor.tsx.
    if (saved !== first) {
      const changes = changesBetween(first, saved) ?? ChangeSet.of({ from: 0, to: first.length, insert: saved }, first.length);
      const selection = typing.arrives(changes, view.state.toText(saved));
      view.dispatch({ changes, selection, annotations: Transaction.remote.of(true) });
    }
    view.dispatch({ effects: collab.reconfigure(yCollab(text, null, { undoManager })) });
    ready = true;
    typing.replay(view);
    for (let tries = 0; tries < 100 && input.typing; tries++) await new Promise((resolve) => setTimeout(resolve));
    await Promise.resolve();
    const now = text.toString();
    undoManager.undo();
    return { now, undone: text.toString() };
  } finally {
    typing.stop();
    view.destroy();
    delete window.notebookEarlyInput;
    dom.cleanup();
    Reflect.deleteProperty(globalThis, "Window");
  }
};

const ROUNDS = 300;
if (isServer) test.skip("needs browser export conditions", () => {});
else {
  const note = (...blocks: string[]) => ["# Kopf", ...blocks, "Letzte Zeile."].join("\n\n");
  test.each(NEIGHBOURS)("letters never go into a line that somebody changed beside the pressed one: $what", async (neighbour) => {
    const { given, saved, typed, apart } = neighbour;
    const first = note(given);
    const pos = first.indexOf("Januar 2026") + "Januar ".length;
    const { now, undone } = await opened(first, note(saved), { pos, cell: given.startsWith("|") }, "QQ");
    expect(now).toBe(typed || apart ? note((typed ?? apart)!) : note(saved, "QQ"));
    expect(undone).toBe(note(saved));
  });

  test(`letters stand in the pressed line or in a paragraph of their own, in ${ROUNDS} rounds of chance`, async () => {
    const first = EVERYTHING.join("\n");
    const inside = fenced(EVERYTHING);
    const lines = EVERYTHING.flatMap((_, index) => (index && !inside[index] ? [index] : []));
    const failed: object[] = [];
    for (let seed = 1; seed <= ROUNDS; seed++) {
      const random = chance(seed);
      const line = lines[Math.floor(random() * lines.length)]!;
      const text = EVERYTHING[line]!;
      const letters = [...text.matchAll(/[\p{L}\p{N}]/gu)].map(({ index }) => index);
      const offset = letters[Math.floor(random() * letters.length)] ?? 0;
      const { lines: saved, steps } = secondPerson(EVERYTHING, random);
      const from = EVERYTHING.slice(0, line).join("\n").length + 1;
      const other = saved.map(({ text }) => text).join("\n");
      const { now, undone } = await opened(first, other, { pos: from + offset, cell: text.startsWith("|") }, "QQ");
      const wrong =
        wrongPlace(EVERYTHING, saved, { line, offset, apart: false }, now) ??
        (undone === other ? (now === other ? "the letters are lost" : null) : "one Undo is not enough");
      if (wrong) failed.push({ seed, steps, line, text, offset, wrong, now });
    }
    expect(failed).toEqual([]);
  }, 60_000);
}
