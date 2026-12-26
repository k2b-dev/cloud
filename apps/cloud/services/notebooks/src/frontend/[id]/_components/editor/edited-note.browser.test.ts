/**
 * The editor draws again only what an edit can change (#6943). An edit can change the meaning of text far away, such as
 * a fence that opens above a formula. So after each edit the open editor must show what a new one shows.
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
  "$x$",
  "`$y$`",
  "echo $HOME\n",
  "ls -la\n",
  "[a](https://example.com/c)",
  "![b](attach://Pict02 =120x80)",
  "| x | y |\n",
];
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
  "the open editor shows what a new one shows after each of many random edits by two people, seed %d",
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
      const edit = async (from: number, to: number, insert: string) => {
        const by = next() < 0.3 ? "peer" : "me";
        const context = JSON.stringify({ by, from, to, insert, text });
        text = text.slice(0, from) + insert + text.slice(to);
        const after = await page.evaluate(
          ([from, to, insert, by]) => {
            window.noteHarness.edit(from, to, insert, by);
            return { text: window.noteHarness.editorText(), ...window.noteHarness.besideNew() };
          },
          [from, to, insert, by] as const,
        );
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
        } else if (what < 0.45) await edit(at, Math.min(text.length, at + 1 + Math.floor(next() * 3)), "");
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

test("formulas are drawn again as soon as a code block above them is closed, also when another person writes it", async () => {
  const costs = "# Costs\n\nWrite here\n\n$$\nE = mc^2\n$$\n\nInline $a^2 + b^2$ here.\n\nLast line";
  for (const line of ["echo $HOME", "const a = `${b}`;"])
    for (const by of ["me", "peer"] as const) {
      const page = await openNote(browser, server.url, costs, "Costs", VIEWPORT);
      const errors = pageErrors(page);
      try {
        const formulas = page.locator(".cm-katex-block, .cm-katex-inline");
        expect(await formulas.count()).toBe(2);
        if (by === "me") {
          await page.evaluate(() => window.noteHarness.placeCaret("Write here", "Write here".length));
          for (const key of ["Enter", "Enter", "`", "`", "`", "Escape", "Enter"]) await page.keyboard.press(key);
          await page.keyboard.type(line);
          for (const key of ["Enter", "`", "`", "`"]) await page.keyboard.press(key);
        } else
          await page.evaluate((line) => {
            let at = "# Costs\n\nWrite here".length;
            for (const key of ["\n", "\n", "`", "`", "`", "\n", ...line, "\n", "`", "`", "`"])
              window.noteHarness.edit(at, at++, key, "peer");
          }, line);
        await page.evaluate(() => window.noteHarness.settle());
        expect(await formulas.count(), `${line}, ${by}`).toBe(2);
        await showsTheSame(page, `${line}, ${by}`);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
}, 120_000);
