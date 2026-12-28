/**
 * An edit can change the meaning of text far away, such as a fence that opens above a formula. The next click, and
 * leaving the editor, read the note again. After either the open editor must show what a new one shows (#6943).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../../../../packages/ui/test/browser";
import { openNote } from "./long-note.browser";
import { startNotebookEditorFixture } from "./shared-text-editor.browser-fixture";

let browser: Browser;
let server: Awaited<ReturnType<typeof startNotebookEditorFixture>>;
beforeAll(async () => {
  server = await startNotebookEditorFixture();
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop();
});

/** Tall enough that the whole note is drawn. */
const VIEWPORT = { width: 1280, height: 5000 };

const note = `# Costs

Write here with $a^2 + b^2$ and #tag -> \`code\`, ==marked==, H~2~O and **bold**.

$$
E = mc^2
$$

- [ ] First task
- [x] Second task
  - inside $c$

@costs
| Item | Price |
| --- | ---: |
| Desk #new | 12 |
| Lamp $d$ | 3 |

![Plan](attach://Pict01 =120x80)

:::warning Budget
**Approve** the budget
:::

A [link](https://example.com/a) and https://example.com/b, \`$no$\`
and more \`code\` in the same paragraph \\(e\\).

\`\`\`js
const total = \`\${price}\`; // #notag
\`\`\`

@project
:::data
status: planned
:::

> Quoted $f$ words

Last line #end`;

/** A small generator with a fixed seed, so every run makes the same edits. */
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

const LETTERS = ["a", "b", " ", "y", "7"];
const PIECES = [
  ..."`\\$|#*<>[]=~^@-",
  "$$",
  "\\(",
  "\\)",
  "\n",
  "\n\n",
  "    ",
  "- [ ] ",
  " -> ",
  "#tag ",
  "/alpha",
  "$x$",
  "`$y$`",
  "echo $HOME\n",
  "ls -la\n",
  "[a](https://example.com/c)",
  "![b](attach://Pict02 =120x80)",
  "| x | y |\n",
];
/** What a person writes between two words. */
const WORDS = [" #project/alpha", " #tag/b for", " $x$", " ==new==", " `code`"];
/** Blocks that stay open for some edits, each with its end. */
const BLOCKS = [
  ["```\n", "```\n"],
  ["```sh\necho $HOME\n", "```\n"],
  ["```js\nconst a = `${b}`;\n", "```\n"],
  ["```math\n", "```\n"],
  ["~~~\n", "~~~\n"],
  ["$$\n", "$$\n"],
  [":::note\n", ":::\n"],
  [":::data\n", ":::\n"],
  ["<!--\n", "-->\n"],
  ["<div>\n", "</div>\n\n"],
  ["words `open\n", "closed` words\n"],
] as const;

const STEPS = 100;
/** The note starts again after this many edits, before it is only fragments. */
const ROUND = 50;

const showsTheSame = async (page: Page, context: string) => {
  const { open, built } = await page.evaluate(() => window.noteHarness.besideNew());
  expect(open, context).toEqual(built);
};

test.each([1, 2, 3])(
  "after an edit and a click, or after leaving, the open editor shows what a new one shows, by two people, seed %d",
  async (seed) => {
    const next = random(seed);
    const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
    const page = await openNote(browser, server.url, note, "Costs", VIEWPORT);
    const errors = pageErrors(page);
    try {
      await page.evaluate(() => window.noteHarness.placeCaret("Write here", 5));
      await showsTheSame(page, "at the start");
      let text = note;
      let open: { end: string; at: number }[] = [];
      // A person types letter by letter, a paste comes at once.
      const edit = async (from: number, to: number, insert: string, typed = next() < 0.5) => {
        const by = next() < 0.3 ? "peer" : "me";
        const how = next() < 0.3 ? "leave" : "click";
        const context = JSON.stringify({ by, how, typed, from, to, insert, text });
        const whole = from === 0 && to === text.length;
        const before = text;
        text = text.slice(0, from) + insert + text.slice(to);
        const after = await page.evaluate(
          async ([from, to, insert, by, how, typed]) => {
            const [first = "", ...rest] = typed ? insert : [insert];
            const { keeps } = window.noteHarness.blocks();
            window.noteHarness.edit(from, to, first, by);
            rest.forEach((letter, at) => window.noteHarness.edit(from + at + 1, from + at + 1, letter, by));
            await window.noteHarness.readAgain(how);
            return { text: window.noteHarness.editorText(), keeps, ...window.noteHarness.besideNew() };
          },
          [from, to, insert, by, how, typed] as const,
        );
        // At a drawn block an edit of this person gets a line of its own, or only marks the block
        // (`drawn-blocks-ways.browser.test.ts`). No letter is lost with that.
        if (by === "me" && !whole) {
          const letters = (note: string) => [...note.replaceAll("\n", "")].sort().join("");
          if (!after.keeps) expect([letters(text), letters(before)], context).toContain(letters(after.text));
          text = after.text;
        }
        expect(after.text).toBe(text);
        expect(after.open, context).toEqual(after.built);
      };
      const lineStart = (after: number) => {
        const starts = [0, ...[...text.matchAll(/\n/g)].map(({ index }) => index + 1)].filter((start) => start >= after);
        return starts.length ? pick(starts) : text.length;
      };
      for (let step = 0; step < STEPS; step++) {
        if (step && step % ROUND === 0) {
          await edit(0, text.length, note);
          open = [];
        }
        const what = next();
        const at = Math.floor(next() * (text.length + 1));
        if (open.length && what < 0.15) {
          const block = open.splice(Math.floor(next() * open.length), 1)[0]!;
          const from = lineStart(block.at);
          await edit(from, from, block.end);
        } else if (what < 0.3) {
          const [start, end] = pick(BLOCKS);
          const from = lineStart(0);
          await edit(from, from, start);
          open.push({ end, at: from + start.length });
        } else if (what < 0.4) {
          const gaps = [...text.matchAll(/(?<=\w) (?=\w)/g)];
          const gap = gaps.length ? pick(gaps).index : text.length;
          await edit(gap, gap, pick(WORDS), true);
        } else if (what < 0.5) await edit(at, Math.min(text.length, at + 1 + Math.floor(next() * 3)), "");
        else if (what < 0.7) await edit(at, at, pick(PIECES));
        else await edit(at, at, pick(LETTERS));
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  120_000,
);
