import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { history, undo } from "@codemirror/commands";
import { forceParsing } from "@codemirror/language";
import { EditorSelection, EditorState, type Extension, Transaction } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";
import { markdownExtension } from "../markdown";
import { placeMarkdownCaret, refreshMarkdownDecorationsEffect } from "./cursor-zone-field";

const KINDS: Record<string, { source: string; name: string; extension: () => Promise<Extension> }> = {
  data: {
    source: "@numbers\n:::data\nweek: 3\n:::",
    name: "Data: numbers",
    extension: async () => (await import("../data-blocks")).dataBlocksExtension("en"),
  },
  formula: {
    source: "$$\nE = mc^2\n$$",
    name: "Formula: E = mc^2",
    extension: async () => (await import("../katex")).katexExtension("en"),
  },
  diagram: {
    source: "```mermaid\ngraph LR\n  A --> B\n```",
    name: "Diagram",
    extension: async () => (await import("../mermaid")).mermaidExtension({ configuration: () => ({}), locale: "en" }),
  },
};

let dom: ReturnType<typeof createDomTestHarness>;
let view: EditorView | undefined;
beforeEach(() => {
  dom = createDomTestHarness();
});
afterEach(() => {
  view?.destroy();
  view = undefined;
  dom.cleanup();
});

const open = async (doc: string, extension: Extension, readOnly = false) => {
  const editor = new EditorView({
    parent: dom.root,
    state: EditorState.create({ doc, extensions: [history(), markdownExtension(), extension, EditorState.readOnly.of(readOnly)] }),
  });
  view = editor;
  forceParsing(editor, doc.length, 5000);
  editor.dispatch({ effects: refreshMarkdownDecorationsEffect.of() });
  const press = (key: string) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    return runScopeHandlers(editor, event, "editor");
  };
  return {
    view: editor,
    press,
    text: () => editor.state.doc.toString(),
    drawn: () => [...editor.contentDOM.querySelectorAll<HTMLElement>(".cm-drawn-block")],
    marked: () => editor.contentDOM.querySelectorAll(".cm-drawn-block--marked").length,
    source: () => editor.contentDOM.querySelector<HTMLElement>(".cm-block-source-toggle > button"),
    caret: (anchor: number) => editor.dispatch({ selection: { anchor }, userEvent: "select" }),
    selected: () => {
      const { from, to } = editor.state.selection.main;
      return editor.state.sliceDoc(from, to);
    },
  };
};

// Diagrams are drawn with Solid, which needs the browser's build of it.
const kinds = Object.entries(KINDS).filter(([kind]) => !isServer || kind !== "diagram");

