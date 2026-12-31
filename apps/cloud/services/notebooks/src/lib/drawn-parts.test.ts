import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { bookPage, editorPage, type Shown, shownIn } from "./drawn.fixture";
import { drawnInEditor, firstLinkInEditor, partsOf } from "./drawn-parts";
import { linkSentenceOf } from "./link-sentence";
import type { NoteParts } from "./note-insights";
import { randomNote } from "./random-note.fixture";

const counted = ({ links, files, tasks }: NoteParts): Shown => ({ links, files, tasks: tasks.map(({ done }) => done) });
const inEditor = (text: string) => counted(partsOf(drawnInEditor(text)));
const inBook = (text: string) => counted(bookPage(text).parts);
/** A file may stand in the page before the link around it. */
const sorted = ({ links, files, tasks }: Shown): Shown => ({ links: links.toSorted(), files: files.toSorted(), tasks });
const ID = "abc234";
const LINK = `[Plan](note://${ID})`;

// Formulas made at random hold signs KaTeX does not know.
let quiet: { mockRestore: () => void };
beforeAll(() => {
  quiet = spyOn(console, "warn").mockImplementation(() => {});
});
afterAll(() => quiet.mockRestore());

const PART = 250;
const PARTS = [0, 1, 2, 3];

/**
 * No one who counts reads the text again to guess: the line, its panels and "Linked by" have exactly what the page draws,
 * whatever somebody writes, pastes, or has only half typed.
 */
describe("what stands under the title is what the page draws", () => {
  test.each(PARTS)(
    "random notes, part %i",
    async (part) => {
      for (let seed = part * PART + 1; seed <= (part + 1) * PART; seed++) {
        const text = randomNote(seed);
        const editor = inEditor(text);
        expect([seed, text, sorted(editor)]).toEqual([seed, text, sorted(await shownIn(editorPage(text), editor))]);
        const book = bookPage(text);
        expect([seed, text, sorted(counted(book.parts))]).toEqual([seed, text, sorted(await shownIn(book.html))]);
      }
    },
    30_000,
  );

  test.each(PARTS)(
    "random notes the editor and Book read alike, part %i",
    (part) => {
      for (let seed = part * PART + 1; seed <= (part + 1) * PART; seed++) {
        const text = randomNote(seed, true);
        expect([seed, text, sorted(inEditor(text))]).toEqual([seed, text, sorted(inBook(text))]);
      }
    },
    30_000,
  );
});

const table = (...cells: string[]) => `| ${cells.join(" | ")} |\n|${" --- |".repeat(cells.length)}\n| ${cells.join(" | ")} |`;
const indented = (by: string, text: string) =>
  text
    .split("\n")
    .map((line) => by + line)
    .join("\n");

