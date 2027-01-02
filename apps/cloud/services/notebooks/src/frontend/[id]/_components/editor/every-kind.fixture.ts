import type { BlockPreviewRange } from "@k2b/editor/markdown";
import { extractNotebookDirectiveRanges } from "@k2b/editor/markdown/lib/query-blocks";
import { renderNotebookBook } from "../../../../lib/book-renderer";
import { fictionalMap } from "../../../../lib/map.test-fixture";
import type { NoteBlockKind } from "../../../lib/editor/note-blocks";

export const directives: Record<BlockPreviewRange["type"], string> = {
  toc: ":::toc\nmin-depth: 2\nmax-depth: 3\n:::",
  query: ":::query\nsource: notes\nscope: notebook\nlimit: 5\n:::",
  chart: ":::chart\ntype: bar\ntitle: Sales\ncolumns: [Month, Revenue]\nrows:\n  - [Jan, 1200]\n  - [Feb, 1400]\nx: Month\ny: Revenue\n:::",
  map: ":::map\ntitle: Sites\n:::",
};

/** Notices in both forms. */
export const NOTICES = {
  fenced: ":::warning Budget\n**Approve** the budget #money before the kickoff.\n:::\n\n:::info\nRead this first.\n:::",
  quote: "> [!recipe] Pancakes\n> Mix **flour** and milk #food.\n\n> [!tip|50]\n> Let it rest.",
};

/** One text for each kind a note can draw. A new kind does not compile without its text here. */
export const KIND_SAMPLES: Record<NoteBlockKind, string> = {
  markup: "Text with **bold**, *italic*, ~~old~~ and `code`.\n\n> A quote with **strong** words\n> and a second line\n\n---",
  signs:
    "## A heading\n\nText below it.\n\n### A smaller one\nText right below it.\n\n> A quote\n> > in a quote\n>\n> and its end\n\n- [ ] An open task\n- [x] A finished task\n- > A quote in an entry\n  > and its second line",
  highlight: "This is ==marked== text.",
  subSup: "Water is H~2~O and x^2^ is a square.",
  ligature: "From here -> there, and so on...",
  math: "Inline $a^2 + b^2$ in a line.\n\n$$\nE = mc^2\n$$",
  tag: "#projects #kickoff/q4\n\nAlso #inside a line.",
  list: "- First point\n- Second point\n  - Inside\n\n1. One\n2. Two\n\n- [ ] Open task\n- [x] Finished task",
  link: "See [Weekly plan](note://note02), [Docs](https://example.test/docs), [Mail](mailto:team@example.test) and [Offer](attach://File01).",
  image: "![A plan](attach://Pict01)\n\n![Small](attach://Pict01 =120x80)",
  anchor: "@prices",
  table:
    "| Item | Price | Quantity | Total |\n| --- | ---: | ---: | ---: |\n| Hosting #infra | 20 | 3 | =Price * Quantity |\n| Domain | 12 | 1 | =Price * Quantity |",
  notice: NOTICES.fenced,
  data: "@project\n:::data\nstatus: planned\nowner: Ada\n:::",
  preview: Object.values(directives).join("\n\n"),
  section: "## A section\n\nText of the section.\n\n### Inside\n\nMore text.\n\n## The next section\n\nIts text.",
  code: "```js\nconst team = await notes.list();\n```\n\n    indented code",
  mermaid: "```mermaid\ngraph LR\n  Draft --> Review\n```",
};

/** The blocks that one rule draws in place of their source (`drawn-blocks.ts` in `@k2b/editor`), each on its own. */
export const DRAWN_BLOCKS = {
  ...directives,
  map: `:::map\n${JSON.stringify(fictionalMap())}\n:::`,
  data: KIND_SAMPLES.data,
  formula: "$$\nE = mc^2\n$$",
  diagram: KIND_SAMPLES.mermaid,
};

/** Names the anchor of a table must stand right above, so the note keeps both together. */
export const everyKind = `# Every kind\n\nThe first line of text.\n\n${Object.values(KIND_SAMPLES).join("\n\n").replace("@prices\n\n", "@prices\n")}\n\nThe end.`;

/** The note's blocks as the server draws them for this person. */
export const blocksOf = (markdown: string, linkMode: "write" | "readonly" = "write") => {
  const { blocks, headings } = renderNotebookBook({
    markdown,
    notebookId: "book01",
    noteId: "note01",
    locale: "en",
    linkMode,
    queryResults: new Map(),
  });
  return {
    markdown,
    blocks,
    headings: headings.flatMap(({ id, line }) => (line === undefined ? [] : [{ id, line }])),
    diagnostics: [],
  };
};

/** The one picture the note shows, 600 × 300. */
export const PICTURE = "/api/notebooks/book01/attachments/Pict01/content?v=1";
export const IMAGE_SIZES: Record<string, { width: number; height: number }> = { [PICTURE]: { width: 600, height: 300 } };

/** What the server draws for each contents, query and map block of a note, by the block's source. */
export const drawingsOf = (markdown: string): Record<string, string> => {
  const ranges = extractNotebookDirectiveRanges(markdown).filter(({ type }) => type !== "chart");
  const titles = ["Weekly plan", "Budget", "Kickoff"];
  const { blocks } = renderNotebookBook({
    markdown,
    notebookId: "book01",
    noteId: "note01",
    locale: "en",
    linkMode: "write",
    queryResults: new Map(
      ranges
        .filter(({ type }) => type === "query")
        .map(({ line }) => [
          line,
          {
            columns: ["$title"],
            items: titles.map((title, index) => ({
              id: `Note0${index}`,
              title,
              href: `/app/notebooks/book01/notes/Note0${index}`,
              values: { $title: title },
            })),
            total: titles.length,
            limit: 5,
            truncated: false,
            diagnostics: [],
          },
        ]),
    ),
  });
  return Object.fromEntries(
    ranges.flatMap(({ from, to, line }) => {
      const html = blocks.find((block) => block.line === line)?.html;
      return html === undefined ? [] : [[markdown.slice(from, to), html]];
    }),
  );
};
