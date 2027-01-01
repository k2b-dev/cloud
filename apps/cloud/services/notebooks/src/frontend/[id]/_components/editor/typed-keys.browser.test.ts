/**
 * Real keys beside and inside every kind of block. Text below a table stays text, with an empty line on both sides. While a person writes, no key may count as leaving the editor: the
 * block around the caret stays open, and every letter arrives (#6943). Edits by calls never notice a lost focus.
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

/** Where the caret stands in a note below. */
const CARET = "¦";
const TABLE = "| A | B |\n| - | - |\n| 1 | 2 |";
const NOTICES = ["note", "info", "success", "warning", "danger"];
const BLOCKS: Record<string, string> = {
  table: TABLE,
  html: "<div>\nwords\n</div>",
  comment: "<!--\nwords\n-->",
  formula: "$$\nx^2\n$$",
  code: "```js\nconst a = 1;\n```",
  diagram: "```mermaid\nflowchart LR\n  A-->B\n```",
  quote: "> words",
  list: "- one\n- [ ] two",
  data: "@facts\n:::data\nweek: 3\n:::",
  ...Object.fromEntries(NOTICES.map((type) => [type, `:::${type} Budget\nwords\n:::`])),
};
/** Blocks that stay drawn while the caret is in the line beside them; the others show their source then. */
const DRAWN: Record<string, string[]> = {
  table: ["k2b-ste-table"],
  formula: ["cm-katex-block"],
  diagram: ["cm-mermaid-widget"],
  data: ["cm-data-block-widget"],
};

const inNotice = (type: string, body: string) => `Start\n\n:::${type} Budget\nWords\n\n${body}\n:::\n\nLast line`;
const PLACES: Record<string, (block: string) => string> = {
  "in the line above": (block) => `Start\n\n${CARET}\n${block}\n\nLast line`,
  "in the line below": (block) => `Start\n\n${block}\n${CARET}\nLast line`,
  "above, in a notice": (block) => inNotice("note", `${CARET}\n${block}\n\nmore words`),
  "below, in a notice": (block) => inNotice("note", `${block}\n${CARET}\nmore words`),
  "below, at the end of a notice": (block) => inNotice("note", `${block}\n${CARET}`),
};

const open = async () => {
  const page = await openNote(browser, server.url, "Start\n\nLast line", "Start", { width: 1280, height: 1400 });
  return { page, errors: pageErrors(page) };
};

const setText = (page: Page, text: string) =>
  page.evaluate((text) => window.noteHarness.edit(0, window.noteHarness.editorText().length, text, "me"), text);

/** The text, with the caret where the mark is, as after a click there. */
const begin = async (page: Page, marked: string) => {
  const at = marked.indexOf(CARET);
  const text = marked.replace(CARET, "");
  // Out of the table first: a cell that goes while somebody writes in it gives the text back.
  await page.locator(".cm-line", { hasText: "Start" }).first().click();
  await setText(page, text);
  await page.locator(".cm-line", { hasText: "Start" }).first().click();
  await page.evaluate(([before, at]) => window.noteHarness.placeCaret(before, at), [text.slice(0, at), at] as const);
};

/** Longer than CodeMirror waits before it tells that the focus has left. */
const BETWEEN_KEYS = 30;

const shown = async (page: Page) => {
  await page.waitForTimeout(BETWEEN_KEYS);
  return page.evaluate(() => {
    const focused = document.activeElement;
    return {
      text: window.noteHarness.editorText(),
      focus: focused?.matches(".k2b-ste-field") ? "cell" : focused?.matches(".cm-content") ? "text" : "elsewhere",
      // The edge stands for the line break beside a drawn block and has no height.
      drawn: [...document.querySelectorAll(".cm-content > :not(.cm-line, .cm-gap, .cm-drawn-block-edge)")].map(
        (block) => block.classList[0],
      ),
    };
  });
};

/** The empty lines keep the table a table and the line after it a block of its own. */
const belowTable = (note: string, keys: string) => note.replace(CARET, `\n${keys}\n`);

