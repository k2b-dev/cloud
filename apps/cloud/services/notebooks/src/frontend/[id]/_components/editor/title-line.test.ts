import { expect, test } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, type WidgetType } from "@codemirror/view";
import { headState, noteHeadHtml } from "../head/note-head";
import { noteHeadOf } from "../head/note-head.fixture";
import { titleLineExtension } from "./title-line";

const head = noteHeadHtml(headState(noteHeadOf("")), {
  now: "2026-10-01T00:00:00.000Z",
  timeZone: "UTC",
  locale: "en",
  notebookId: "book01",
});
const note = (doc: string) => EditorState.create({ doc, extensions: titleLineExtension(head, { rich: true }) });

/** The line that the head stands above or below, or nothing while there is none. */
const place = (state: EditorState): string | null => {
  for (const set of state.facet(EditorView.decorations)) {
    if (typeof set === "function") continue;
    for (const cursor = set.iter(); cursor.value; cursor.next()) {
      const widget: WidgetType | undefined = cursor.value.spec.widget;
      if (widget) return `${cursor.value.spec.side < 0 ? "above" : "below"} ${state.doc.lineAt(cursor.from).number}`;
    }
  }
  return null;
};
const type = (state: EditorState, insert: string) => {
  const { from, to } = state.selection.main;
  return state.update({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: "input.type" }).state;
};
const move = (state: EditorState, line: number) =>
  state.update({ selection: EditorSelection.cursor(state.doc.line(line).to), userEvent: "select" }).state;
const replace = (state: EditorState, from: number, to: number, insert: string, userEvent?: string) =>
  state.update({ changes: { from, to, insert }, userEvent }).state;

test("the head stands below the title and above a text without one", () => {
  for (const [text, where] of [
    ["", null],
    ["# Plan\n\nText", "below 1"],
    ["  # Plan\nText", "below 1"],
    ["# ", "below 1"],
    ["Plan\n===\nText", "below 2"],
    ["Text\n\n# Plan", "above 1"],
    ["\n# Plan", "above 1"],
    ["## Plan", "above 1"],
    ["- Plan\n===", "above 1"],
    ["@_properties\n:::data\nstatus: open\n:::\n# Plan\nText", "below 5"],
    ["@_properties\n:::data\nstatus: open\n:::\nText\n# Plan", "above 5"],
  ] as const)
    expect([text, place(note(text))]).toEqual([text, where]);
});

test("in a new note the head comes in below the first line, and goes above a text without a title once the caret has left it", () => {
  let state = type(note(""), "H");
  expect(place(state)).toBe("below 1");
  state = type(state, "ello");
  expect(place(state)).toBe("below 1");
  state = type(state, "\n");
  expect(place(state)).toBe("above 1");
  expect(place(type(state, "## One"))).toBe("above 1");
  // a title keeps it below
  state = type(type(note(""), "# Plan"), "\n");
  expect(place(state)).toBe("below 1");
});

test("while the person writes in the first line the head keeps its place, and then follows the text", () => {
  let state = replace(note("# Plan\nText"), 0, 2, "", "delete.backward");
  expect(place(state)).toBe("below 1");
  expect(place(move(state, 2))).toBe("above 1");
  // back again before the caret has left the line
  state = replace(state, 0, 0, "# ", "input.type");
  expect(place(move(state, 2))).toBe("below 1");
  state = replace(note("Plan\nText"), 0, 0, "# ", "input.type");
  expect(place(state)).toBe("above 1");
  expect(place(move(state, 2))).toBe("below 1");
});

test("what others write moves it at once", () => {
  expect(place(replace(note(""), 0, 0, "Hello\n\n## One"))).toBe("above 1");
  expect(place(replace(note("Hello"), 0, 0, "# "))).toBe("below 1");
  expect(place(replace(note("# Plan\nText"), 0, 2, ""))).toBe("above 1");
  expect(place(replace(note("Plan\nText"), 5, 5, "===\n"))).toBe("below 2");
});