describe.each(kinds)("%s block", (_kind, { source, name, extension }) => {
  const doc = `Above\n${source}\nBelow`;
  const from = "Above\n".length;
  const to = from + source.length;

  test("a caret that lands on it marks it and says its kind, and the element stays", async () => {
    const note = await open(doc, await extension());
    const [element] = note.drawn();
    expect(element!.getAttribute("aria-label")).toBe(name);
    for (const position of [from, from + 3, to]) {
      note.caret(0);
      expect(note.marked()).toBe(0);
      note.caret(position);
      expect(note.selected()).toBe(source);
      expect(note.marked()).toBe(1);
      expect(note.view.dom.querySelector(".cm-announced")!.textContent).toContain(name);
    }
    expect(note.drawn()).toEqual([element!]);
  });

  test("the first Backspace below and Delete above mark it, the second removes it, one undo brings it back", async () => {
    for (const [key, position] of [
      ["Backspace", to + 1],
      ["Delete", from - 1],
    ] as const) {
      const note = await open(doc, await extension());
      note.caret(position);
      expect(note.press(key)).toBe(true);
      expect(note.text()).toBe(doc);
      expect(note.marked()).toBe(1);
      expect(note.press(key)).toBe(true);
      expect(note.text()).toBe("Above\n\nBelow");
      undo(note.view);
      expect(note.text()).toBe(doc);
      expect(note.drawn().length).toBe(1);
      expect(note.marked()).toBe(1);
      note.view.destroy();
    }
  });

  test("the button opens the source until it is pressed again; Escape closes it and leaves the caret beside it", async () => {
    const note = await open(doc, await extension());
    note.drawn()[0]!.querySelector<HTMLElement>(".cm-drawn-block__toggle > button")!.click();
    expect(note.drawn()).toEqual([]);
    expect(note.view.state.selection.main.head).toBe(from);
    note.caret(0);
    expect(note.drawn()).toEqual([]);
    expect(note.source()!.getAttribute("aria-label")).toBe("Show source");
    note.source()!.click();
    expect(note.drawn().length).toBe(1);
    // The caret was elsewhere and stays there.
    expect(note.view.state.selection.main.head).toBe(0);

    note.drawn()[0]!.querySelector<HTMLElement>(".cm-drawn-block__toggle > button")!.click();
    expect(note.press("Escape")).toBe(true);
    expect(note.drawn().length).toBe(1);
    expect(note.view.state.selection.main.head).toBe(to + 1);
    expect(note.text()).toBe(doc);
  });

  test("writing on a marked block goes below it", async () => {
    const note = await open(doc, await extension());
    note.caret(from);
    note.view.dispatch(note.view.state.replaceSelection("pasted"), { userEvent: "input.paste" });
    expect(note.text()).toBe(`Above\n${source}\npasted\nBelow`);
    expect(note.view.state.selection.main.head).toBe(to + 1 + "pasted".length);
    expect(note.drawn().length).toBe(1);
    // A copy of the block itself, too.
    note.caret(from);
    note.view.dispatch(note.view.state.replaceSelection(source), { userEvent: "input.paste" });
    expect(note.text()).toBe(`Above\n${source}\n${source}\npasted\nBelow`);
    undo(note.view);
    note.caret(from);
    expect(note.press("Enter")).toBe(true);
    expect(note.text()).toBe(`Above\n${source}\n\npasted\nBelow`);
    expect(note.view.state.selection.main.head).toBe(to + 1);
  });

  test("a format around a marked block does nothing", async () => {
    const note = await open(doc, await extension());
    note.caret(from);
    note.view.dispatch({
      changes: [
        { from, insert: "**" },
        { from: to, insert: "**" },
      ],
      selection: { anchor: from + 2, head: to + 2 },
    });
    expect(note.text()).toBe(doc);
    expect(note.drawn().length).toBe(1);
  });

  test("two equal blocks stay two, and an edit above leaves both elements", async () => {
    const note = await open(`Above\n${source}\n${source}\nBelow`, await extension());
    const before = note.drawn();
    expect(before.length).toBe(2);
    note.caret(from);
    expect(note.drawn().map((element) => element.classList.contains("cm-drawn-block--marked"))).toEqual([true, false]);
    note.view.dispatch({ changes: { from: 0, insert: "Longer. " }, annotations: Transaction.remote.of(true) });
    expect(note.drawn()).toEqual(before);
    note.press("Delete");
    expect(note.text()).toBe(`Longer. Above\n\n${source}\nBelow`);
    expect(note.drawn()).toEqual([before[1]!]);
  });

  test("a note that is nothing but the block keeps it at every key, and takes text below it", async () => {
    const note = await open(source, await extension());
    note.view.focus();
    note.caret(0);
    for (const key of ["ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp", "ArrowLeft", "ArrowRight", "Escape"]) {
      note.press(key);
      expect(note.text()).toBe(source);
      expect(note.drawn().length).toBe(1);
      expect(note.marked()).toBe(1);
    }
    note.press("Enter");
    expect(note.text()).toBe(`${source}\n`);
    note.press("Backspace");
    expect(note.marked()).toBe(1);
  });

  test("a selection that ends inside the block takes it whole, so cutting leaves no half of it", async () => {
    const note = await open(doc, await extension());
    note.view.dispatch({ selection: { anchor: 2, head: from + 5 }, userEvent: "select.pointer" });
    expect(note.selected()).toBe(`ove\n${source}`);
    note.view.dispatch(note.view.state.replaceSelection(""), { userEvent: "delete.cut" });
    expect(note.text()).toBe("Ab\nBelow");
    undo(note.view);
    expect(note.text()).toBe(doc);
    expect(note.drawn().length).toBe(1);
  });

  test("the source stays open while somebody else changes it, and the caret stays at its word", async () => {
    const note = await open(doc, await extension());
    note.drawn()[0]!.querySelector<HTMLElement>(".cm-drawn-block__toggle > button")!.click();
    const lineEnd = doc.lastIndexOf("\n", to - 1);
    const place = lineEnd - 2;
    note.caret(place);
    const after = note.view.state.sliceDoc(place);
    note.view.dispatch({ changes: { from: lineEnd - 4, insert: "%%" }, annotations: Transaction.remote.of(true) });
    expect(note.drawn()).toEqual([]);
    expect(note.source()).not.toBeNull();
    expect(note.view.state.sliceDoc(note.view.state.selection.main.head)).toBe(after);
  });

  test("a block that is being written stays source until the caret leaves it", async () => {
    const note = await open("Above\n\nBelow", await extension());
    note.caret(from);
    note.view.dispatch({ changes: { from, insert: source }, selection: { anchor: to }, userEvent: "input.type" });
    expect(note.drawn()).toEqual([]);
    note.caret(0);
    expect(note.drawn().length).toBe(1);
  });

  test("a note that nobody can write in keeps the block and its button, and an open source stays open", async () => {
    const note = await open(doc, await extension(), true);
    note.caret(from);
    expect(note.marked()).toBe(0);
    expect(note.drawn().length).toBe(1);
    note.drawn()[0]!.querySelector<HTMLElement>(".cm-drawn-block__toggle > button")!.click();
    expect(note.source()).not.toBeNull();
    note.source()!.click();
    expect(note.drawn().length).toBe(1);
  });

  test("a search result inside shows the source for as long as it is selected", async () => {
    const note = await open(doc, await extension());
    note.view.dispatch({ selection: EditorSelection.single(from + 4, from + 6), userEvent: "select.search" });
    expect(note.drawn()).toEqual([]);
    note.caret(0);
    expect(note.drawn().length).toBe(1);
    note.view.dispatch({ selection: { anchor: from }, effects: placeMarkdownCaret.of() });
    expect(note.drawn()).toEqual([]);
  });
});

test("an edit in another line turns a block into text and text into a block", async () => {
  const { source, extension } = KINDS.data!;
  const note = await open(`Above\n\n${source}\n\nBelow`, await extension());
  note.view.dispatch({ changes: { from: 6, insert: "```\n" }, annotations: Transaction.remote.of(true) });
  expect(note.drawn()).toEqual([]);
  expect(note.source()).toBeNull();
  note.view.dispatch({ changes: { from: 6, to: 10 }, annotations: Transaction.remote.of(true) });
  expect(note.drawn().length).toBe(1);
});

test("the lines right below a table are its rows and no block, until a line is between them", async () => {
  const formula = "$$\nx\n$$";
  const table = "| A |\n| - |\n| 1 |";
  const note = await open(`${table}\n${formula}\nBelow`, await KINDS.formula!.extension());
  expect(note.drawn().length).toBe(0);
  note.view.dispatch({ changes: { from: table.length, insert: "\n" } });
  expect(note.drawn().length).toBe(1);
});
