/**
 * Quotes and headings of a note whose signs stay in the text but are never seen (#7804). Every key gives the same text in
 * the formatted text and in the Markdown view, and each is one step to undo.
 */
import { describe, expect, test } from "bun:test";
import { history, undo } from "@codemirror/commands";
import { forceParsing } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { Decoration, EditorView, runScopeHandlers } from "@codemirror/view";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../packages/ui/test/dom";

// Notebook block scanners load UI browser exports after DOM globals exist.
const loading = createDomTestHarness();
const { basicExtensions, listCommandsExtension, listsExtension, markdownExtension, markupExtension } = await import("@k2b/editor/markdown");
const { notebookListOptions } = await import("./notebook-options");
const { drawsHeadingSign, noteSigns } = await import("./note-signs");
const { noteSignKeys, typedSignKeys } = await import("./note-sign-keys");
loading.cleanup();

/** `|` is the caret; two of them are a selection. */
const mount = (marked: string, rich: boolean) => {
  const dom = createDomTestHarness();
  const parts = marked.split("|");
  const doc = parts.join("");
  const anchor = parts.length > 1 ? parts[0]!.length : 0;
  const head = parts.length > 2 ? anchor + parts[1]!.length : anchor;
  const view = new EditorView({
    parent: dom.root,
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        basicExtensions(),
        markdownExtension(),
        typedSignKeys,
        listCommandsExtension(notebookListOptions),
        noteSignKeys,
        rich ? [listsExtension(notebookListOptions), markupExtension({ headingDrawn: drawsHeadingSign }), noteSigns()] : [],
      ],
    }),
  });
  forceParsing(view, doc.length, 5000);
  view.dispatch({ selection: { anchor, head } });
  const marks = () => {
    const { from, to, empty } = view.state.selection.main;
    const text = view.state.doc.toString();
    return empty ? `${text.slice(0, from)}|${text.slice(from)}` : `${text.slice(0, from)}|${text.slice(from, to)}|${text.slice(to)}`;
  };
  const press = (key: string) => {
    const keyCode = { Enter: 13, Backspace: 8, Delete: 46, ArrowLeft: 37 }[key];
    runScopeHandlers(view, new KeyboardEvent("keydown", { key, keyCode } as KeyboardEventInit), "editor");
  };
  /** One letter after the other, each through the editor's own handlers. */
  const type = (text: string) => {
    for (const letter of text) {
      const { from, to } = view.state.selection.main;
      const insert = () => view.state.update(view.state.replaceSelection(letter), { userEvent: "input.type" });
      if (!view.state.facet(EditorView.inputHandler).some((handler) => handler(view, from, to, letter, insert))) view.dispatch(insert());
      forceParsing(view, view.state.doc.length, 5000);
    }
  };
  return {
    view,
    marks,
    press,
    type,
    [Symbol.dispose]() {
      view.destroy();
      dom.cleanup();
    },
  };
};

/** What the formatted text draws: each line with its classes, and `·` for hidden signs. */
const drawing = (note: string) => {
  using editor = mount(note, true);
  const { state } = editor.view;
  const lines = new Map<number, string[]>();
  const hidden: [from: number, to: number][] = [];
  for (const set of state.facet(EditorView.decorations)) {
    if (typeof set === "function") continue;
    for (let cursor = set.iter(); cursor.value; cursor.next()) {
      const { class: name, attributes, widget } = cursor.value.spec;
      if (cursor.from < cursor.to) {
        if (widget?.constructor.name === "SignWidget") hidden.push([cursor.from, cursor.to]);
        continue;
      }
      if (!/^nb-/.test(name ?? "")) continue;
      const quotes = attributes?.style?.match(/--nb-quotes: (\d)/)?.[1];
      const at = state.doc.lineAt(cursor.from).number;
      lines.set(at, [...(lines.get(at) ?? []), quotes ? `${name} ${quotes}` : name]);
    }
  }
  return state.doc
    .toString()
    .split("\n")
    .map((_, index) => {
      const line = state.doc.line(index + 1);
      let text = "";
      for (let at = line.from; at < line.to; at++) {
        const sign = hidden.find(([from, to]) => from <= at && at < to);
        if (!sign) text += state.sliceDoc(at, at + 1);
        else if (sign[0] === at) text += "·";
      }
      const classes = (lines.get(index + 1) ?? []).join(" ").replaceAll("nb-", "");
      return classes ? `${text} [${classes}]` : text;
    });
};

