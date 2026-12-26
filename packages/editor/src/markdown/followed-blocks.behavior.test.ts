import { describe, expect, test } from "bun:test";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type Extension, RangeSet } from "@codemirror/state";
import { type DecorationSet, EditorView } from "@codemirror/view";
import { createRoot } from "solid-js";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";
import { markdownEditorFocused } from "./_lib/cursor-zone-field";

const note = `# Title

Words with a -> arrow and #tag.

@costs
| Item | Price |
| --- | --- |
| Desk | 12 |

:::warning Budget
**Approve** the budget
before the kickoff.
:::

@project
:::data
status: planned
owner: Ada
:::

- first
  - inside
- [ ] task

@list
1. one
2. two

:::toc
min-depth: 1
:::

\`\`\`md
:::note
not a notice
:::
\`\`\`

<div>
:::note
inside html
:::
</div>

:::query
source: notes
:::

    indented code
@tail
– Last words | here
<a@b.de> and @tail too
-5 of 12`;

/** A small generator with a fixed seed, so every run makes the same edits. */
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const pieces = [
  "\n",
  ":::",
  ":::note\n",
  "@",
  "@x\n",
  "|",
  "-",
  "- ",
  "`",
  "```\n",
  "<div>",
  ">",
  " ",
  "    ",
  "#",
  "# ",
  "\n\n",
  "1. ",
  "–",
  "-5",
  " | ",
  "~",
  "...",
  "<a@b.de>",
];

