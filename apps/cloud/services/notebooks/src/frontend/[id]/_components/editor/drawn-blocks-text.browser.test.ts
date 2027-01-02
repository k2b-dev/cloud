/**
 * An edit beside or in a block that is drawn in place of its source gives the same text as in the source view (#6944),
 * also while another person changes that block. The caret never stands in what is hidden, and undo leads back.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, pageErrors } from "../../../../../../../../../packages/ui/test/browser";
import { CASES, EDITS, play, THEIRS } from "./drawn-blocks.fixture";
import { DRAWN_BLOCKS, drawingsOf } from "./every-kind.fixture";
import { openNote } from "./long-note.browser";
import { startNotebookEditorFixture } from "./shared-text-editor.browser-fixture";

const drawings = drawingsOf(Object.values(DRAWN_BLOCKS).join("\n\n"));
let browser: Browser;
let server: Awaited<ReturnType<typeof startNotebookEditorFixture>>;
/** Two views of the same note each: one draws the blocks, the other one is the source view. */
let views: { rich: Page; source: Page; errors: string[][] }[];
beforeAll(async () => {
  server = await startNotebookEditorFixture();
  browser = await launchBrowser();
  const open = async (rich: boolean) => {
    const page = await openNote(browser, server.url, "# Title\n\nAbove", "Title", { width: 1000, height: 700 }, { drawings });
    if (!rich) await page.evaluate(() => window.noteHarness.setRich(false));
    return page;
  };
  views = await Promise.all(
    Array.from({ length: 4 }, async () => {
      const [rich, source] = await Promise.all([open(true), open(false)]);
      return { rich, source, errors: [pageErrors(rich), pageErrors(source)] };
    }),
  );
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop();
});

type Job = Parameters<typeof play>[1];

/** Makes every edit in both views and returns what differs. */
const differences = async (jobs: Job[], known: (job: Job) => boolean) => {
  const found: string[] = [];
  let next = 0;
  const work = async ({ rich, source, errors }: (typeof views)[number]) => {
    for (let job = jobs[next++]; job; job = jobs[next++]) {
      const name = `${job.block.name}, ${job.place}: ${job.edit}${job.theirs ? `, and the other person ${job.theirs}` : ""}`;
      const both = await Promise.allSettled([play(rich, job), play(source, job)]);
      const [drawn, plain] = both.flatMap((made) => (made.status === "fulfilled" ? [made.value] : []));
      if (!drawn || !plain) {
        const [reason] = both.flatMap((made) => (made.status === "rejected" ? [`${made.reason}`.split("\n")[0]] : []));
        found.push(`${name}: ${reason}`);
        break;
      }
      if (drawn.hidden) found.push(`${name}: the caret is in what is hidden`);
      if (drawn.back !== drawn.start && plain.back === plain.start) found.push(`${name}: undo leads to ${JSON.stringify(drawn.back)}`);
      if ((drawn.text === plain.text) === known(job))
        found.push(`${name}: ${JSON.stringify(drawn.text)}, and in the source view ${JSON.stringify(plain.text)}`);
      if (!job.theirs && ["above", "below"].includes(job.place) && drawn.drawn === 0) found.push(`${name}: the block is not drawn`);
    }
    expect(errors).toEqual([[], []]);
  };
  await Promise.all(views.map(work));
  return found.sort();
};

/** The same on `main`: the bullet of an item is drawn, and a delete at the start of the item takes all of it. The empty
 *  line beside a table keeps its line break from a delete that the browser makes on its own, and such a delete in front of
 *  a heading meets the `##` that is not shown. */
