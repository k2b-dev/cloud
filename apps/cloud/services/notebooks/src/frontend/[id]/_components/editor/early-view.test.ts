import { expect, spyOn, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { loadCodeLanguages, renderStaticRows, SPECIAL_CHAR_REGEX } from "@k2b/editor/markdown";
import { PERSON_COLORS, PERSON_COLORS_DARK } from "@k2b/ui";
import type { AnnotationProjection } from "../../../../lib/annotation-contracts";
import { staticAnnotations } from "../../../lib/editor/annotations";
import { NOTE_BLOCKS, type NoteBlockKind } from "../../../lib/editor/note-blocks";
import { EARLY_VIEW_BUDGET, earlyText } from "./early-view";
import { earlyViewOf } from "./early-view.fixture";
import { blocksOf, everyKind, IMAGE_SIZES, KIND_SAMPLES } from "./every-kind.fixture";
import { earlyViewHtml } from "./note-preview";

type Options = Parameters<typeof earlyViewOf>[1];
const html = (text: string, options: Options = {}) => earlyViewHtml(earlyViewOf(text, options), options.blocks?.blocks);

type Element = { tag: string; attributes: Record<string, string> };
const elements = async (html: string): Promise<Element[]> => {
  const found: Element[] = [];
  await new HTMLRewriter()
    .on("*", { element: (element) => void found.push({ tag: element.tagName, attributes: Object.fromEntries(element.attributes) }) })
    .transform(new Response(html))
    .text();
  return found;
};
/** The text of each element that `selector` finds, one after the other. */
const texts = async (html: string, selector: string): Promise<string[]> => {
  const found: string[] = [];
  await new HTMLRewriter()
    .on(selector, { element: () => void found.push(""), text: (chunk) => void found.push((found.pop() ?? "") + chunk.text) })
    .transform(new Response(html))
    .text();
  return found;
};

for (const kind of Object.keys(NOTE_BLOCKS) as NoteBlockKind[])
  test(`${kind}: the early view draws it to its end, and not as plain Markdown`, async () => {
    const sample = KIND_SAMPLES[kind];
    const text = `Before.\n\n${sample}\n\nBehind it.`;
    const drawn = html(text, { blocks: blocksOf(text), imageSize: (url) => IMAGE_SIZES[url] });
    expect(drawn).toContain("Behind it.");
    expect(drawn).not.toContain(sample.split("\n")[0]!.replaceAll("&", "&amp;").replaceAll('"', "&quot;"));
  });

test("a block at an edge of the note gets no empty line beside it, which only a person who writes there needs", async () => {
  const [formula, data] = ["$$\na = 1\n$$", ":::data\nstatus: planned\n:::"];
  const lines = (text: string) => texts(html(text), "[data-line].notebook-note-preview__line");
  expect(await lines(`${data}\n\nWords below.`)).toEqual(["", "Words below."]);
  expect(await lines(`Words above.\n\n${data}`)).toEqual(["Words above.", ""]);
  expect(await lines(`${formula}\n${data}`)).toEqual([]);
});

test("the note of every kind is drawn whole, for writing and for reading", () => {
  for (const editable of [true, false])
    expect(html(everyKind, { editable, blocks: blocksOf(everyKind), imageSize: (url) => IMAGE_SIZES[url] })).toContain("The end.");
});

/** What a name, a text or an address of a note may try. */
const NAME = `"><img src=x onerror=alert(1)><script>alert(1)</script>`;
const HOSTILE: Record<NoteBlockKind, string[]> = {
  markup: [`**${NAME}** and <img src=x onerror=alert(1)>`, `> ${NAME}`, `<style>*{display:none}</style>`, `\`${NAME}\``],
  highlight: [`==${NAME}==`],
  subSup: [`H~${NAME.replaceAll(" ", "")}~O`, "x^<b>^"],
  ligature: [`${NAME} -> ${NAME}`],
  math: [
    `$\\href{javascript:alert(1)}{x}$`,
    `$${NAME}$`,
    `$$\n\\htmlStyle{position:fixed}{x} \\url{javascript:alert(1)} \\includegraphics{https://example.test/x.png}\n$$`,
    "$\\undefined{<img src=x onerror=alert(1)>}$",
  ],
  tag: [`#tag"onclick=alert(1) #tag<img`],
  list: [`- ${NAME}`, `- [ ] ${NAME}`, `1. ${NAME}`],
  link: [
    "[Press](javascript:alert(1))",
    "[Press](data:text/html,<script>alert(1)</script>)",
    `[${NAME.replaceAll("]", "")}](https://example.test/"onclick="alert(1))`,
    `[Note](note://note02#"><img src=x onerror=alert(1)>)`,
    "[Other](//example.test/x)",
    "javascript:alert(1)",
  ],
  image: [
    `![${NAME}](https://example.test/x.png)`,
    "![x](javascript:alert(1))",
    `![x](https://example.test/x.png"onerror="alert(1))`,
    `![x](https://example.test/x.png =1"onerror="alert(1)x2)`,
  ],
  anchor: [`@${NAME}`, "@name<script>"],
  table: [
    `| ${NAME} | B |\n| --- | --- |\n| ${NAME} | [x](javascript:alert(1)) |\n| =CONCAT("<img src=x onerror=alert(1)>", A) | ![x](javascript:alert(1)) |`,
  ],
  notice: [`:::warning ${NAME}\n${NAME}\n\n[x](javascript:alert(1))\n:::`],
  data: [`:::data\n"${NAME.replaceAll('"', "'")}": "${NAME.replaceAll('"', "'")}"\n:::`],
  preview: [
    `:::chart\ntype: bar\ntitle: '${NAME}'\ncolumns: ['${NAME}', B]\nrows:\n  - ['${NAME}', 1]\nx: '${NAME}'\ny: B\n:::`,
    `:::toc\n:::\n\n## ${NAME}`,
    `:::map\ntitle: '${NAME}'\n:::`,
    `:::query\nsource: '${NAME}'\n:::`,
  ],
  section: [`## ${NAME}\n\nText.`],
  code: [`\`\`\`${NAME}\n${NAME}\n\`\`\``],
  mermaid: [`\`\`\`mermaid\ngraph LR\n  A["${NAME}"] --> B\n\`\`\``],
};

for (const kind of Object.keys(NOTE_BLOCKS) as NoteBlockKind[])
  test(`${kind}: nothing a note contains becomes an element, a handler, a style or an address of its own`, async () => {
    for (const sample of HOSTILE[kind])
      for (const blocks of [true, false]) {
        const text = `# ${NAME}\n\n${sample}\n\nEnd.`;
        const page = html(text, blocks ? { blocks: blocksOf(text) } : {});
        const drawn = await elements(page);
        expect(drawn.length).toBeGreaterThan(2);
        // A chart brings the stylesheet of the chart library, which is the same for every chart.
        const chartStyles = await texts(page, ".stdlib-chart > style");
        expect(chartStyles.join()).not.toContain("alert");
        expect(drawn.filter(({ tag }) => tag === "style")).toHaveLength(chartStyles.length);
        for (const { tag, attributes } of drawn) {
          expect(["script", "iframe", "object", "embed", "link", "base", "form", "meta"]).not.toContain(tag);
          for (const [name, value] of Object.entries(attributes)) {
            expect(name, `${sample}: ${tag}`).not.toMatch(/^on/i);
            if (["href", "src", "action", "formaction", "data-note-href", "xlink:href"].includes(name)) {
              expect(value, `${sample}: ${tag} ${name}`).not.toMatch(/^\s*(?:javascript|data|vbscript):/i);
              expect(value, `${sample}: ${tag} ${name}`).not.toBe("x");
            }
            if (name === "style") expect(value, sample).not.toMatch(/position:\s*fixed|url\(|expression/i);
          }
        }
      }
  });

test("a slow machine draws the same first view as a fast one", async () => {
  const text = `${everyKind}\n\n${"> A quote with **bold** words and `code`.\n\n".repeat(30)}`;
  await loadCodeLanguages(text);
  const draw = (mode: "rich" | "source") => html(text, { mode, blocks: blocksOf(text), imageSize: (url) => IMAGE_SIZES[url] });
  const fast = [draw("rich"), draw("source")];
  let now = Date.now();
  // Every look at the clock finds that so many milliseconds have gone by.
  for (const step of [1, 5, 1000]) {
    const clock = spyOn(Date, "now").mockImplementation(() => (now += step));
    try {
      expect([draw("rich"), draw("source")]).toEqual(fast);
    } finally {
      clock.mockRestore();
    }
  }
});

test("the code of a fenced block has its colours in the first drawing", async () => {
  const text = "```python\ndef early():\n    return 1\n```\n\n> ~~~go\n> func early() {}\n> ~~~";
  await loadCodeLanguages(text);
  const words = await texts(html(text), "[class*=nb-l]");
  expect(words).toContain("def");
  expect(words).toContain("func");
});

test("a character that a person cannot see is a sign, and the text behind it stays", async () => {
  const hidden = Array.from({ length: 0x10000 }, (_, code) => String.fromCharCode(code)).filter(
    (character) => character !== "\n" && character !== "\r" && character.search(SPECIAL_CHAR_REGEX) === 0,
  );
  expect(hidden).toContain("\u00ad");
  expect(hidden).toContain("\u200b");
  for (const mode of ["rich", "source"] as const) {
    const drawn = html([...hidden.map((character) => `Before${character}after`), "The end."].join("\n"), { mode });
    expect(await texts(drawn, ".cm-specialChar")).toHaveLength(hidden.length);
    expect(drawn).toContain("The end.");
    for (const character of hidden) expect(drawn).not.toContain(character);
  }
  // Every kind of line end is one, and a tab, an emoji and text from right to left are plain text.
  expect(html("one\r\ntwo\rthree\tfour 👩‍👩‍👧 שלום")).not.toContain("cm-specialChar");
});

test("a line end of two signs is drawn as the editor shows it: two line breaks while writing, one while reading", async () => {
  expect(await texts(html("one\r\ntwo\rthree"), "[data-line]")).toEqual(["one", "", "two", "three"]);
  expect(await texts(html("one\r\ntwo\rthree", { editable: false }), "[data-line]")).toEqual(["one", "two", "three"]);
});

test("a comment behind Windows line ends marks its own words, for writing and for reading", async () => {
  const text = "one\r\ntwo\r\nthree four";
  const from = text.indexOf("three");
  const item = {
    id: "comment01",
    state: "open",
    from,
    to: from + "three".length,
    orphan: false,
    author: { kind: "user", id: "someone", name: "Ada" },
  } as AnnotationProjection["items"][number];
  const annotations = { text, items: [item] } as unknown as AnnotationProjection;
  for (const editable of [true, false]) expect(await texts(html(text, { editable, annotations }), ".cm-annotation")).toEqual(["three"]);
});

test("the early view says that a table needs a look, also below a paragraph that it does not draw", () => {
  const extra = "| A |\n| --- |\n| 1 | 2 |";
  expect(earlyViewOf(extra).check?.text).toBe("Check table");
  expect(earlyViewOf("| A |\n| 1 |").check?.action).toBe("Check Markdown");
  expect(earlyViewOf("| A |\n| --- |\n| 1 |").check).toBeNull();
  expect(earlyViewOf(`${"[".repeat(50_000)}\n\n${extra}`).check?.text).toBe("Check table");
});

test("Markdown mode shows every line as it is written", async () => {
  const text = "# Title\n\n**bold** <b>x</b>\n- [ ] task";
  expect(await texts(html(text, { mode: "source" }), "[data-line]")).toEqual([
    "# Title",
    "",
    "**bold** &lt;b&gt;x&lt;/b&gt;",
    "- [ ] task",
  ]);
});

test("a note without text has the editor's one empty line, and line separators normalize", () => {
  expect(html("")).toBe('<div data-line="1" class="notebook-note-preview__line"><br></div>');
});

test("a long note ends between two blocks, in both modes", () => {
  expect(EARLY_VIEW_BUDGET).toEqual({ lines: 162, characters: 16 * 1024 });
  const long = Array.from({ length: 2000 }, (_, index) => `Paragraph ${index}`).join("\n\n");
  for (const mode of ["rich", "source"] as const) {
    const drawn = html(long, { mode });
    expect(drawn).toContain("Paragraph 80<");
    expect(drawn).not.toContain("Paragraph 81<");
  }
  expect(earlyViewOf(long, { mode: "source" }).lastNumber).toBe("9999");
  const wide = Array.from({ length: 40 }, () => "x".repeat(1000)).join("\n\n");
  expect(earlyText(wide).length).toBeLessThanOrEqual(17 * 1024);
});

test("a block that is open at the end of the first part stays out of the early view, however long it is", () => {
  const prose = "Text.\n\n".repeat(70);
  for (const [open, close] of [
    [":::info", ":::"],
    ["$$", "$$"],
  ] as const) {
    const part = earlyText(`${prose}${open}\n${"line\n\n".repeat(9000)}${close}\n\nEnd.`);
    expect(part).not.toContain(open);
    expect(part).toContain("Text.");
  }
  // A table without a blank line in it is drawn whole or not at all.
  const table = `| A | B |\n| --- | --- |\n${"| one | two |\n".repeat(6000)}`;
  expect(earlyText(`${prose}${table}\nEnd.`)).not.toContain("| A | B |");
});

test("a paragraph of nothing but open brackets stays out of the early view, which costs too much to read", () => {
  for (const part of ["![", "[a]("]) {
    const brackets = part.repeat((12 * 1024) / part.length);
    expect(earlyText(brackets)).toBe("");
    expect(earlyText(`# Title\n\nText.\n\n${brackets}\n\nEnd.`)).toBe("# Title\n\nText.");
  }
  const links = Array.from({ length: 300 }, (_, index) => `[Note ${index}](note://note02)`).join(" ");
  expect(earlyText(`${links}\n\nEnd.`)).toBe(`${links}\n\nEnd.`);
});

test("the first view of a very long note costs no more than that of a note as long as it draws", () => {
  const paragraph = "Paragraph with **bold**, a [link](https://example.test/x) and #tags.\n\n";
  const time = (text: string) => {
    let best = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 5; run++) {
      const start = performance.now();
      html(text);
      best = Math.min(best, performance.now() - start);
    }
    return best;
  };
  time(paragraph.repeat(81));
  expect(time(paragraph.repeat(20_000))).toBeLessThan(5 * time(paragraph.repeat(81)) + 50);
});

test("a comment's colour reaches the passage and its dot only as a colour", () => {
  const styles = (color: string) => {
    const mark = { color, label: "Ada", resolved: false };
    const marks = [
      { ...mark, id: "a", from: 2, to: 11, orphan: false },
      { ...mark, id: "b", from: 13, to: 13, orphan: true },
    ];
    const state = EditorState.create({ doc: "A commented passage\n\nMore", extensions: staticAnnotations(marks) });
    return renderStaticRows(state).flatMap((row) => [...row.html.matchAll(/style="([^"]*)"/g)].map((match) => match[1]));
  };
  expect(styles("#7c3aed")).toEqual(["--annotation-color: #7c3aed", "--annotation-color: #7c3aed"]);
  // A person's hue gets its dark step, so the passage keeps 3:1 on the dark surface too.
  const themed = `--annotation-color: light-dark(${PERSON_COLORS[2]}, ${PERSON_COLORS_DARK[2]})`;
  expect(styles(PERSON_COLORS[2])).toEqual([themed, themed]);
  for (const color of ["#7c3aed;position:fixed;inset:0", "red;background:url(https://example.test/x.png)"])
    expect(styles(color)).toEqual(["--annotation-color: transparent", "--annotation-color: transparent"]);
});