test.each(Object.keys(PLACES))(
  "three letters %s of any block arrive, and the block around them stays open",
  async (place) => {
    const { page, errors } = await open();
    try {
      for (const [kind, block] of Object.entries(BLOCKS))
        for (const keys of ["abc", "-->"]) {
          const note = PLACES[place]!(block);
          await begin(page, note);
          await page.keyboard.type(keys, { delay: BETWEEN_KEYS });
          expect(await shown(page), `${keys} beside ${kind}`).toEqual({
            text: kind === "table" && place.includes("below") ? belowTable(note, keys) : note.replace(CARET, keys),
            focus: "text",
            // A data block in a notice is text there.
            drawn: kind === "data" && place.includes("notice") ? [] : (DRAWN[kind] ?? []),
          });
        }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  60_000,
);

test("letters below a table arrive in every kind of notice", async () => {
  const { page, errors } = await open();
  try {
    for (const type of NOTICES) {
      const note = inNotice(type, `${TABLE}\n${CARET}\nmore words`);
      await begin(page, note);
      await page.keyboard.type("abc", { delay: BETWEEN_KEYS });
      expect(await shown(page), type).toEqual({ text: belowTable(note, "abc"), focus: "text", drawn: ["k2b-ste-table"] });
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("a table pasted above a block takes the caret, and the next letters arrive in its last cell", async () => {
  const { page, errors } = await open();
  try {
    for (const kind of ["formula", "note"])
      for (const place of ["in the line above", "above, in a notice"]) {
        const note = PLACES[place]!(BLOCKS[kind]!);
        await begin(page, note);
        await page.evaluate((text) => {
          const clipboardData = new DataTransfer();
          clipboardData.setData("text/plain", text);
          document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
        }, "| X | Y |\n| - | - |\n| 7 | 8 |");
        await page.waitForTimeout(BETWEEN_KEYS);
        await page.keyboard.type("abc", { delay: BETWEEN_KEYS });
        // The block below shows its source, as before the paste: the caret is still beside it.
        expect(await shown(page), `above ${kind}, ${place}`).toEqual({
          text: note.replace(CARET, "| X | Y |\n| - | - |\n| 7 | 8abc |"),
          focus: "cell",
          drawn: ["k2b-ste-table"],
        });
      }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test.each([
  ["opens a list", ["-", "Space", "x", "y"], "\n- xy\n"],
  ["opens a quote", [">", "Space", "x", "y"], "> xy\n"],
  ["opens a heading", ["#", "#", "Space", "x"], "## x\n"],
  ["opens a code block", ["~", "~", "~", "s", "h"], "\n~~~sh\n"],
  ["leaves the line empty", ["a", "Backspace", "b", "c"], "\nbc\n"],
] as const)(
  "keys below a table: one that %s leaves the table as it is, and the person writes on in the text",
  async (_, keys, written) => {
    const { page, errors } = await open();
    try {
      const note = inNotice("note", `${TABLE}\n${CARET}\nmore words`);
      await begin(page, note);
      for (const key of keys) await page.keyboard.press(key, { delay: BETWEEN_KEYS });
      expect(await shown(page)).toEqual({
        text: note.replace(CARET, written),
        focus: "text",
        drawn: ["k2b-ste-table"],
      });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  30_000,
);

/** A small generator with a fixed seed, so every run types the same. */
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

/** Without brackets and quotes, which the editor closes itself, and without `|`, which a cell escapes. */
const TYPED = ["abc", "xy", "-->", "--", "> q", "- x", "1. y", "$$", "$x$", ":::", "==m==", "#tag", "<br>", "##", "~~~", "->"];
const STEPS = 40;
/** The note starts again after this many steps, before it is only fragments. */
const ROUND = 10;

test("random keys at random lines of a note with every kind of block all arrive", async () => {
  const next = random(1);
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const note = [
    "Start",
    ...Object.values(BLOCKS).flatMap((block) => ["", block, ""]),
    ...Object.values(BLOCKS)
      .slice(0, 7)
      .map((block) => `:::${pick(NOTICES)} Budget\nWords\n\n${block}\n\nmore words\n:::\n`),
    "Last line",
  ].join("\n");
  const { page, errors } = await open();
  try {
    let text = note;
    const done: string[] = [];
    for (let step = 0; step < STEPS; step++) {
      if (step % ROUND === 0) {
        text = note;
        await setText(page, text);
        await page.evaluate(() => window.noteHarness.showText("Start"));
        await page.locator(".cm-line", { hasText: "Start" }).first().click();
        done.length = 0;
      }
      const lines = text.split("\n");
      const inTable = (line: number): boolean => !!lines[line] && (lines[line]!.startsWith("|") || inTable(line - 1));
      // A row has cells of its own.
      const places = lines.flatMap((_, line) => (inTable(line) ? [] : [line]));
      // Most of what a key can turn into something else is directly below a table.
      const belowTables = places.filter((line) => inTable(line - 1));
      const line = pick(belowTables.length && next() < 0.3 ? belowTables : places);
      const at = lines.slice(0, line + 1).join("\n").length;
      const keys = pick(TYPED);
      done.push(`${keys} at ${at}`);
      await page.evaluate(([before, at]) => window.noteHarness.placeCaret(before, at), [text.slice(0, at), at] as const);
      await page.keyboard.type(keys, { delay: BETWEEN_KEYS });
      text = text.slice(0, at) + keys + text.slice(at);
      const { text: found, focus } = await shown(page);
      // Beside a table the editor adds empty lines, and nothing else.
      expect(found.replaceAll("\n", ""), done.join(", ")).toBe(text.replaceAll("\n", ""));
      text = found;
      expect(focus, done.join(", ")).not.toBe("elsewhere");
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 90_000);
