import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { history, undo } from "@codemirror/commands";
import { codeFolding, foldEffect, foldedRanges, forceParsing } from "@codemirror/language";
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
    state: EditorState.create({
      doc,
      extensions: [history(), codeFolding(), markdownExtension(), extension, EditorState.readOnly.of(readOnly)],
    }),
  });
  view = editor;
  forceParsing(editor, doc.length, 5000);
  editor.dispatch({ effects: refreshMarkdownDecorationsEffect.of() });
  const press = (key: string, shiftKey = false) => {
    const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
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
    /** An edit of somebody else: nobody here moved the caret for it. */
    theirs: (from: number, to: number, insert = "") =>
      editor.dispatch({ changes: { from, to, insert }, annotations: Transaction.addToHistory.of(false) }),
    type: (text: string) => editor.dispatch(editor.state.replaceSelection(text), { userEvent: "input.type" }),
    above: () => editor.dom.classList.contains("cm-block-above"),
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
    // A picture has no text.
    note.caret(from);
    note.view.dispatch(note.view.state.replaceSelection(""), { userEvent: "input.paste" });
    expect(note.text()).toBe(`Above\n${source}\npasted\nBelow`);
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

  test("a note that is nothing but the block keeps it at every key, and takes text above and below it", async () => {
    const note = await open(source, await extension());
    note.view.focus();
    for (const [key, marked] of [
      ["ArrowDown", 1],
      ["ArrowDown", 1],
      ["ArrowUp", 0],
      ["ArrowUp", 0],
      ["Backspace", 0],
      ["Delete", 1],
      ["ArrowLeft", 0],
      ["ArrowRight", 1],
      ["ArrowRight", 1],
      ["Escape", 1],
    ] as const) {
      note.press(key);
      expect(note.text()).toBe(source);
      expect(note.drawn().length).toBe(1);
      expect([key, note.marked(), note.above()]).toEqual([key, marked, marked === 0]);
    }
    note.press("Enter");
    expect(note.text()).toBe(`${source}\n`);
    note.press("Backspace");
    expect(note.marked()).toBe(1);
    note.press("ArrowUp");
    note.type("Intro");
    expect(note.text()).toBe(`Intro\n${source}\n`);
    note.type(" goes on");
    expect(note.text()).toBe(`Intro goes on\n${source}\n`);
    expect(note.drawn().length).toBe(1);
  });

  test("Enter above the first block makes a line there, and no edit there takes a line of its source", async () => {
    const note = await open(`${source}\nBelow`, await extension());
    expect(note.above()).toBe(true);
    note.view.dispatch({ changes: { from: 0, to: source.indexOf("\n") + 1 }, userEvent: "delete.line" });
    expect([note.text(), note.marked()]).toEqual([`${source}\nBelow`, 1]);
    note.caret(0);
    note.press("Enter");
    expect(note.text()).toBe(`\n${source}\nBelow`);
    expect(note.view.state.selection.main.head).toBe(0);
    expect(note.above()).toBe(false);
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

  test("Shift and an arrow select on from a marked block and back, and never show its source", async () => {
    const note = await open(doc, await extension());
    for (const [key, anchor, head, selected] of [
      ["ArrowRight", from, to, `${source}\n`],
      ["ArrowDown", from, to, `${source}\n`],
      ["ArrowLeft", from, to, `\n${source}`],
      ["ArrowUp", from, to, `\n${source}`],
      ["ArrowRight", 2, from, `ove\n${source}`],
      ["ArrowLeft", 2, to, "ove\n"],
      ["ArrowLeft", to + 3, to, `${source}\nBe`],
      ["ArrowRight", to + 3, from, "\nBe"],
    ] as const) {
      note.view.dispatch({ selection: { anchor, head }, userEvent: "select" });
      expect(note.press(key, true)).toBe(true);
      expect([key, note.selected()]).toEqual([key, selected]);
      expect([note.drawn().length, note.source()]).toEqual([1, null]);
    }
  });

  // Each edit of somebody else at the marked block: where, how many characters it takes, and what it writes.
  const edges: [name: string, at: number, length: number, insert: string][] = [
    ["a space behind it", to, 0, " "],
    ["a letter behind it", to, 0, "x"],
    ["its last character away", to - 1, 1, ""],
    ["its last line away", doc.lastIndexOf("\n", to), to - doc.lastIndexOf("\n", to), ""],
    ["a word in front of it", from, 0, "Hi"],
    ["a space in front of it", from, 0, " "],
    ["a name above it", from, 0, "@name\n"],
    ["its first character away", from, 1, ""],
    ["a word in the middle", from + source.indexOf("\n", source.indexOf("\n") + 1), 0, " more"],
  ];
  test.each(edges)("a marked block: somebody writes or takes %s, and nothing of the block is lost", async (_name, at, length, insert) => {
    const gone = doc.slice(at, at + length);
    for (const back of [false, true])
      for (const write of ["type", "Enter", "paste"]) {
        const note = await open(doc, await extension());
        note.caret(from);
        note.theirs(at, at + length, insert);
        if (back) note.theirs(at, at + insert.length, gone);
        const before = note.text();
        const drawn = note.drawn().length;
        // What shows a frame is marked and selected, and a text that is no block has a caret behind it.
        expect(note.marked()).toBe(drawn);
        expect(note.source()).toBeNull();
        const { main } = note.view.state.selection;
        expect(main.empty).toBe(drawn === 0);
        if (back) {
          expect(before).toBe(doc);
          expect(note.selected()).toBe(source);
        }
        if (write === "type") note.type("hello");
        else if (write === "paste") note.view.dispatch(note.view.state.replaceSelection("hello"), { userEvent: "input.paste" });
        else if (!note.press("Enter")) note.type("\n");
        const added = write === "Enter" ? "\n" : drawn ? "\nhello" : "hello";
        expect(note.text()).toBe(`${before.slice(0, main.to)}${added}${before.slice(main.to)}`);
        note.view.destroy();
      }
  });

  test("a marked block that somebody changes is removed whole, and one that somebody deletes leaves a caret", async () => {
    const note = await open(doc, await extension());
    note.caret(from);
    note.theirs(from, from + 1);
    note.theirs(from, from, source[0]);
    const middle = source.lastIndexOf("\n");
    note.theirs(from + middle, from + middle, "4");
    expect(note.selected()).toBe(`${source.slice(0, middle)}4${source.slice(middle)}`);
    note.press("Backspace");
    expect(note.text()).toBe("Above\n\nBelow");
    undo(note.view);
    note.theirs(from + middle, from + middle + 1);
    expect(note.text()).toBe(doc);
    note.caret(from);
    note.theirs(from, to);
    expect(note.view.state.selection.main).toMatchObject({ from, to: from });
    note.type("hello");
    expect(note.text()).toBe("Above\nhello\nBelow");
  });

  test("a block that somebody writes where the caret stands leaves the caret in the text beside it", async () => {
    const note = await open("Above\nBelow", await extension());
    note.caret(from);
    note.theirs(from, from, `${source}\n`);
    expect([note.drawn().length, note.marked()]).toEqual([1, 0]);
    expect(note.view.state.selection.main).toMatchObject({ from: to + 1, to: to + 1 });
  });

  test("a caret that comes to its edge marks it whole", async () => {
    const note = await open(doc, await extension());
    note.view.dispatch({ changes: { from: 0, to: from }, selection: { anchor: 0 }, userEvent: "delete.selection" });
    // Nothing is above it any more, so the caret can be seen there.
    expect([note.marked(), note.above()]).toEqual([0, true]);
    undo(note.view);
    note.view.dispatch({ changes: { from: 0, to: from - 1 }, selection: { anchor: 0 }, userEvent: "delete.selection" });
    note.caret(0);
    note.view.dispatch({ changes: { from: 0, insert: "One\nTwo" }, selection: { anchor: 7 }, userEvent: "input.type" });
    expect(note.text()).toBe(`One\nTwo\n${source}\nBelow`);
    note.view.dispatch({ changes: { from: 4, to: 8 }, selection: { anchor: 4 }, userEvent: "delete.selection" });
    expect(note.text()).toBe(`One\n${source}\nBelow`);
    expect(note.marked()).toBe(1);
    expect(note.selected()).toBe(source);
  });

  test("a block is marked alone: of several carets those on it go", async () => {
    const note = await open(`${doc}\nEnd`, await extension());
    note.view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(from + 2)], 1) });
    expect(note.marked()).toBe(0);
    note.view.dispatch(note.view.state.replaceSelection("x"), { userEvent: "input.type" });
    expect(note.text()).toBe(`Abxove\n${source}\nBelow\nEnd`);
  });

  test("no key reaches a block that is folded away, and a fold over a marked one ends the mark", async () => {
    const heading = "## Folded";
    const folded = `${heading}\nInside\n${source}`;
    const note = await open(`${folded}\n## Next\nEnd`, await extension());
    const fold = { from: heading.length, to: folded.length };
    note.caret(folded.length);
    expect(note.marked()).toBe(1);
    note.view.dispatch({ effects: foldEffect.of(fold) });
    expect(note.marked()).toBe(0);
    expect(note.view.state.selection.main).toMatchObject({ from: fold.from, to: fold.from });
    for (const [caret, keys] of [
      [fold.to + 1, ["Backspace", "ArrowUp", "ArrowLeft"]],
      [fold.from, ["Delete", "ArrowDown", "ArrowRight"]],
      [fold.to, ["Backspace", "Delete"]],
    ] as const)
      for (const key of keys) {
        note.caret(caret);
        expect(note.view.state.selection.main).toMatchObject({ from: caret, to: caret });
        expect(note.press(key)).toBe(false);
        expect(note.marked()).toBe(0);
      }
    // Text behind the dots gets a line below the block, and a deletion opens the section and marks it.
    note.caret(fold.to);
    note.type("hello");
    expect(note.text()).toBe(`${folded}\nhello\n## Next\nEnd`);
    undo(note.view);
    for (const [from, to] of [
      [fold.to - source.length, fold.to],
      [fold.to - 1, fold.to],
      [fold.to, fold.to + 1],
    ] as const) {
      note.view.dispatch({ effects: foldEffect.of(fold) });
      note.caret(fold.to);
      note.view.dispatch({ changes: { from, to }, userEvent: "delete.backward" });
      expect(note.text()).toBe(`${folded}\n## Next\nEnd`);
      expect([note.marked(), foldedRanges(note.view.state).size]).toEqual([1, 0]);
      note.caret(0);
    }
  });

  test("several carets, one of them behind a folded section that ends in the block, all go on writing", async () => {
    const folded = `## Folded\nInside\n${source}`;
    const note = await open(`Above\n\n${folded}`, [await extension(), EditorState.allowMultipleSelections.of(true)]);
    const start = "Above\n\n".length;
    note.view.dispatch({ effects: foldEffect.of({ from: start + "## Folded".length, to: start + folded.length }) });
    const carets = [EditorSelection.cursor("Above".length), EditorSelection.cursor(start + folded.length)];
    note.view.dispatch({ selection: EditorSelection.create(carets), userEvent: "select" });
    for (const letter of "hey") note.type(letter);
    expect(note.text()).toBe(`Abovehey\n\n${folded}\nhey`);
  });

  test("undo marks it again, also when somebody has changed an edge of it in between", async () => {
    for (const [at, length, insert] of [
      [to, 0, " "],
      [to - 1, 1, ""],
      [from, 1, ""],
      [from, 0, "Hi "],
    ] as const) {
      const note = await open(doc, await extension());
      note.caret(from);
      note.type("hello");
      note.theirs(at, at + length, insert);
      undo(note.view);
      const changed = doc.slice(0, at) + insert + doc.slice(at + length);
      expect(note.text()).toBe(changed);
      const { main } = note.view.state.selection;
      expect(note.marked()).toBe(note.drawn().length);
      expect(main.empty).toBe(note.drawn().length === 0);
      note.type("+");
      expect(note.text().replace(/\n?\+/, "")).toBe(changed);
      note.view.destroy();
    }
  });

  test("undo brings a removed block back whole, and a letter after it takes nothing of it, also when somebody wrote in its place", async () => {
    for (const insert of ["", "Hi", "Hi\n", "\nHi"]) {
      const note = await open(doc, await extension());
      note.caret(from);
      note.press("Backspace");
      expect(note.text()).toBe("Above\n\nBelow");
      note.theirs(from, from, insert);
      undo(note.view);
      const back = note.text();
      expect(back).toContain(source);
      expect(back.replace(source, "")).toBe(`Above\n${insert}\nBelow`);
      const { main } = note.view.state.selection;
      expect(note.marked()).toBe(main.empty ? 0 : 1);
      note.type("+");
      expect(note.text().replace(/\n?\+/, "")).toBe(back);
      note.view.destroy();
    }
  });

  test("a selection over text and the block takes it whole, also when somebody makes it longer", async () => {
    const note = await open(doc, await extension());
    note.view.dispatch({ selection: { anchor: 2, head: to }, userEvent: "select" });
    const lastLine = doc.lastIndexOf("\n", to - 1);
    note.theirs(lastLine, to, `4${source.slice(lastLine - from)}`);
    expect(note.selected()).toBe(`ove\n${source.slice(0, lastLine - from)}4${source.slice(lastLine - from)}`);
    note.type("x");
    expect(note.text()).toBe("Abx\nBelow");
  });

  test("a deletion that the browser makes on its own is a press like any other", async () => {
    const note = await open(doc, await extension());
    const erase = () => {
      const { main } = note.view.state.selection;
      const from = main.empty ? main.from - 1 : main.from;
      note.view.dispatch({ changes: { from, to: main.to }, selection: { anchor: from }, userEvent: "input.type" });
    };
    note.caret(to + 1);
    erase();
    expect([note.text(), note.marked()]).toEqual([doc, 1]);
    erase();
    expect(note.text()).toBe("Above\n\nBelow");
    undo(note.view);
    expect([note.text(), note.marked()]).toEqual([doc, 1]);
  });

  test("text and lines that would join its first or last line get a line of their own or stay where they are", async () => {
    const note = await open(doc, await extension());
    const change = (from: number, to: number, insert: string, userEvent: string) => {
      note.view.dispatch({ changes: { from, to, insert }, userEvent });
      const text = note.text();
      undo(note.view);
      expect(note.text()).toBe(doc);
      return text;
    };
    expect(change(from, from, "word", "input.drop")).toBe(`Above\nword\n${source}\nBelow`);
    expect(change(to, to, "word", "input.drop")).toBe(`Above\n${source}\nword\nBelow`);
    // Moving the line below up through the block would leave half of it.
    expect(change(from + 4, from + 4, "Below\n", "move.line")).toBe(doc);
    expect(change(from - 1, from, " ", "input.type")).toBe(`Above \n${source}\nBelow`);
  });

  test("dictated words get a line of their own and can be discarded", async () => {
    const { codeMirrorDictationTarget, dictationExtension } = await import("@k2b/ui/text-editor");
    const note = await open(`${doc}\nEnd`, [await extension(), dictationExtension()]);
    const dictation = codeMirrorDictationTarget(() => note.view);
    const place = { marked: from, above: from - 1 };
    for (const [caret, expected] of [
      [place.marked, `Above\n${source}\n One two\nBelow\nEnd`],
      [place.above, `Above One two\n${source}\nBelow\nEnd`],
    ] as const) {
      note.caret(caret);
      dictation.begin();
      dictation.insert("One");
      dictation.insert(" two");
      expect(note.text()).toBe(expected);
      dictation.discard();
      expect(note.text().replace("\n\n", "\n")).toBe(`${doc}\nEnd`);
      note.view.dispatch({ changes: { from: 0, to: note.view.state.doc.length, insert: `${doc}\nEnd` } });
    }
  });

  test("a template replaces the whole note, also while the block is marked", async () => {
    for (const caret of [0, from, to + 1]) {
      const note = await open(doc, await extension());
      note.caret(caret);
      note.view.dispatch({ changes: { from: 0, to: doc.length, insert: "# Other" }, userEvent: "input.template" });
      expect(note.text()).toBe("# Other");
      note.view.destroy();
    }
  });

  test("text over a selection that ends at a folded section leaves what is hidden", async () => {
    const start = `Above\n\n## Part\n\n${source}\n\n## Next`;
    const note = await open(start, await extension());
    const end = start.indexOf("## Part") + 7;
    note.view.dispatch({ effects: foldEffect.of({ from: end, to: start.indexOf("\n\n## Next") }) });
    note.view.dispatch({ selection: { anchor: end, head: 6 }, userEvent: "select" });
    note.view.contentDOM.dispatchEvent(
      Object.assign(new Event("beforeinput", { bubbles: true, cancelable: true }), { inputType: "insertText", data: "word" }),
    );
    expect(note.text()).toBe(`Above\nword\n\n${source}\n\n## Next`);
  });

  test("a selection is no old mark after somebody else has replaced the whole note", async () => {
    for (const next of [doc, "# Other\n\nText"]) {
      const note = await open(doc, await extension());
      note.caret(from);
      expect(note.marked()).toBe(1);
      note.type("x");
      note.theirs(0, note.text().length);
      note.theirs(0, 0, next);
      note.view.dispatch({ selection: { anchor: 0, head: next.length } });
      expect([note.selected(), note.marked()]).toEqual([next, 0]);
      note.view.destroy();
    }
  });

  test("a block's own menu changes its source, and the block stays as it was", async () => {
    const changed = "$$\nx\n$$";
    const note = await open(`Above\n${changed}\nBelow`, (await import("../katex")).katexExtension("en"));
    const { view: editor } = note;
    const write = (insert: string) => {
      const start = editor.state.doc.toString().indexOf("$$");
      const end = editor.state.doc.toString().lastIndexOf("$$") + 2;
      editor.dispatch({ changes: { from: start, to: end, insert }, userEvent: "input.block" });
    };
    note.caret(2);
    write("$$\ny\n$$");
    expect([note.text(), note.marked(), note.drawn().length]).toEqual(["Above\n$$\ny\n$$\nBelow", 0, 1]);
    editor.dispatch({ selection: { anchor: 6, head: 13 }, userEvent: "select" });
    expect(note.marked()).toBe(1);
    write("$$\nlonger\n$$");
    expect([note.text(), note.marked(), note.selected()]).toEqual(["Above\n$$\nlonger\n$$\nBelow", 1, "$$\nlonger\n$$"]);
    undo(editor);
    expect([note.text(), note.marked()]).toEqual(["Above\n$$\ny\n$$\nBelow", 1]);
  });

  test("an edit in a cell of a table leaves the marked block alone", async () => {
    const table = "\n\n| A | B |\n| - | - |\n| 1 | 2 |";
    const note = await open(`${doc}${table}`, await extension());
    note.caret(from);
    const cell = note.text().indexOf("| 2") + 2;
    note.view.dispatch({ changes: { from: cell, to: cell + 1 }, userEvent: "input.type.table" });
    expect(note.text()).toBe(`${doc}${table.replace("| 2 |", "|  |")}`);
  });

  test("a key that is held stops at the marked block, and a new press removes it", async () => {
    const note = await open(doc, await extension());
    const hold = (key: string, repeat: boolean) => {
      const event = new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true });
      note.view.contentDOM.dispatchEvent(event);
      return event.defaultPrevented;
    };
    note.caret(to + 1);
    expect(hold("Backspace", false)).toBe(true);
    for (let time = 0; time < 5; time++) expect(hold("Backspace", true)).toBe(true);
    expect([note.text(), note.marked()]).toEqual([doc, 1]);
    hold("Backspace", false);
    expect(note.text()).toBe("Above\n\nBelow");
  });

  test("a source that was opened with the button stays open through a moment without a block", async () => {
    const note = await open(doc, await extension());
    note.drawn()[0]!.querySelector<HTMLElement>(".cm-drawn-block__toggle > button")!.click();
    for (const [at, length] of [
      [to - 1, 1],
      [from, 1],
    ] as const) {
      const gone = doc.slice(at, at + length);
      note.theirs(at, at + length);
      note.caret(0);
      note.theirs(at, at, gone);
      expect(note.text()).toBe(doc);
      expect(note.drawn()).toEqual([]);
      expect(note.source()).not.toBeNull();
      note.caret(from + 1);
      note.caret(0);
      expect(note.source()).not.toBeNull();
    }
    note.source()!.click();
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

test("a marked block that somebody puts into an open source leaves a caret behind it, and is marked again once it is out", async () => {
  const { extension } = KINDS.data!;
  const first = ":::data\nweek: 3\n:::";
  const second = ":::data\nweek: 4\n:::";
  const note = await open(`${first}\n${second}\nBelow`, await extension());
  note.drawn()[0]!.querySelector<HTMLElement>(".cm-drawn-block__toggle > button")!.click();
  note.caret(first.length + 1);
  expect(note.selected()).toBe(second);
  note.theirs(first.length - 1, first.length);
  expect(note.drawn()).toEqual([]);
  expect(note.view.state.selection.main).toMatchObject({ from: first.length + second.length, to: first.length + second.length });
  note.theirs(first.length - 1, first.length - 1, ":");
  expect(note.marked()).toBe(1);
  expect(note.selected()).toBe(second);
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