const DELETES_FORWARD = ["Delete", "Delete held", "delete a word", "cut", "the browser deletes"];
const BROWSER_DELETES_BACK = ["the browser deletes back", "the browser deletes back twice", "a key without a name deletes back"];
/** Beside a drawn table the empty line stays, so that what a person writes there is text; the source view leaves it to them. */
const BESIDE_A_TABLE = ["letter", "Backspace", "Delete", "the browser deletes"];
const LIKE_MAIN: Record<string, readonly string[]> = {
  "list, below": [...DELETES_FORWARD, ...BROWSER_DELETES_BACK],
  "list, end": ["the browser deletes"],
  "nested list, below": [...DELETES_FORWARD, ...BROWSER_DELETES_BACK],
  // A browser that deletes on its own, which no key does, meets the sign of the quote that is not shown.
  "quote, above": browserName === "webkit" ? ["the browser deletes"] : [],
  "quote, below": ["the browser deletes back"],
  "quote, end": ["the browser deletes"],
  "sections, below": ["the browser deletes"],
  "table, above": [...BROWSER_DELETES_BACK, "Backspace held", ...BESIDE_A_TABLE],
  "table, below": ["the browser deletes"],
};
const likeMain = ({ block, place, edit }: Job) => LIKE_MAIN[`${block.name}, ${place}`]?.includes(edit) ?? false;

/** Each edit takes one of a few ways to the text. These are the ways that a drawn block once stood in, for every kind; the
 *  other edits run above and below a block between two lines and one in a list. */
const EVERYWHERE = ["letter", "Enter", "Backspace", "Delete", "the browser deletes back", "the browser deletes"];
const IN_FULL = ["diagram", "list"];

test("every edit beside and in a block of every kind", async () => {
  const jobs = CASES.flatMap((block) =>
    block.places.flatMap((place) =>
      (IN_FULL.includes(block.name) && ["above", "below"].includes(place) ? Object.keys(EDITS) : EVERYWHERE).map((edit) => ({
        block,
        place,
        edit,
      })),
    ),
  );
  expect(await differences(jobs, likeMain)).toEqual([]);
}, 120_000);

test("an edit that replaces selected lines and the break between them and a block of any kind", async () => {
  const kinds = CASES.filter(({ name }) => name in DRAWN_BLOCKS || name === "quote");
  const jobs = kinds.flatMap((block) => {
    // A selection from the end of a block shows the source of a formula and a data block only, as on `main`.
    const opens = ["formula", "data", "quote"].includes(block.name);
    return [
      ...(["line above", "lines above", "lines above, backward", ...(opens ? (["line below", "lines below"] as const) : [])] as const).map(
        (place) => ({ block, place, edit: "letter" }),
      ),
      ...(["line above", "lines above", ...(opens ? (["line below"] as const) : [])] as const).map((place) => ({
        block,
        place,
        edit: "the browser deletes back",
      })),
    ];
  });
  // No key does this: a browser that deletes on its own joins the lines and drops the sign of the quote that is not shown.
  const known = ({ block, place, edit }: Job) => block.name === "quote" && place === "line above" && edit === "the browser deletes back";
  expect(await differences(jobs, known)).toEqual([]);
}, 30_000);

test("a block comes back on its own when the editor puts the reading of the text aside", async () => {
  const drawn = await views[0]!.rich.evaluate(async (note) => {
    const { noteHarness } = window;
    const { now } = Date;
    let looks = 0;
    // The machine stands still between any two looks at the clock.
    Date.now = () => now() + 25 * looks++;
    try {
      noteHarness.reset(note);
    } finally {
      Date.now = now;
    }
    const aside = noteHarness.blocks().drawn.length;
    await noteHarness.drawn();
    return [aside, noteHarness.blocks().drawn.length];
  }, `Above\n\n${DRAWN_BLOCKS.diagram}\n\nBelow`);
  expect(drawn).toEqual([0, 1]);
}, 10_000);

