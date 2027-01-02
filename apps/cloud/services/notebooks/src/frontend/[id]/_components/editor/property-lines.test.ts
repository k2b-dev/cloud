import { expect, test } from "bun:test";
import { EditorState, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { propertiesEnd, propertyLinesExtension, propertyWrite } from "./property-lines";

const BLOCK = "@_properties\n:::data\nstatus: open\n:::\n";
const note = (doc: string, anchor = doc.length) =>
  EditorState.create({ doc, selection: { anchor }, extensions: [propertyLinesExtension, EditorState.allowMultipleSelections.of(true)] });
/** How much of the text the formatted view leaves out. */
const hidden = (state: EditorState): number => {
  for (const set of state.facet(EditorView.decorations)) {
    const cursor = typeof set === "function" ? null : set.iter();
    if (cursor?.value) return cursor.to + 1;
  }
  return 0;
};

test("the lines are left out as soon as they are a block, whoever completes it, and stand again once it is none", () => {
  let state = note("# Plan\n");
  expect(hidden(state)).toBe(0);
  const remote = Transaction.remote.of(true);
  // Somebody types the block by hand, in the Markdown view.
  for (const [at, letter] of [...BLOCK].entries())
    state = state.update({ changes: { from: at, insert: letter }, annotations: remote }).state;
  expect([hidden(state), propertiesEnd(state.doc)]).toEqual([BLOCK.length, BLOCK.length]);
  state = state.update({ changes: { from: state.doc.length, insert: "Text" } }).state;
  expect(hidden(state)).toBe(BLOCK.length);
  state = state.update({ changes: { from: BLOCK.length - 4, to: BLOCK.length - 1 }, annotations: remote }).state;
  expect(hidden(state)).toBe(0);
  // A block that ends the text has no line to go on in, so it stays in sight.
  expect(hidden(note(BLOCK.trimEnd()))).toBe(0);
});

test("the caret and what a person types stay behind the lines; a value and another person's change reach them", () => {
  const state = note(`${BLOCK}# Plan\n`);
  const at = (next: EditorState) => [next.selection.main.anchor, next.selection.main.head];
  expect(at(state.update({ selection: { anchor: 0 } }).state)).toEqual([BLOCK.length, BLOCK.length]);
  expect(at(state.update({ selection: { anchor: state.doc.length, head: 3 } }).state)).toEqual([state.doc.length, BLOCK.length]);
  const typed = state.update({ changes: { from: BLOCK.length, to: state.doc.length, insert: "x" }, userEvent: "input.type" }).state;
  expect(typed.doc.toString()).toBe(`${BLOCK}x`);
  const erased = state.update({ changes: { from: 0, to: state.doc.length }, userEvent: "delete.selection" }).state;
  expect(erased.doc.toString()).toBe(BLOCK);
  const back = state.update({ changes: { from: BLOCK.length - 1, to: BLOCK.length }, userEvent: "delete.backward" }).state;
  expect(back.doc.toString()).toBe(state.doc.toString());
  for (const annotations of [propertyWrite.of(true), Transaction.remote.of(true)])
    expect(state.update({ changes: { from: 0, to: BLOCK.length }, annotations, userEvent: "input" }).state.doc.toString()).toBe("# Plan\n");
});