describe("links", () => {
  test.each([
    ["one backtick in two cells of a row", table("Who`s", LINK, "What`s")],
    ["one backtick in the header and one in a row", `| Who\`s | ${LINK} |\n| --- | --- |\n| What\`s | x |`],
    ["a table of one column", `| Who\`s |\n| --- |\n| ${LINK} |\n| What\`s |`],
    ["a table without outer pipes", `Who\`s | b\n--- | ---\n${LINK} | What\`s`],
    ["a table in a quote", indented("> ", table("Who`s", LINK, "What`s"))],
    ["a table in a list", `- Item\n\n${indented("  ", table("Who`s", LINK, "What`s"))}`],
    ["prices in the cells of a notice", `:::info\n${table("$5", LINK, "$7")}\n:::`],
    ["code in three backticks at the start of a line above", `\`\`\`npm i\`\`\` installs it.\n\n${LINK}`],
    ["a backtick in its own name", `[Who\`s there](note://${ID})`],
    ["a name with brackets", `[Plan [2026]](note://${ID})`],
    ["a name with escaped brackets", `[Plan \\[2026\\]](note://${ID})`],
    ["behind another pair of brackets", `[1][Plan](note://${ID})`],
    ["behind a link that is not finished", `[Site]( ${LINK}`],
    ["an address of its own", `See <note://${ID}>.`],
    ["an address in angle brackets", `[Plan](<note://${ID}>)`],
    ["an address below the text", `See [the plan][p].\n\n[p]: note://${ID}`],
    ["around a picture", `[![Site](attach://file01)](note://${ID})`],
    ["around a picture and a word in brackets", `[Plan [A] ![Site](attach://file01)](note://${ID})`],
    ["around marked pictures", `[**![Stage](attach://file01)** ![Gate](attach://file02)](note://${ID})`],
    ["an address below a table", `${table("[the plan][p]", "[p][]", "[p]")}\n\n[p]: note://${ID} "All of it"`],
    ["an address above a table, in its header alone", `[P]: <note://${ID}>\n\n| [the plan][p] |\n| --- |\n| x |`],
    ["an address below a notice", `:::info\nSee [the plan][p].\n:::\n\n[p]: note://${ID}`],
    ["an address below a table in a notice", `:::info\n${table("[the plan][p]", "x")}\n:::\n\n[p]: note://${ID}`],
    ["an address in its own notice before one elsewhere", `[p]: note://note02\n\n:::info\nSee [the plan][p].\n\n[p]: note://${ID}\n:::`],
    ["an address in its own notice", `:::info\nSee [the plan][p].\n\n[p]: note://${ID}\n:::`],
    ["raised", `See^[Plan](note://${ID})^`],
    ["raised, as an address of its own", `See^<note://${ID}>^`],
    ["lowered", `See~[Plan](note://${ID})~`],
    ["raised in a cell", table(`See^[Plan](note://${ID})^`, "x")],
    ["a name in three brackets", `[[[x]]](note://${ID})`],
    ["one price beside it in a cell", table(`$5 ${LINK}`, "x")],
    ["marked in a cell", table(`==${LINK} =2==`, "x")],
    ["in a notice", `:::info\nSee ${LINK}.\n:::`],
    ["in a notice in the form of a quote", `> [!recipe] Pancakes\n> See ${LINK}.`],
    ["in a table of such a notice", `> [!recipe]\n${indented("> ", table("Who`s", LINK, "What`s"))}`],
    ["on a line of such a notice without its sign", `> [!recipe]\n> See\n${LINK}.`],
    ["an address below such a notice", `> [!recipe]\n> See [the plan][p].\n\n[p]: note://${ID}`],
    ["far down a long note", `${"Words of a paragraph.\n\n".repeat(4000)}${LINK}`],
  ])("%s: counts", (_name, text) => {
    expect([text.slice(-200), inEditor(text).links, inBook(text).links]).toEqual([text.slice(-200), [ID], [ID]]);
  });

  test.each([
    ["in a comment", `<!-- ${LINK} -->`],
    ["in a comment of several lines", `<!--\n${LINK}\n-->`],
    ["in a formula", `The $${LINK}$ sign`],
    ["between two prices in a line", `$5 ${LINK} to $7`],
    ["a word whose address is code", `${table("[the plan][p]")}\n\n\`\`\`\n[p]: note://${ID}\n\`\`\``],
    ["in a formula block", `$$\n${LINK}\n$$`],
    ["in the address of HTML", `<a href="note://${ID}">Plan</a>`],
    ["escaped", `\\${LINK}`],
    ["a plain address", `See note://${ID}.`],
    ["an address that nothing names", `[p]: note://${ID}`],
    ["the title of a notice", `:::info ${LINK}\nWords\n:::`],
    ["the title of a notice in the form of a quote", `> [!recipe] ${LINK}\n> Words`],
    ["code in such a notice", `> [!recipe]\n> Words\n>\n>     ${LINK}`],
    ["a query", `:::query\nsource: notes\n${LINK}\n:::`],
    ["contents", `:::toc\n${LINK}\n:::`],
    ["not finished", `[Plan](note://${ID}`],
    ["an address with words behind it", `[Plan](note://${ID} and more)`],
  ])("%s: does not count", (_name, text) => {
    expect([text, inEditor(text).links, inBook(text).links]).toEqual([text, [], []]);
  });

  test("a link around pictures counts with every picture in its name, in the text and in Book", async () => {
    const [one, two] = ["![Stage](attach://file01)", "![Gate](attach://file02 =120x80)"];
    for (const text of [
      `[${one} ${two}](note://${ID})`,
      `[${one}\n${two}](note://${ID})`,
      `Before [The ${one} and **${two}** of it](note://${ID}) and after`,
      `- [${one}${two}](note://${ID})`,
      table(`[${one} ${two}](note://${ID})`, "x"),
      `:::info\n[${one} ${two}](note://${ID})\n:::`,
      `> [!recipe]\n> [${one} ${two}](note://${ID})`,
    ]) {
      const shown = { links: [ID], files: ["file01", "file02"], tasks: [] };
      expect([text, sorted(inEditor(text)), sorted(inBook(text))]).toEqual([text, shown, shown]);
      for (const page of [editorPage(text), bookPage(text).html]) expect([text, sorted(await shownIn(page, shown))]).toEqual([text, shown]);
    }
    const page = editorPage(`[${one} ${two}](note://${ID})`);
    expect(page.match(/<img [^>]*alt="(Stage|Gate)"/g)).toHaveLength(2);
    // In the text only the pictures are drawn, each with its own name. The signs of the link stay text around them.
    expect(page.match(/<figcaption[^>]*>(Stage|Gate)</g)).toHaveLength(2);
    expect(page.replace(/<[^>]*>/g, "")).toBe(`[Stage Gate](note://${ID})`);
    expect(page).not.toContain("data-note-href");
  });

  test.each([
    ["in a notice", "![Stage](attach://file01)", (link: string) => `:::info\n${link}\n:::`],
    ["in a cell", "![Stage](attach://file01)", (link: string) => `| a |\n| --- |\n| ${link} |`],
    ["in the title of a column", "![Stage](attach://file01)", (link: string) => `| ${link} |\n| --- |\n| a |`],
    ["whose address is a word", "![Stage][p]", (link: string) => `${link}\n\n[p]: attach://file01`],
  ])("a link around a picture %s stays as it is written in the text, and counts", async (_name, picture, around) => {
    const link = `[${picture}](note://${ID})`;
    const text = around(link);
    const page = editorPage(text);
    expect(page.replace(/<[^>]*>/g, "")).toContain(link);
    expect(page).not.toMatch(/k2b-reference|cm-image-widget/);
    expect([inEditor(text), inBook(text)]).toEqual(Array(2).fill({ links: [ID], files: ["file01"], tasks: [] }));
  });

  test("a link around a picture that nothing can show stays as it is written, and counts", () => {
    const text = `[![Stage](ftp://example.test/stage.png)](note://${ID})`;
    expect(editorPage(text).replace(/<[^>]*>/g, "")).toBe(text);
    expect([inEditor(text).links, inBook(text).links]).toEqual([[ID], [ID]]);
  });

  /** The guide names these ("Links, files and tasks"). When both draw them alike one day, the guide changes with this test. */
  test.each([
    ["between two prices in a cell", table(`$5 ${LINK} to $7`, "x"), [ID], []],
    ["between \\( and \\)", `The office \\(${LINK}\\) opens`, [ID], []],
    ["between \\( and \\) in a cell", table(`\\(${LINK}\\)`, "x"), [ID], []],
    ["between a price in bold words and another price", `**Costs $5** for ${LINK} and $7`, [], [ID]],
    ["in a formula block with a sign for money", `$$\n5$ ${LINK}\n$$`, [ID], []],
    ["an address in a notice above", `:::info\nWords\n\n[p]: note://${ID}\n:::\n\nSee [the plan][p]`, [ID], []],
    ["between two prices in a notice", `:::info\n$5 ${LINK} to $7\n:::`, [ID], []],
    ["between two prices in a row of a table in a list", `- Item\n\n${indented("  ", table("$5", LINK, "$7"))}`, [], [ID]],
    ["in a cell without a column title", `| a |\n| --- |\n| b | ${LINK} |`, [ID], []],
  ])("%s: each page counts its own links", async (_name, text, editor, book) => {
    expect([inEditor(text).links, inBook(text).links]).toEqual([editor, book]);
    expect([(await shownIn(editorPage(text))).links, (await shownIn(bookPage(text).html)).links]).toEqual([editor, book]);
  });

  test("an address without a name is text, in the editor and in Book", async () => {
    for (const text of [
      `# Note\n\nnote://${ID}`,
      `- note://${ID}\n- See note://${ID}#site.`,
      `| note://${ID} |\n| --- |\n| note://${ID} |`,
    ]) {
      expect([text, inEditor(text).links, inBook(text).links]).toEqual([text, [], []]);
      expect([text, (await shownIn(editorPage(text))).links, (await shownIn(bookPage(text).html)).links]).toEqual([text, [], []]);
    }
  });

  test("a link in a notice stands where its own sign is in the text, also behind the signs of a quote", () => {
    for (const text of [
      `:::info\n\n  Words\n\n- See ${LINK}\n:::`,
      `> [!recipe] Pancakes\n>\n>   Words\n>\n > - See ${LINK}`,
      `Above\n\n>[!recipe]\n>\t[a](note://note02)\nand ${LINK}`,
    ])
      expect([text, drawnInEditor(text).links.get(ID)]).toEqual([text, text.indexOf(LINK)]);
  });

  test("each note counts once, in the order of the text", () => {
    expect(inEditor(`[b](note://note02) ${LINK} [again](note://note02#site)`).links).toEqual(["note02", ID]);
  });

  // So long that its pieces are drawn one by one, as those of a long note are.
  const more = `\n\n${"Words. ".repeat(6_000)}`;

  test.each(PARTS)(
    "the first link to a note is found without drawing the whole text, random notes, part %i",
    (part) => {
      for (let seed = part * PART + 1; seed <= (part + 1) * PART; seed++) {
        // Every link leads to the same note, except by a word: that one has no address of its own to be found by.
        const text = randomNote(seed)
          .replace(/^([ >]*\[[^\]]+\]: note:\/\/)N\d/gm, "$1M0")
          .replace(/N\d{5}/g, ID);
        const at = drawnInEditor(text).links.get(ID);
        for (const note of [text, text + more]) expect([seed, text, firstLinkInEditor(note, ID)?.from]).toEqual([seed, text, at]);
      }
    },
    30_000,
  );

  test("the sentence around a link is the one the page draws, also behind an example of it", () => {
    expect(linkSentenceOf(`| Who\`s | see ${LINK} first |\n| --- | --- |\n| What\`s | x |`, ID)).toBe("Who`s see Plan first");
    expect(linkSentenceOf(`<!-- Old: ${LINK} -->\nNew: ${LINK} & more`, ID)).toBe("New: Plan & more");
    expect(linkSentenceOf(`| Example |\n| --- |\n| \`${LINK}\` for the ${LINK} |`, ID)).toBe("Plan for the Plan");
  });
});