const TABLE = "| a | b |\n| - | - |\n| 1 | 2 |";
const IN_ITEM = DRAWN_BLOCKS.diagram.replace(/^/gm, "  ");
/** A selection at the edge of a block, between `[` and `]`, and what has to stay in the note when an edit replaces it. */
const EDGES: Record<string, { before: string; selected: string; after: string; stays: string[] }> = {
  "a diagram and the next item of the list": {
    before: `Costs $n$\n\n- One\n- An item\n${IN_ITEM}`,
    selected: "\n",
    after: "- Next item\n- Last",
    stays: [IN_ITEM, "- Next item\n- Last"],
  },
  "a diagram and a table": {
    before: `Costs $n$\n\nAbove\n${DRAWN_BLOCKS.diagram}`,
    selected: "\n",
    after: `${TABLE}\n\nLast`,
    stays: [DRAWN_BLOCKS.diagram, TABLE],
  },
  "a table and a diagram": {
    before: `Costs $n$\n\nAbove\n\n${TABLE}`,
    selected: "\n",
    after: `${DRAWN_BLOCKS.diagram}\nLast`,
    stays: ["Above", TABLE, DRAWN_BLOCKS.diagram],
  },
  "contents and a diagram": {
    before: `Costs $n$\n\nAbove\n${DRAWN_BLOCKS.toc}`,
    selected: "\n",
    after: `${DRAWN_BLOCKS.diagram}\nLast`,
    stays: ["Above", DRAWN_BLOCKS.toc, DRAWN_BLOCKS.diagram],
  },
  "a chart and the lines below it": {
    before: `Costs $n$\n\nAbove\n${DRAWN_BLOCKS.chart}`,
    selected: "\nBelow\nLast",
    after: "\nEnd",
    stays: [DRAWN_BLOCKS.chart, "End"],
  },
};

test("an edit over the edge of a block takes nothing with it that is not selected", async () => {
  const { rich } = views[0]!;
  const lost: string[] = [];
  for (const [name, { before, selected, after, stays }] of Object.entries(EDGES))
    for (const edit of ["letter", "text without a key", ...(name.includes("list") ? ["the browser deletes"] : [])])
      for (const backward of [false, true]) {
        const [from, to] = [before.length, before.length + selected.length];
        await rich.evaluate(
          async ([note, anchor, head]) => {
            window.noteHarness.reset(note);
            window.noteHarness.caret(anchor, head);
            await window.noteHarness.drawn();
          },
          [before + selected + after, backward ? to : from, backward ? from : to] as const,
        );
        await EDITS[edit]!(rich);
        const text = await rich.evaluate(() => window.noteHarness.drawn().then(() => window.noteHarness.editorText()));
        for (const part of stays) if (!text.includes(part)) lost.push(`${name}, ${edit}: ${JSON.stringify(text)}`);
      }
  expect(lost).toEqual([]);
}, 30_000);

test("an edit beside a block that another person changes at that moment", async () => {
  const edits = ["letter", "Enter", "Backspace", "Delete", "the browser deletes back"];
  const jobs = CASES.filter(({ name }) => ["toc", "list"].includes(name)).flatMap((block) =>
    (["above", "below"] as const).flatMap((place) =>
      Object.keys(THEIRS).flatMap((theirs) => edits.map((edit) => ({ block, place, edit, theirs }))),
    ),
  );
  expect(await differences(jobs, likeMain)).toEqual([]);
}, 60_000);

test("a word that replaces the end of an open source and closes it", async () => {
  // Only Chromium lets a test compose a word.
  const write = EDITS["a composed word"] ?? EDITS.letter!;
  const { rich, source } = views[0]!;
  for (const [first, last] of [
    ["> ```math", "> c\n>] ```\n> More"],
    ["> ```mermaid", "> graph LR\n>] ```\n> More"],
    ["- ```math", "  c\n ] ```\n- More"],
  ]) {
    const marked = `First $n$\n\n${first}\n[${last}\n\nEnd`;
    let selected = [marked.indexOf("["), marked.indexOf("]") - 1] as const;
    const texts: string[] = [];
    for (const page of [rich, source]) {
      // In the source view the same is selected as in the formatted text, where no selection ends in a hidden sign.
      selected = await page.evaluate(
        async ([note, [from, to]]) => {
          window.noteHarness.reset(note);
          window.noteHarness.caret(from, to);
          await window.noteHarness.drawn();
          const { anchor, head } = window.noteHarness.blocks();
          return [anchor, head] as const;
        },
        [marked.replace("[", "").replace("]", ""), selected] as const,
      );
      await write(page);
      texts.push(await page.evaluate(() => window.noteHarness.drawn().then(() => window.noteHarness.editorText())));
    }
    expect(texts[0], first).toBe(texts[1]!);
  }
}, 20_000);

