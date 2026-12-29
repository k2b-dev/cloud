import { expect, spyOn, test } from "bun:test";
import * as editor from "@k2b/editor/markdown/static";
import { linkSentence, linkSentenceOf } from "./link-sentence";

const id = "Abc123";

test("the words around the link stand without Markdown", () => {
  expect(linkSentence(`Intro\n\nThe **stage** opens with [Plan](note://${id}#site), as _agreed_.\n\nMore`, id)).toBe(
    "The stage opens with Plan, as agreed.",
  );
  expect(linkSentence(`- [ ] Read [Plan](note://${id}) first`, id)).toBe("Read Plan first");
  expect(linkSentence(`## About [Plan](note://${id}) here`, id)).toBe("About Plan here");
});

test("the spaces around the link are the note's own, and marks around it leave none behind", () => {
  for (const [line, sentence] of [
    [`Tell **everybody** about [Plan](note://${id}) & <b>more</b>`, "Tell everybody about Plan & more"],
    [`See [Plan](note://${id}) – then "call"`, 'See Plan – then "call"'],
    [`See [Plan](note://${id}) - then call`, "See Plan - then call"],
    [`See [Plan](note://${id}) "again" 🎉`, 'See Plan "again" 🎉'],
    [`See [Plan](note://${id}) 🎉`, "See Plan 🎉"],
    [`The office (see [Plan](note://${id})) opens`, "The office (see Plan) opens"],
    [`Two [Plan](note://${id})s of "[Plan](note://${id})"`, 'Two Plans of "Plan"'],
    [`Read **[Plan](note://${id})** and *[Plan](note://${id}) today*`, "Read Plan and Plan today"],
    [
      `From [Fair [2026]](note://Zzz999) to [Plan](note://${id}) and [Fair [2027]](note://Zzz999)`,
      "From Fair [2026] to Plan and Fair [2027]",
    ],
    [`| [Fair [2026]](note://Zzz999) | [Plan](note://${id}) |`, "Fair [2026] Plan"],
    [`| Gate | [Plan](note://${id}) | 12 |`, "Gate Plan 12"],
    [`| Ada\`s | **All** of [Plan](note://${id}) | 12. Ben\`s |`, "Ada`s All of Plan 12. Ben`s"],
  ])
    expect(linkSentence(line!, id)).toBe(sentence!);
});

test("a link that stands alone has no sentence", () => {
  for (const line of [
    `[Plan](note://${id})`,
    `- [Plan](note://${id})`,
    `- [ ] [Plan](note://${id}).`,
    `> [Plan](note://${id})`,
    `([Plan](note://${id}))`,
    `| [Plan](note://${id}) |`,
    "No link here",
    "",
  ])
    expect(linkSentence(line, id)).toBeNull();
  expect(linkSentence(null, id)).toBeNull();
});

test("a long line is cut between words around the link", () => {
  const sentence = linkSentence(`${"before ".repeat(30)}[Plan](note://${id}) ${"after ".repeat(30)}`, id)!;
  expect(sentence).toStartWith("… before");
  expect(sentence).toContain("before Plan after");
  expect(sentence).toEndWith("after …");
  expect(sentence.length).toBeLessThan(95);
});

test("only the link to this note counts, and nothing of another line is told", () => {
  const text = `Other line with [Wages](note://Zzz999)\nMeet at [Plan](note://${id}) today\nThird line`;
  expect(linkSentence(text, id)).toBe("Meet at Plan today");
});

test("a note that shows the link in code first gives the words around the real link", () => {
  const real = "Count the `boxes` on the [`stock`](note://note01) page.";
  for (const code of [
    "```md\nSee [stock](note://note01) here.\n```\n\n",
    "> ~~~\n> Or [stock](note://note01) here.\n\n",
    "    An [old](note://note01) one.\n\n",
  ])
    expect(linkSentenceOf(`# Guide\r\n\r\n${code}${real}`, "note01")).toBe("Count the boxes on the stock page.");
  expect(linkSentenceOf("Write `[stock](note://note01)` for the [stock](note://note01) page.", "note01")).toBe(
    "Write stock for the stock page.",
  );
  expect(linkSentenceOf("Write `[stock](note://note01)` or `note://note01`.", "note01")).toBeNull();
});

const link = "[Price list](note://note01)";
const real = `The real ${link} here`;

test.each([
  ["a comment that goes on in the next line of a list", `- Hall 3 <!-- open:\n  ask about ${link} first\n  -->\n- ${real}`],
  ["a comment that begins behind words", `Text <!-- old draft\nsee ${link} of May\n--> more.\n\n${real}`],
  ["a comment in a quote", `> Text <!-- old draft\n> see ${link} of May\n> --> more.\n\n${real}`],
  ["code that goes on in the next line", `Use \`one\ntwo ${link} three\nfour\` now.\n\n${real}`],
  ["a formula between two prices", `Costs $5 on ${link} to $7.\n\n${real}`],
  ["a formula between two prices, in a list", `- Costs $5 on ${link} to $7.\n- ${real}`],
  ["a formula over several blocks", `$$\na\n\n${link}\n$$\n\n${real}`],
  ["the title of a notice", `:::info Old ${link}\nBody\n:::\n\n${real}`],
  ["code in a notice", `:::info\nOld \`one\n${link}\`\n:::\n\n${real}`],
  ["an address in HTML", `<b title="${link}">Old</b> words\n\n${real}`],
  ["a link that is escaped", `Write \\${link} here.\n\n${real}`],
  ["a plain address", `See note://note01 first.\n\n${real}`],
  ["contents", `:::toc\n\n${link}\n:::\n\n${real}`],
])("the words come from the real link and not from %s", (_, text) => {
  expect(linkSentenceOf(text, "note01")).toBe("The real Price list here");
});

