import { describe, expect, spyOn, test } from "bun:test";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { Decoration } from "@codemirror/view";
import type { Tree } from "@lezer/common";
import {
  cursorZoneStateField,
  holdsDecorations,
  isPointerSelectionTransaction,
  markdownEditorFocused,
  pointerSelectionHeld,
  pointerSelectionHoldEffect,
  refreshMarkdownDecorationsEffect,
  revealedSelection,
  selectionIntersectsRange,
  treeOrDocChanged,
} from "./cursor-zone-field";

describe("selectionIntersectsRange", () => {
  test("keeps empty cursor containment semantics", () => {
    expect(selectionIntersectsRange(EditorSelection.cursor(5), 3, 8)).toBe(true);
    expect(selectionIntersectsRange(EditorSelection.cursor(9), 3, 8)).toBe(false);
  });

  test("matches non-empty selections that overlap a range", () => {
    expect(selectionIntersectsRange(EditorSelection.range(0, 20), 3, 8)).toBe(true);
    expect(selectionIntersectsRange(EditorSelection.range(0, 3), 3, 8)).toBe(false);
    expect(selectionIntersectsRange(EditorSelection.range(8, 12), 3, 8)).toBe(false);
  });
});

describe("isPointerSelectionTransaction", () => {
  test("matches pointer-only selection transactions", () => {
    const state = EditorState.create({ doc: "hello" });

    expect(isPointerSelectionTransaction(state.update({ selection: { anchor: 1, head: 4 }, userEvent: "select.pointer" }))).toBe(true);
    expect(isPointerSelectionTransaction(state.update({ selection: { anchor: 1, head: 4 }, userEvent: "select" }))).toBe(false);
    expect(
      isPointerSelectionTransaction(
        state.update({ changes: { from: 1, insert: "!" }, selection: { anchor: 2 }, userEvent: "select.pointer" }),
      ),
    ).toBe(false);
  });
});

describe("treeOrDocChanged", () => {
  const doc = Array.from({ length: 400 }, (_, index) => `Paragraph ${index} with some ordinary prose.\n`).join("\n");

  test("ignores selection-only transactions and reports doc changes", () => {
    const state = EditorState.create({ doc, extensions: [markdown()] });
    expect(treeOrDocChanged(state.update({ selection: { anchor: 10 } }))).toBe(false);
    expect(treeOrDocChanged(state.update({ changes: { from: 0, insert: "# " } }))).toBe(true);
  });

  test("reports a later part of the syntax tree that arrives without a doc change", () => {
    const state = EditorState.create({ doc, extensions: [markdown()] });
    expect(syntaxTree(state).length).toBeLessThan(doc.length);
    expect(ensureSyntaxTree(state, doc.length, 5000)?.length).toBe(doc.length);
    expect(treeOrDocChanged(state.update({}))).toBe(true);
  });
});

describe("cursorZoneStateField in incremental mode", () => {
  const doc = Array.from({ length: 400 }, (_, index) => `Paragraph ${index} with some ordinary prose.\n`).join("\n");

  test("rebuilds when an edit also carries the syntax tree past its old end", () => {
    // CodeMirror parses an edit within a 20 ms budget; a frozen clock keeps a busy machine from cutting it short.
    const now = spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      // A field without marker syntax whose edits never look relevant: only a grown tree may rebuild it.
      const trees: Tree[] = [];
      const field = cursorZoneStateField(
        (state) => {
          trees.push(syntaxTree(state));
          return { decorations: Decoration.none, ranges: [], hasSyntax: false };
        },
        { changesMightAffectSyntax: () => false },
      );
      const state = EditorState.create({ doc, extensions: [markdown(), field] });
      expect(syntaxTree(state).length).toBeLessThan(doc.length);
      expect(trees).toHaveLength(1);

      // The parser has reached the end but not handed the tree over yet; the next edit carries it.
      expect(ensureSyntaxTree(state, doc.length, 5000)?.length).toBe(doc.length);
      const edited = state.update({ changes: { from: 10, insert: "x" } }).state;
      expect(syntaxTree(edited).length).toBe(edited.doc.length);
      expect(trees).toHaveLength(2);
      expect(trees[1]).toBe(syntaxTree(edited));

      // With the whole note parsed, plain edits keep skipping the rebuild, also at the end.
      const typed = edited.update({ changes: { from: 20, insert: "y" } }).state;
      const appended = typed.update({ changes: { from: typed.doc.length, insert: "z" } }).state;
      expect(syntaxTree(appended).length).toBe(appended.doc.length);
      expect(trees).toHaveLength(2);
    } finally {
      now.mockRestore();
    }
  });
});