type Step = string | { find: string; insert: string };
/** What a person does from a place in the text, a key or a step back, and what another person changes in between. */
const STEPS: Record<string, { note: string; from: [text: string, offset: number]; steps: Step[] }> = {};
const { formula, diagram, toc } = DRAWN_BLOCKS;
const fence = "```math\na + b\n```";
for (const [kind, source] of Object.entries({ diagram, contents: toc, "formula in a fence": fence, formula }))
  for (const [side, offset] of [
    ["Above", 5],
    ["Below", 0],
  ] as const)
    for (const key of ["z", "Enter", "Backspace"])
      STEPS[`${side === "Above" ? "above" : "below"} a ${kind}: a step back after a new line of the other person, then ${key}`] = {
        note: `First $n$\n\nAbove\n${source}\nBelow`,
        from: [side, offset],
        steps: ["y", { find: "First", insert: "New\nFirst" }, "undo", key],
      };
for (const [kind, source, last] of [
  ["diagram", diagram, "Review\n```"],
  ["formula", formula, "mc^2\n$$"],
  ["contents", toc, "max-depth: 3\n:::"],
] as const)
  STEPS[`Backspace twice below a ${kind} whose last line the other person changes`] = {
    note: `First $n$\n\nAbove\n${source}\nBelow\n\nThe rest of the note.`,
    from: ["Below", 0],
    steps: [{ find: last, insert: last.slice(0, -1) }, "Backspace", "Backspace"],
  };
const sections = `## One\n\n${formula}\n\n## Two\n\n${diagram}\n\n## Three\n\nEnd`;
const list = `Costs $n$\n\n- One\n- Two\n${fence.replace(/^/gm, "  ")}\n- Three\n  - Inside\n${fence.replace(/^/gm, "    ")}\n- Four`;
for (const [name, note, from, key] of [
  ["a section goes down past one with a block", sections, ["## One", 6], "Alt+ArrowDown"],
  ["a section goes up past one with a block", sections, ["## Two", 6], "Alt+ArrowUp"],
  ["a paragraph goes down past a formula", `Costs $n$\n\nWords\n\n${formula}\n\nEnd`, ["Words", 2], "Alt+ArrowDown"],
  ["a paragraph goes up past a formula", `Costs $n$\n\n${formula}\n\nWords`, ["Words", 2], "Alt+ArrowUp"],
  ["a list item goes down past one with a block", list, ["One", 1], "Alt+ArrowDown"],
  ["a list item goes up past one with a block", list, ["Three", 1], "Alt+ArrowUp"],
  ["a list item with a block becomes a number", list, ["Two", 1], "ControlOrMeta+Shift+Digit7"],
  ["a list item with a block becomes text", list, ["Two", 1], "ControlOrMeta+Shift+Digit8"],
  ["Backspace at the start of a list item with a block", list, ["Two", 0], "Backspace"],
  ["Backspace at the start of an inner list item with a block", list, ["Inside", 0], "Backspace"],
] as const)
  STEPS[name] = { note, from: [...from], steps: [key] };

test("steps that lead past a block, move it, or meet the other person's change", async () => {
  const jobs = Object.entries(STEPS);
  const found: string[] = [];
  const work = async ({ rich, source, errors }: (typeof views)[number]) => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const [name, { note, from, steps }] = job;
      const [drawn, plain] = await Promise.all(
        [rich, source].map(async (page) => {
          await page.evaluate(
            async ([note, text, offset]) => {
              window.noteHarness.reset(note);
              window.noteHarness.caret(note.indexOf(text) + offset);
              await window.noteHarness.drawn();
            },
            [note, ...from] as const,
          );
          for (const step of steps) {
            if (step === "undo") await page.evaluate(() => window.noteHarness.undo());
            else if (typeof step === "string") await page.keyboard.press(step);
            else await page.evaluate(({ find, insert }) => window.noteHarness.peerReplace(find, insert), step);
            await page.evaluate(() => window.noteHarness.drawn());
          }
          return page.evaluate(() => window.noteHarness.editorText());
        }),
      );
      if (drawn !== plain || drawn === note)
        found.push(`${name}: ${JSON.stringify(drawn)}, and in the source view ${JSON.stringify(plain)}`);
    }
    expect(errors).toEqual([[], []]);
  };
  await Promise.all(views.map(work));
  expect(found).toEqual([]);
}, 60_000);