test.each([
  ["a comment that ends before it", `Text <!-- old\ndraft --> more on ${link}`, "more on Price list"],
  ["a comment that begins behind it", `More on ${link} <!-- old\ndraft -->`, "More on Price list"],
  ["a comment with a tag in it", `More <!-- <b>old</b> --> on ${link}`, "More on Price list"],
  ["code that ends before it", `Use \`one\ntwo\` for ${link} and \`three\``, "two for Price list and three"],
  ["bold words from the line before", `**All\nof** ${link}`, "of Price list"],
  ["a link from the line before", `[Old\nplan](https://example.test) and ${link}`, "plan and Price list"],
  ["a name that goes on in the next line", "See the [Price\nlist](note://note01) first", "See the Price list first"],
  ["one dollar sign in two lines each", `Sum $a\n${link} b$ end`, "Price list b$ end"],
  ["a notice without its end", `:::info Old ${link}`, "Old Price list"],
])("nothing hidden and no half mark stands in the words: %s", (_, text, sentence) => {
  // The note names the other one once, or again further down.
  expect(linkSentence(text, "note01")).toBe(sentence);
  expect(linkSentenceOf(`${text}\n\n${real}`, "note01")).toBe(sentence);
});

test("the real link is found behind any number of hidden ones", () => {
  for (const count of [3, 200])
    expect(linkSentenceOf(`Text <!-- old\n${link} -->\n\n`.repeat(count) + real, "note01")).toBe("The real Price list here");
});

test("the words around a link cost the drawing of a few lines, however long the note is", () => {
  // "Linked by" asks for a hundred notes at once, each time somebody opens the note they lead to.
  const draw = spyOn(editor, "staticState");
  try {
    const drawn = (text: string) => {
      draw.mockClear();
      expect(linkSentenceOf(text, "note01")).toBe("The real Price list here");
      return draw.mock.calls.reduce((sum, [doc]) => sum + doc.length, 0);
    };
    const code = `\`\`\`\n${link}\n\`\`\`\n\n`;
    const row = "| Words of a cell | 12 |\n";
    for (const text of [
      (count: number) => `${"Words of a paragraph.\n\n".repeat(count)}${real}\n\n${"Words.\n\n".repeat(count)}${real}`,
      (count: number) => `${code}${"Words of a paragraph.\n\n".repeat(count)}${real}\n\n${code}`,
      (count: number) => `${"- Words of an item\n".repeat(count)}- ${real}\n${"- Words of an item\n".repeat(count)}- ${real}`,
      (count: number) => `| Item | Number |\n| --- | --- |\n${row.repeat(count)}| ${real} | |\n${row.repeat(count)}| ${real} | |`,
    ])
      for (const count of [400, 4_000]) expect(drawn(text(count))).toBeLessThan(200);
  } finally {
    draw.mockRestore();
  }
});

test("no note is drawn again and again, wherever it names the other one before the link", () => {
  const draw = spyOn(editor, "staticState");
  const words = "Words of the day. ".repeat(10);
  const nowhere = [`Or \`${link}\` in code.`, "See note://note01 too."];
  try {
    for (const [name, line, last] of [
      ["an outline below one entry", (words: string) => `  - ${words}`, `  - ${real}`],
      ["an outline of many levels", (words: string, index: number) => `${"  ".repeat((index % 9) + 1)}- ${words}`, `  - ${real}`],
      ["entries with a second paragraph", (words: string) => `  - Day\n\n    ${words}\n`, `  - ${real}`],
      ["a quote", (words: string) => `> ${words}\n>`, `> ${real}`],
      ["an outline in a quote", (words: string) => `>   - ${words}`, `>   - ${real}`],
      ["a list", (words: string) => `- ${words}`, `- ${real}`],
      ["paragraphs", (words: string) => `${words}\n`, real],
      ["one paragraph", (words: string) => words, real],
      ["a table", (words: string) => `| ${words} |`, `| ${real} |`],
    ] as const)
      for (const count of [0, 1, 2, 10, 60, 1_000]) {
        const begin = { "a table": "| Log |\n| --- |", "an outline in a quote": "> - Log" }[name as string] ?? "- Log";
        const lines = Array.from({ length: Math.max(count, 100) }, (_, index) =>
          line(index < count ? `${nowhere[index % 2]} ${words}` : words, index),
        );
        const text = [begin, ...(/^(?:a quote|(?:one )?paragraph)/.test(name) ? [""] : []), ...lines, last].join("\n");
        draw.mockClear();
        const sentence = linkSentenceOf(text, "note01");
        const drawn = draw.mock.calls.map(([doc]) => doc.length);
        // Who names it a thousand times in 200,000 signs before the link gets no words beside the title.
        const found = count < 1_000 ? expect.stringContaining("The real Price list here") : null;
        expect([name, count, sentence]).toEqual([name, count, found]);
        // Each drawing has a cost of its own, however short its text is.
        expect([name, count, drawn.length <= 60]).toEqual([name, count, true]);
        expect([name, count, drawn.reduce((sum, length) => sum + length, 0) <= Math.min(1.25 * text.length, 50_000)]).toEqual([
          name,
          count,
          true,
        ]);
      }
  } finally {
    draw.mockRestore();
  }
}, 30_000);