describe("the signs of quotes and headings", () => {
  if (isServer) {
    test.skip("the signs need browser export conditions", () => {});
    return;
  }

  test.each([
    ["a quote", "> a\n> b", ["·a [quote-line quote-first 1]", "·b [quote-line quote-last 1]"]],
    [
      "a quote in a quote",
      "> a\n> > b\n>\n> c",
      ["·a [quote-line quote-first 1]", "·b [quote-line 2]", "· [quote-line 1]", "·c [quote-line quote-last 1]"],
    ],
    ["a line of a quote without a sign", "> a\nb", ["·a [quote-line quote-first 1]", "b [quote-line quote-last 1]"]],
    ["a list in a quote", "> - a\n>   b", ["·- a [quote-line quote-first 1]", "·  b [quote-line quote-last 1]"]],
    ["a quote in a list", "- > a\n  > b", ["- ·a [quote-line quote-first 1]", "·b [quote-line quote-last 1]"]],
    ["a box", "> [!note]\n> a", ["> [!note]", "> a"]],
    ["code", "```\n> a\n## b\n```", ["```", "> a", "## b", "```"]],
    ["the source of a block", ":::data\n# a\n> b\n:::", [":::data", "# a", "> b", ":::"]],
  ] as const)("draws %s", (_name, note, lines) => {
    expect(drawing(note)).toEqual([...lines]);
  });

  test("a heading has its room, and the title none", () => {
    expect(drawing("# Title\n\nText\n\n## One\n\n### Two\nText\n\n## Three\n\n\nText\n## Four")).toEqual([
      "# Title [heading-line heading-line-1]",
      "",
      "Text",
      "",
      "·One [heading-line heading-line-2 heading-above below-blank]",
      " [heading-gap heading-gap-2]",
      "·Two [heading-line heading-line-3 heading-above below-2 heading-below]",
      "Text",
      "",
      "·Three [heading-line heading-line-2 heading-above below-blank heading-below]",
      "",
      "",
      "Text",
      "·Four [heading-line heading-line-2 heading-above]",
    ]);
  });

  test.each([
    ["Enter goes on with the quote", "> a|", "Enter", "> a\n> |"],
    ["Enter in the middle", "> a|b", "Enter", "> a\n> |b"],
    ["Enter at the first letter", "> |ab", "Enter", ">\n> |ab"],
    ["Enter in a quote in a quote", "> > a|", "Enter", "> > a\n> > |"],
    ["Enter in an empty last line", "> a\n> |", "Enter", "> a\n\n|"],
    ["Enter in an empty last line before text", "> a\n> |\n\nb", "Enter", "> a\n\n|\n\nb"],
    ["Enter in two empty last lines", "> a\n> \n> |", "Enter", "> a\n\n|"],
    ["Enter in an empty last line of the inner quote", "> > a\n> > |", "Enter", "> > a\n>\n> |"],
    ["Enter in an empty line between two others", "> a\n> |\n> b", "Enter", "> a\n>\n> |\n> b"],
    ["Enter in a list in a quote", "> - a|", "Enter", "> - a\n> - |"],
    ["Enter in a quote in a list", "- > a|", "Enter", "- > a\n  > |"],
    ["Enter in an empty last line of a quote in a list", "- > a\n  > |", "Enter", "- > a\n\n  |"],
    ["Enter in code in a quote", "> ```\n> a|\n> ```", "Enter", "> ```\n> a\n> |\n> ```"],
    ["Backspace in the first line", "> |a", "Backspace", "|a"],
    ["Backspace in a later line", "> a\n> |b", "Backspace", "> a\n\n|b"],
    ["Backspace below an empty line of the quote", "> a\n>\n> |b", "Backspace", "> a\n\n|b"],
    ["Backspace between two lines", "> a\n> |b\n> c", "Backspace", "> a\n\n|b\n> c"],
    ["Backspace in the inner quote", "> > a\n> > |b", "Backspace", "> > a\n>\n> |b"],
    ["Backspace in an empty quote", "> |", "Backspace", "|"],
    ["Backspace in a quote in a list", "- > |a", "Backspace", "- |a"],
    ["Backspace at a heading in a quote", "> ## |a", "Backspace", "> |a"],
    ["Backspace behind a letter", "> ab|", "Backspace", "> a|"],
    ["Delete at the end of a line", "> a|\n> b", "Delete", "> a|b"],
    ["Delete before a quote", "a|\n> b", "Delete", "a|b"],
    ["Delete before a heading", "a|\n## b", "Delete", "a|b"],
    ["Delete in an empty line before a quote", "a\n|\n> b", "Delete", "a\n|> b"],
  ] as const)("%s", (_name, before, key, after) => {
    for (const rich of [true, false]) {
      using editor = mount(before, rich);
      const { view, marks, press } = editor;
      const start = view.state.doc.toString();
      press(key);
      // The formatted text has no place in front of the hidden signs.
      expect(marks(), rich ? "formatted" : "Markdown").toBe(rich ? after.replace("|> ", "> |") : after);
      undo(view);
      expect(view.state.doc.toString()).toBe(start);
    }
  });

  test.each([
    ["in front of the signs", "|> a", "> |a"],
    ["in the signs", ">| a", "> |a"],
    ["in the signs of a quote in a quote", "> |> a", "> > |a"],
    ["in front of a heading", "a\n|## b", "a\n## |b"],
    ["in the first letter of the title", "|# a", "|# a"],
    ["in front of a box", "|> [!note]\n> a", "|> [!note]\n> a"],
    ["from the signs on", "|> a|b", "> |a|b"],
    ["into the signs", "a|b\n>| c", "a|b\n> |c"],
    ["whole lines", "|> a\n|b", "|> a\n|b"],
    ["whole lines above a quote", "|a\n\n|> b", "|a\n\n|> b"],
    ["from the middle of a line above a quote", "a|b\n|> c", "a|b\n> |c"],
    ["over the signs of a quote alone", "|> |a", "> |a"],
    ["over the signs of a quote in a quote alone", "a\n|> > |b", "a\n> > |b"],
    ["over the signs of a heading alone", "a\n|## |b", "a\n## |b"],
    ["over the last line", "a\n|> b|", "a\n> |b|"],
  ] as const)("the caret %s goes to the words", (_name, before, after) => {
    using editor = mount(before, true);
    expect(editor.marks()).toBe(after);
  });

  test("three clicks choose the words of a line in a quote", () => {
    using editor = mount("> a\n> b", true);
    editor.view.dispatch({ selection: EditorSelection.range(0, 4), userEvent: "select.pointer" });
    expect(editor.marks()).toBe("> |a|\n> b");
    using above = mount("a\n> b", true);
    above.view.dispatch({ selection: EditorSelection.range(0, 2), userEvent: "select.pointer" });
    expect(above.marks()).toBe("|a|\n> b");
  });

  // The browser reports its own selection once more after the mouse, as a plain one.
  test.each(["select.pointer", "select"])("whole lines chosen above a quote leave it its sign, %s", (userEvent) => {
    using editor = mount("a\n\n> b", true);
    editor.view.dispatch({ selection: EditorSelection.range(0, 5), userEvent });
    expect(editor.marks()).toBe("|a\n\n|> b");
  });

  test("Shift and Home at the first letter choose nothing, and from the end the words", () => {
    for (const [before, after] of [
      ["a\n> |b", "a\n> |b"],
      ["a\n> b|", "a\n> |b|"],
      ["a\n## |b\nc", "a\n## |b\nc"],
      ["a\n## b|\nc", "a\n## |b|\nc"],
    ] as const) {
      using editor = mount(before, true);
      const { view } = editor;
      const { head } = view.state.selection.main;
      view.dispatch({ selection: { anchor: head, head: view.state.doc.lineAt(head).from }, userEvent: "select" });
      expect(editor.marks(), before).toBe(after);
    }
  });

  // What is typed in front of signs goes on there, although the caret already stands at the words behind them.
  test.each([
    ["a sign above a quote", "|a\n\n|> b", ["> "], "> > b"],
    ["a sign above a quote in a quote", "|a\n|> > b", ["> "], "> > > b"],
    ["two signs", "|a\n|> b", ["> > "], "> > > b"],
    ["two signs without a space", "|a\n|> b", [">>"], ">>> b"],
    ["the sign of a heading above a quote", "|a\n|> b", ["## "], "## > b"],
    ["a sign above a heading", "|a\n|## b", ["> "], "> ## b"],
    ["the sign of a heading above a heading", "|a\n|## b", ["# "], "# ## b"],
    ["the sign of a heading in front of the title", "|# a", ["# "], "# # a"],
    ["a sign that is taken back", "|a\n|> b", [">", "Backspace"], "> b"],
    ["a sign with its space that is taken back", "|a\n|> b", ["> ", "Backspace"], "> b"],
    ["the sign of a heading that is taken back", "# Title\n\n|a\n|## b", ["#", "Backspace"], "# Title\n\n## b"],
    ["a part of the sign of a heading that is taken back", "# Title\n\n|a\n|## b", ["##", "Backspace"], "# Title\n\n### b"],
    ["both parts of it", "# Title\n\n|a\n|## b", ["##", "Backspace", "Backspace"], "# Title\n\n## b"],
    ["empty lines above the title", "|# a", ["Enter", "Enter", "Enter"], "\n\n\n# a"],
    ["empty lines above the title that are taken back", "|# a", ["Enter", "Enter", "Backspace", "Backspace", "Backspace"], "# a"],
    ["empty lines in place of a line above a heading", "# Title\n\n|a\n|## b", ["Enter", "Enter"], "# Title\n\n\n\n## b"],
    ["empty lines in place of a line above a quote", "|a\n|> b", ["Enter", "Enter"], "\n\n> b"],
    ["an empty line, then a sign", "|# a", ["Enter", "> "], "\n> # a"],
  ] as const)("%s, as in the Markdown view", (_name, before, steps, after) => {
    for (const rich of [true, false]) {
      using editor = mount(before, rich);
      for (const step of steps)
        if (step === "Backspace" || step === "Enter") editor.press(step);
        else editor.type(step);
      expect(editor.view.state.doc.toString(), rich ? "formatted" : "Markdown").toBe(after);
    }
  });

  test.each(["> ", "#", "## ", ">"])("%j in front of signs, then Enter and Backspace, as in the Markdown view", (sign) => {
    for (const before of ["|# a", "|a\n|> b", "|a\n|## b", "|a\n|> - b", "c\n\n|a\n|> ## b"])
      for (const steps of [
        ["Enter"],
        ["Enter", "Enter"],
        ["Enter", "Backspace"],
        ["Backspace", "Backspace"],
        ["Enter", sign, "Enter"],
        ["Enter", "Enter", sign, "Backspace", "Backspace", "Backspace"],
      ]) {
        const [formatted, markdown] = [true, false].map((rich) => {
          using editor = mount(before, rich);
          for (const step of [sign, ...steps])
            if (step === "Backspace" || step === "Enter") editor.press(step);
            else editor.type(step);
          return editor.view.state.doc.toString();
        });
        expect(formatted, `${before}: ${steps.join(", ")}`).toBe(markdown!);
      }
  });

  test("a letter after an empty line above a heading goes to its words, and Backspace there never joins it with words above", () => {
    using typing = mount("|# a", true);
    typing.press("Enter");
    typing.type("x");
    expect(typing.marks()).toBe("\n# x|a");
    using back = mount("c\n|a\n|## b", true);
    back.press("Enter");
    back.press("Backspace");
    expect(back.marks()).toBe("c\n## |b");
    back.press("Backspace");
    expect(back.marks()).toBe("c\n|b");
  });

  test("after another step, a sign goes where the caret stands", () => {
    using editor = mount("|a\n|> bc", true);
    editor.type(">");
    editor.view.dispatch({ selection: { anchor: editor.view.state.doc.length } });
    editor.type(">");
    expect(editor.marks()).toBe(">> bc>|");
  });

  test("the arrow to the left goes from the first letter to the line above", () => {
    using editor = mount("a\n> |b", true);
    editor.press("ArrowLeft");
    expect(editor.marks()).toBe("a|\n> b");
  });

  test("another person adds a sign and takes it away, and the caret stays at its letter", () => {
    using editor = mount("a\n\n|b", true);
    editor.view.dispatch({ changes: { from: 3, insert: "> " } });
    expect(editor.marks()).toBe("a\n\n> |b");
    editor.view.dispatch({ changes: { from: 3, to: 5 } });
    expect(editor.marks()).toBe("a\n\n|b");
  });

  test("opening a note changes nothing in it", () => {
    const note = ">a\n>  b\n> > c\nd\n\n  ##  e ##\n\n- > f\n  > g\n";
    using editor = mount(note, true);
    expect(editor.view.state.doc.toString()).toBe(note);
  });

  test("an edit draws the same as opening the note it ends in", () => {
    const pieces = ["> ", "\n", "## ", "- ", "a", "\n\n", ">", "# ", "  ", "```\n", ":::", "===\n"];
    let seed = 7804;
    const next = (below: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * below);
    };
    using editor = mount("# Title\n\nText\n\n> a\n> > b\n\n## Two\n\nc\n\n- > d\n\n### Three\n", true);
    const { view } = editor;
    const drawn = (state: EditorState) =>
      state
        .facet(EditorView.decorations)
        .filter((set) => typeof set !== "function")
        .flatMap((set) => {
          const found: string[] = [];
          for (let cursor = set.iter(); cursor.value; cursor.next())
            if (cursor.value.spec.widget?.constructor.name === "SignWidget" || /^nb-/.test(cursor.value.spec.class ?? ""))
              found.push(`${cursor.from} ${cursor.to} ${cursor.value.spec.class} ${cursor.value.spec.attributes?.style}`);
          return found;
        });
    for (let step = 0; step < 400; step++) {
      const { length } = view.state.doc;
      const from = next(length + 1);
      const to = next(3) ? from : Math.min(length, from + next(6));
      view.dispatch({ changes: { from, to, insert: next(4) ? pieces[next(pieces.length)]! : "" } });
      forceParsing(view, view.state.doc.length, 5000);
      const text = view.state.doc.toString();
      using fresh = mount(text.replaceAll("|", ""), true);
      expect(drawn(view.state), JSON.stringify(text)).toEqual(drawn(fresh.view.state));
    }
  });

  test("a key in a long note draws only the blocks beside it anew", () => {
    const note = Array.from({ length: 400 }, (_, index) => `## Part ${index}\n\n> A quote\n> over two lines\n\nWords.\n\n`).join("");
    using editor = mount(note, true);
    const at = note.indexOf("Words", note.length / 2);
    let built = 0;
    const { replace } = Decoration;
    Decoration.replace = (spec) => {
      built++;
      return replace(spec);
    };
    try {
      editor.view.dispatch({ changes: { from: at, insert: "x" }, selection: { anchor: at + 1 } });
    } finally {
      Decoration.replace = replace;
    }
    expect(built).toBeLessThan(100);
  });
});