describe("cursorZoneStateField and code", () => {
  /** Finds every `x!` outside of code, and is told that no edit matters. */
  const create = (doc: string, anchor: number) =>
    EditorState.create({
      doc,
      selection: { anchor },
      extensions: [markdown({ base: markdownLanguage }), markdownEditorFocused.init(() => true), marks],
    });
  let reads = 0;
  const marks = cursorZoneStateField(
    (state) => {
      reads++;
      const ranges = [...state.doc.toString().matchAll(/x!/g)]
        .map(({ index }) => ({ from: index, to: index + 2 }))
        .filter(({ from }) => !/Code/.test(syntaxTree(state).resolveInner(from, 1).name));
      return {
        decorations: Decoration.set(
          ranges
            .filter(({ from, to }) => !selectionIntersectsRange(revealedSelection(state)?.main, from, to))
            .map(({ from, to }) => Decoration.replace({}).range(from, to)),
        ),
        ranges,
        hasSyntax: ranges.length > 0,
      };
    },
    { changesMightAffectSyntax: () => false },
  );
  const drawn = (state: EditorState) => {
    const found: number[] = [];
    state.field(marks).decorations.between(0, state.doc.length, (from) => void found.push(from));
    return found;
  };

  test.each([
    ["a fence that opens far above", "words\n\nmore\n\nx! end\n", { from: 5, insert: "\n```" }],
    ["a fence that closes far above", "```\nwords\n\nmore\n\nx! end\n", { from: 9, insert: "\n```" }],
    ["a fence that is deleted", "```\nwords\n\nmore\n\nx! end\n", { from: 0, to: 4 }],
    ["a backtick that goes", "a `b\nx! c` d", { from: 2, to: 3 }],
    ["a backtick that comes", "a b\nx! c` d", { from: 2, insert: "`" }],
    ["a backslash", "a `b\nx! c` d", { from: 2, insert: "\\" }],
    ["an indent", "words\n\nx! end", { from: 7, insert: "    " }],
    ["an empty line above an indent", "words\n    x! end", { from: 5, insert: "\n" }],
    ["a comment that ends", "<b t='`\nx!'> ` x!", { from: 1, insert: " " }],
  ])("reads again after %s", (_name, doc, changes) => {
    const state = create(doc, 0).update({ changes }).state;
    expect(drawn(state)).toEqual(drawn(create(state.doc.toString(), state.selection.main.head)));
  });

  test("words beside code only move what is drawn", () => {
    const doc = "# Title\n\na `b` c x! `d`\n\n```\ncode\n```\n\nx! end https://example.com/a end\n";
    let state = create(doc, 0);
    reads = 0;
    for (const find of ["itle", "b`", "` c", " c", "ode", "nd https", "xample", " end\n"]) {
      const from = state.doc.toString().indexOf(find);
      state = state.update({ changes: { from, insert: "w" }, selection: { anchor: from + 1 } }).state;
      expect(drawn(state)).toEqual([...state.doc.toString().matchAll(/x!/g)].map(({ index }) => index));
    }
    expect(reads).toBe(0);
  });

  test("a caret that jumps away with an edit elsewhere hides the source it leaves", () => {
    const state = create("x! one\n\ntwo", 1);
    expect(drawn(state)).toEqual([]);
    expect(drawn(state.update({ changes: { from: 9, insert: "w" }, selection: { anchor: 10 } }).state)).toEqual([0]);
  });
});

describe("held pointer selection", () => {
  test("keeps decorations until release refresh rebuilds them", () => {
    const field = cursorZoneStateField((state) => ({
      decorations:
        state.selection.main.from < 8 && state.selection.main.to > 3
          ? Decoration.none
          : Decoration.set([Decoration.replace({}).range(3, 8)]),
      ranges: [{ from: 3, to: 8 }],
    }));
    const initial = EditorState.create({ doc: "a **bold** word", extensions: [pointerSelectionHeld, field] });
    const held = initial.update({ effects: pointerSelectionHoldEffect.of(true) }).state;
    const drag = held.update({ selection: { anchor: 0, head: 6 }, userEvent: "select.pointer" });
    expect(holdsDecorations(drag)).toBe(true);
    expect(drag.state.field(field)).toBe(initial.field(field));
    const released = drag.state.update({ effects: refreshMarkdownDecorationsEffect.of() }).state;
    expect(released.field(pointerSelectionHeld)).toBe(false);
    expect(released.field(field).decorations).toBe(Decoration.none);
  });

  test("still rebuilds for document changes while held", () => {
    let builds = 0;
    const field = cursorZoneStateField(() => {
      builds += 1;
      return { decorations: Decoration.none, ranges: [] };
    });
    const state = EditorState.create({ doc: "text", extensions: [pointerSelectionHeld, field] }).update({
      effects: pointerSelectionHoldEffect.of(true),
    }).state;
    const edit = state.update({ changes: { from: 0, insert: "!" }, userEvent: "select.pointer" });
    expect(holdsDecorations(edit)).toBe(false);
    expect(builds).toBe(2);
  });

  test("still rebuilds when the parser delivers a newer tree while held", () => {
    const doc = Array.from({ length: 400 }, (_, index) => `Paragraph ${index}.`).join("\n\n");
    let builds = 0;
    const field = cursorZoneStateField(() => {
      builds += 1;
      return { decorations: Decoration.none, ranges: [] };
    });
    const state = EditorState.create({ doc, extensions: [markdown(), pointerSelectionHeld, field] }).update({
      effects: pointerSelectionHoldEffect.of(true),
    }).state;
    expect(syntaxTree(state).length).toBeLessThan(doc.length);
    ensureSyntaxTree(state, doc.length, 5000);
    const parsed = state.update({}).state;
    expect(parsed.field(pointerSelectionHeld)).toBe(true);
    expect(builds).toBe(2);
  });
});