describe("blocks followed through edits", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  const setup = async () => {
    const dom = createDomTestHarness();
    const [{ markdownExtension }, { infoBlocksExtension }, { namedBlocksExtension }, { dataBlocksExtension }, { listsExtension }] =
      await Promise.all([
        import("./markdown"),
        import("./info-blocks"),
        import("./named-blocks"),
        import("./data-blocks"),
        import("./lists"),
      ]);
    const { createBlockPreviews } = await import("./block-previews");
    const { extractNotebookDirectiveRanges } = await import("./lib/query-blocks");
    const { chartSchema } = await import("../charts");
    let previews: Extension = [];
    const dispose = createRoot((dispose) => {
      previews = createBlockPreviews({
        source: () => "local",
        readOnly: false,
        initialMarkdown: note,
        view: () => undefined,
        enabled: () => false,
        locale: () => "en",
        charts: { maxBlocks: 10, maxSeries: 8, maxValues: 480, schema: chartSchema() },
        messages: () => ({
          query: "Query",
          toc: "Contents",
          chart: "Chart",
          map: "Map",
          loading: "Loading",
          failed: "Failed",
          savedChanged: "Changed",
          reload: "Reload",
          headingUnavailable: "Unavailable",
          showSource: "Show source",
          retry: "Retry",
        }),
        load: async () => ({ markdown: "", blocks: [], diagnostics: [], headings: [] }),
      }).extension;
      return dispose;
    });
    const extensions = [
      // The person edits in the note.
      markdownEditorFocused.init(() => true),
      markdownExtension(),
      infoBlocksExtension("en"),
      namedBlocksExtension(),
      dataBlocksExtension(),
      listsExtension({ excludedRanges: extractNotebookDirectiveRanges }),
      previews,
    ];
    const create = (doc: string, anchor: number) => {
      const state = EditorState.create({ doc, selection: { anchor }, extensions });
      ensureSyntaxTree(state, doc.length, 1000);
      return state.update({}).state;
    };
    return {
      create,
      [Symbol.dispose]() {
        dispose();
        dom.cleanup();
      },
    };
  };

  const drawn = (state: EditorState) =>
    state.facet(EditorView.decorations).filter((set): set is DecorationSet => typeof set !== "function");
  const places = (state: EditorState) =>
    drawn(state).map((set) => {
      const found: string[] = [];
      for (let cursor = set.iter(); cursor.value; cursor.next())
        found.push(`${cursor.from}-${cursor.to} ${cursor.value.spec.widget?.constructor.name ?? cursor.value.spec.class ?? ""}`);
      return found;
    });

  test.each([1, 2, 3, 4, 5, 6])(
    "show the same as in a newly opened note after random edits, seed %d",
    async (seed) => {
      using editor = await setup();
      const next = random(seed);
      let state = editor.create(note, 0);
      for (let step = 0; step < 400; step++) {
        if (step % 80 === 0) state = editor.create(note, 0);
        const length = state.doc.length;
        const from = Math.floor(next() * (length + 1));
        const to = next() < 0.6 ? from : Math.min(length, from + Math.floor(next() * 3));
        const insert = next() < 0.65 ? "ab yz"[Math.floor(next() * 5)]! : pieces[Math.floor(next() * pieces.length)]!;
        // Sometimes another person writes: the caret stays where it is.
        const selection = next() < 0.7 ? { anchor: from + insert.length } : undefined;
        const before = state.doc.toString();
        state = state.update({ changes: { from, to, insert }, selection }).state;
        ensureSyntaxTree(state, state.doc.length, 1000);
        state = state.update({}).state;
        const fresh = editor.create(state.doc.toString(), state.selection.main.head);
        const context = JSON.stringify({ before, from, to, insert });
        expect(places(state), context).toEqual(places(fresh));
        expect(RangeSet.eq(drawn(state), drawn(fresh)), context).toBe(true);
      }
    },
    60_000,
  );

  test.each([1, 2, 3, 4])(
    "marks and formulas show the same as in a newly opened note after random edits, seed %d",
    async (seed) => {
      using editor = await setup();
      const [{ markExtension }, { subSupExtension }, { katexExtension }] = await Promise.all([
        import("./mark"),
        import("./sub-sup"),
        import("./katex"),
      ]);
      const { markdownExtension } = await import("./markdown");
      const extensions = [
        markdownEditorFocused.init(() => true),
        markdownExtension(),
        markExtension(),
        subSupExtension(),
        katexExtension(),
      ];
      const parsed = (state: EditorState) => {
        ensureSyntaxTree(state, state.doc.length, 1000);
        return state.update({}).state;
      };
      const create = (doc: string, anchor: number) => parsed(EditorState.create({ doc, selection: { anchor }, extensions }));
      const text =
        'A ==marked== word, a = b and H~2~O or x^2^.\n\nCosts $12 or ~5 people.\nInline $a^2$ and \\(b)\\) here.\n\n$$\nE = mc\n$$\n\n\\[ x \\]\n\n==two\nlines==\n\nThe code `$a$` and `b` is\nno $c$ formula.\n\n```math\nx^2\n```\n\n<a title="$d$">';
      const pieces = [
        "=",
        "==",
        "~",
        "^",
        "$",
        "$$",
        "\\(",
        "\\)",
        "\\[",
        "\\]",
        ")",
        " ",
        "\n",
        "`",
        "`",
        "\\",
        "```\n",
        "~~~\n",
        "    ",
        "<",
        ">",
        "math",
      ];
      const next = random(seed);
      expect(editor).toBeDefined();
      let state = create(text, 0);
      for (let step = 0; step < 1_000; step++) {
        if (step % 50 === 0) state = create(text, 0);
        const from = Math.floor(next() * (state.doc.length + 1));
        const to = next() < 0.6 ? from : Math.min(state.doc.length, from + Math.floor(next() * 3));
        const insert = next() < 0.5 ? "ab yz"[Math.floor(next() * 5)]! : pieces[Math.floor(next() * pieces.length)]!;
        const before = state.doc.toString();
        // Sometimes another person writes: the caret stays where it is.
        const selection = next() < 0.7 ? { anchor: from + insert.length } : undefined;
        state = parsed(state.update({ changes: { from, to, insert }, selection }).state);
        const fresh = create(state.doc.toString(), state.selection.main.head);
        expect(places(state), JSON.stringify({ before, from, to, insert })).toEqual(places(fresh));
      }
    },
    60_000,
  );

  test.each([
    ["a shell block", "```", "echo $HOME"],
    ["a script", "```js", "const a = `${b}`;"],
  ])("formulas are drawn again as soon as %s above them is closed", async (_name, fence, line) => {
    using editor = await setup();
    expect(editor).toBeDefined();
    const [{ katexExtension }, { markdownExtension }] = await Promise.all([import("./katex"), import("./markdown")]);
    const doc = "# Costs\n\nWrite here\n\n$$\nE = mc^2\n$$\n\nInline $a^2 + b^2$ here.\n\nLast line";
    for (const caret of [true, false]) {
      let at = doc.indexOf("Write here") + "Write here".length;
      let state = EditorState.create({
        doc,
        selection: { anchor: caret ? at : doc.length },
        extensions: [markdownEditorFocused.init(() => true), markdownExtension(), katexExtension()],
      });
      const formulas = () => places(state).flat().length;
      expect(formulas()).toBe(2);
      for (const insert of ["\n", "\n", ...fence, "\n", ...line, "\n", "`", "`", "`"]) {
        state = state.update({ changes: { from: at, insert }, selection: caret ? { anchor: at + insert.length } : undefined }).state;
        at += insert.length;
      }
      expect(formulas()).toBe(2);
    }
  });

  test("show the same as in a newly opened note when a paragraph begins or ends on an empty line anywhere", async () => {
    using editor = await setup();
    const lines = note.split("\n");
    for (let at = 0; at <= lines.length; at++) {
      const gap = at % 2 ? ["", "", ""] : ["words", "", ""];
      const doc = [...lines.slice(0, at), ...gap, ...lines.slice(at)].join("\n");
      const from = [...lines.slice(0, at), gap[0]!, ""].join("\n").length;
      let state = editor.create(doc, from);
      for (const change of [
        { from, insert: "/" },
        { from: from + 1, insert: "t" },
        { from, to: from + 2 },
        { from, insert: "w" },
      ]) {
        state = state.update({ changes: change, selection: { anchor: from + (change.insert?.length ?? 0) } }).state;
        ensureSyntaxTree(state, state.doc.length, 1000);
        state = state.update({}).state;
        const fresh = editor.create(state.doc.toString(), state.selection.main.head);
        const context = JSON.stringify({ doc, at, change });
        expect(places(state), context).toEqual(places(fresh));
        expect(RangeSet.eq(drawn(state), drawn(fresh)), context).toBe(true);
      }
    }
  }, 60_000);
});
