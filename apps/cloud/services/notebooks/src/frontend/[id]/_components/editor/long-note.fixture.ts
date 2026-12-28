/**
 * Made-up notes for the tests that count and time the editor's work. A long note has 1,000 lines, 5 tables and
 * 10 images; a short one is one fifth of it without the plain sections. Every kind of block a note can draw stands
 * right below the paragraph a test types in.
 */

/** One text for each kind of block. */
const KINDS = {
  table: (part: number) =>
    [
      `@costs${part}`,
      "| Item | Price | Quantity | Total |",
      "| --- | ---: | ---: | ---: |",
      ...Array.from({ length: 6 }, (_, row) => `| Part ${part}.${row + 1} #stock | ${12 + row} | ${row + 1} | =Price * Quantity |`),
    ].join("\n"),
  notice: (part: number) => `:::warning Budget ${part}\n**Approve** the budget #money before the kickoff.\n:::`,
  named: (part: number) => `@list${part}\n- [ ] First task\n- [x] Second task`,
  data: (part: number) => `@project${part}\n:::data\nstatus: planned\nowner: Ada\n:::`,
  math: (part: number) => `Inline $a^2 + b_${part}$ in a line.\n\n$$\nE = mc^${part}\n$$`,
  mermaid: (part: number) => `\`\`\`mermaid\ngraph LR\n  Draft --> Review${part}\n\`\`\``,
  image: (part: number) => `![Plan ${part}](attach://Pict0${part} =120x80)\n\n![Photo ${part}](attach://Pict1${part} =120x80)`,
  contents: () => ":::toc\nmin-depth: 1\nmax-depth: 1\n:::",
  query: () => ":::query\nsource: notes\nscope: notebook\nlimit: 5\n:::",
  chart: (part: number) =>
    `:::chart\ntype: bar\ntitle: Sales ${part}\ncolumns: [Month, Revenue]\nrows:\n  - [Jan, 1200]\n  - [Feb, 1400]\nx: Month\ny: Revenue\n:::`,
  map: () => ":::map\ntitle: Sites\n:::",
  code: () => "```js\nconst team = await notes.list();\n```",
  marks: () => "This is ==marked== text -> H~2~O, x^2^, **bold**, *italic*, ~~old~~, `code` and #tag.\n\n> A quote with **strong** words",
} satisfies Record<string, (part: number) => string>;

const plain = (part: number, section: number) =>
  `## Section ${part}.${section}\n\nText with **bold** and *italic* words, \`code\` and a [link](https://example.com/${section}).\n\n- first\n- second\n  - inside\n`;

/** The paragraph of a part that a test types in; it stands right above the part's blocks. */
export const writingLine = (part: number) => `Write here in part ${part}.`;

const part = (index: number, lines: number) => {
  const blocks = [`# Part ${index}`, writingLine(index), ...Object.values(KINDS).map((text) => text(index))].join("\n\n");
  const out = `${blocks}\n\n`.split("\n");
  for (let section = 1; out.length < lines; section++) out.splice(-1, 0, ...plain(index, section).split("\n"));
  return out.slice(0, Math.max(lines, blocks.split("\n").length)).join("\n");
};

const PARTS = 5;
const LONG_LINES = 1000;
export const longNote = Array.from({ length: PARTS }, (_, index) => part(index + 1, LONG_LINES / PARTS)).join("\n");
export const shortNote = part(1, 0);