describe("tasks", () => {
  test.each([
    ["a tab behind the box", "- [ ]\tTents"],
    ["below another task", "- [ ] Tents\n  - [ ] Pegs"],
    ["four spaces in", "- Tents\n    - [ ] Pegs"],
    ["a number", "1. [ ] Tents"],
  ])("%s: has a box in the editor and in Book", async (_name, text) => {
    for (const page of [editorPage(text), bookPage(text).html]) expect((await shownIn(page)).tasks.length).toBeGreaterThan(0);
    expect([text, inEditor(text).tasks]).toEqual([text, inBook(text).tasks]);
  });

  test.each([
    ["between formula signs", "$$\n- [ ] x\n$$"],
    ["in code", "```\n- [ ] x\n```"],
    ["without a space", "- [ ]Tents"],
    ["without a list", "[ ] Tents"],
    ["in a query", ":::query\n- [ ] x\n:::"],
  ])("%s: has none", (_name, text) => {
    expect([text, inEditor(text).tasks, inBook(text).tasks]).toEqual([text, [], []]);
  });

  /** The guide names these ("Links, files and tasks"). When both draw them alike one day, the guide changes with this test. */
  test.each([
    ["in a quote", "> - [ ] Tents", 0, 1],
    ["in a notice", ":::info\n- [ ] Tents\n:::", 0, 1],
    ["in a notice in the form of a quote", "> [!recipe]\n> - [ ] Tents", 0, 1],
    ["behind a second mark on its line", "- - [ ] Tents", 0, 1],
    ["below a second mark on one line", "- - Tents\n    - [ ] Pegs", 0, 1],
    ["without words", "- [ ] ", 1, 0],
  ])("%s: each page counts its own boxes", async (_name, text, editor, book) => {
    expect([inEditor(text).tasks.length, inBook(text).tasks.length]).toEqual([editor, book]);
    expect([(await shownIn(editorPage(text))).tasks.length, (await shownIn(bookPage(text).html)).tasks.length]).toEqual([editor, book]);
  });
});
