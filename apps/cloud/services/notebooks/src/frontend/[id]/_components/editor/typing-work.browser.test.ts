/**
 * Counts the work of one key and one click in a long note instead of timing it, so every run can hold it (#6943). A key
 * may change the editor once, must not read the whole note again, and leaves every other block as it is drawn. The
 * nightly run times the same note (`typing-budget.test-fixture.ts`).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../../../../packages/ui/test/browser";
import type { EditorWork } from "./editor-work.browser-harness";
import { openNote } from "./long-note.browser";
import { longNote, writingLine } from "./long-note.fixture";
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

const KEYS = "steady";
/** Longer than the pause after which the previews read the note once more. */
const PAUSE = 700;

const pause = (page: Page) => page.evaluate((time) => new Promise<void>((resolve) => setTimeout(resolve, time)), PAUSE);

/** The start of a cell: its middle can hold a tag, which opens on a click. */
const ON_WORDS = { x: 14, y: 12 };

const count = async (page: Page, act: () => Promise<void>, { typing = false } = {}): Promise<EditorWork> => {
  const running = await page.evaluateHandle((typing) => window.noteHarness.countWork(typing), typing);
  await act();
  return running.evaluate((stop) => stop());
};

/** What typing costs, and what follows once the person pauses. */
const typed = async (page: Page) => {
  await page.keyboard.type(" ");
  await pause(page);
  const keys = await count(page, () => page.keyboard.type(KEYS, { delay: 40 }), { typing: true });
  const after = await count(page, () => pause(page));
  return { keys: summary(keys), partsRead: keys.partsRead / KEYS.length, after: summary(after) };
};

const READS_AFTER_A_PAUSE = 6;
/** The caret lands in the cell's tag, which then shows its source. */
const READS_FOR_A_CLICK = 1;
/** The toolbar checks that its tab stop is still shown, once for each state it takes; it has 26 controls. */
const BOXES_FOR_A_CLICK = 4;
/** A new line can end or begin any block, so each kind of block that is found in the text looks for its own once. */
const READS_FOR_A_LINE = 7;

/** The previews and the draft read the text after the pause; nothing that is drawn changes. */
const expectPause = (after: ReturnType<typeof summary>) => {
  expect(after).toEqual({ ...NOTHING, noteReads: expect.any(Number) });
  expect(after.noteReads).toBeLessThanOrEqual(READS_AFTER_A_PAUSE);
};

const NOTHING = { updates: 0, withoutEdit: [], selections: 0, cellCarets: 0, noteReads: 0, blocks: {}, surface: 0, toolbarBoxes: 0 };

/** Tall enough that every kind of block below the paragraph is drawn. */
const open = async () => {
  const page = await openNote(browser, server.url, longNote, writingLine(3), { width: 1280, height: 2600 });
  return { page, errors: pageErrors(page) };
};

test("a key in the text changes the editor once, reads no whole note and leaves every other block alone", async () => {
  const { page, errors } = await open();
  try {
    await page.evaluate((line) => window.noteHarness.placeCaret(line, line.length), writingLine(3));
    const { keys, partsRead, after } = await typed(page);
    expect(keys).toEqual({ ...NOTHING, updates: KEYS.length, selections: KEYS.length });
    // The visible lines may be read, but all reads of a key together stay below the length of the note.
    expect(partsRead).toBeLessThan(1);
    expectPause(after);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

/** `‸` is the caret. A line is words unless it is block syntax itself, whatever it starts with and whatever it holds. */
const LINES = [
  "– a dash ‸line",
  "→ an arrow ‸line",
  "… and so ‸on",
  "€ 12 ‸costs",
  "+49 731 12‸34",
  "-5 degr‸ees",
  "§ 12 of the ‸law",
  "~5 peo‸ple",
  "%done n‸ow",
  "A or ‸B | C here",
  "email <a@b.de>‸ now",
  "<a@b.de> wro‸te",
  "```js\nif (a ‸|| b) {\n}\n```",
  "```js\nconst total = ‸5;\n```",
  "- [x] A | ‸B",
  "> Quoted | wor‸ds",
  "#12 is ‸open",
  "@anna will ‸call",
  "$12 a mo‸nth",
  "🎉 Fer‸tig",
  "Übe‸r",
  "(c‸) in brackets",
  "[^1]: A sou‸rce",
];

/** Lines of random words, signs and code, the same in every run. */
const randomLines = () => {
  let seed = 6943;
  const pick = <T>(from: readonly T[]) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return from[Math.floor((seed / 2 ** 32) * from.length)]!;
  };
  const words = ["word", "Straße", "über", "naïve", "12", "a || b", "x => y", "5 < 6", "<b@c.de>", "f(x)", "arr[0]", "日本語"];
  const signs = [..."–—→…€§%&„“»«()[]{}/;,.!?+-=~|*_\\", "🎉", "👩‍👩‍👧", "✓", "&&", "-5", "+49", "::", "--flag"];
  return Array.from({ length: 12 }, () => `${pick([...signs, ...words])} ${pick(words)} ${pick(signs)} ${pick(words)} an‸d on`);
};

test("a key in a line reads no whole note, whatever the line starts with or holds", async () => {
  const lines = [...LINES, ...randomLines()];
  const plain = (text: string) => text.replaceAll("‸", "");
  const note = longNote.replace(writingLine(3), () => `${writingLine(3)}\n\n${lines.map(plain).join("\n\n")}`);
  const page = await openNote(browser, server.url, note, writingLine(3), { width: 1280, height: 2600 });
  const errors = pageErrors(page);
  try {
    const found: Record<string, unknown> = {};
    for (const line of lines) {
      await page.evaluate(([text, offset]) => window.noteHarness.placeCaret(text, offset), [plain(line), line.indexOf("‸")] as const);
      await page.keyboard.type("a");
      await pause(page);
      const { updates, noteReads, blocks } = summary(await count(page, () => page.keyboard.type("bc", { delay: 40 }), { typing: true }));
      found[line] = { updates, noteReads, blocks };
    }
    expect(found).toEqual(Object.fromEntries(lines.map((line) => [line, { updates: 2, noteReads: 0, blocks: {} }])));
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 180_000);

test("a key in a table cell changes the editor once, reads no whole note and leaves every other block alone", async () => {
  const { page, errors } = await open();
  try {
    await page.evaluate((line) => window.noteHarness.placeCaret(line, line.length), writingLine(3));
    await page.locator(".k2b-ste-cell", { hasText: "Part 3.2" }).click({ position: ON_WORDS });
    const { keys, partsRead, after } = await typed(page);
    expect(keys).toEqual({ ...NOTHING, updates: KEYS.length, selections: KEYS.length });
    // The visible lines may be read, but all reads of a key together stay below the length of the note.
    expect(partsRead).toBeLessThan(1);
    expectPause(after);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("a click into a table cell places the caret once and measures only the toolbar's tab stop", async () => {
  const { page, errors } = await open();
  try {
    await page.evaluate((line) => window.noteHarness.placeCaret(line, line.length), writingLine(3));
    const cell = page.locator(".k2b-ste-cell", { hasText: "Part 3.2" });
    // The pointer is there first: its hover shows the table's grips.
    await cell.hover({ position: ON_WORDS });
    await pause(page);
    const counted = await count(page, () => cell.click({ position: ON_WORDS }).then(() => pause(page)));
    const { toolbarBoxes, ...click } = summary(counted);
    // The press, the caret and the release; the blocks wait for the release so nothing moves under the pointer.
    // The cell shows its source instead of the tag, which takes one caret; the browser has set every other one.
    expect(click).toEqual({
      updates: 3,
      withoutEdit: expect.any(Array),
      selections: 1,
      cellCarets: 1,
      noteReads: expect.any(Number),
      blocks: {},
      surface: 0,
    });
    expect(click.noteReads).toBeLessThanOrEqual(READS_FOR_A_CLICK);
    expect(toolbarBoxes).toBeLessThanOrEqual(BOXES_FOR_A_CLICK);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("a click shows the caret in the cell first, and the toolbar gets the menu of the table after that frame", async () => {
  const { page, errors } = await open();
  try {
    await page.evaluate((line) => window.noteHarness.placeCaret(line, line.length), writingLine(3));
    const menu = '.notebooks-editor-toolbar button[aria-label="Edit table"]';
    const first = await page.evaluateHandle((menu) => {
      let withMenu: boolean | undefined;
      const shown = window.editorTimes.until("pointerdown", () => {
        if (!document.querySelector('.k2b-ste-cell[data-editing="1"]:focus')) return false;
        withMenu = !!document.querySelector(menu);
        return true;
      });
      return { done: shown.then(() => withMenu) };
    }, menu);
    await page.locator(".k2b-ste-cell", { hasText: "Part 3.2" }).click({ position: ON_WORDS });
    expect(await first.evaluate(({ done }) => done)).toBe(false);
    await page.locator(menu).waitFor();
    // Back in the text the bar is the old one again.
    await page.evaluate((line) => window.noteHarness.placeCaret(line, line.length), writingLine(3));
    await page.locator(menu).waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("a new line above the blocks moves them and draws none of them again", async () => {
  const { page, errors } = await open();
  try {
    await page.evaluate((line) => window.noteHarness.placeCaret(line, line.length), writingLine(3));
    await page.keyboard.type(" ");
    await pause(page);
    const { updates, noteReads, blocks } = summary(await count(page, () => page.keyboard.press("Enter"), { typing: true }));
    expect({ updates, blocks }).toEqual({ updates: 1, blocks: {} });
    expect(noteReads).toBeLessThanOrEqual(READS_FOR_A_LINE);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("the menu after / on a new line reads no whole note and draws no block again", async () => {
  const { page, errors } = await open();
  try {
    await page.evaluate((line) => window.noteHarness.placeCaret(line, line.length), writingLine(3));
    await page.keyboard.press("Enter");
    await pause(page);
    const { noteReads, blocks } = summary(
      await count(
        page,
        async () => {
          await page.keyboard.press("/");
          await page.locator(".cm-tooltip-autocomplete li").first().waitFor();
        },
        { typing: true },
      ),
    );
    expect({ noteReads, blocks }).toEqual({ noteReads: 0, blocks: {} });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

/** The counts that are held for every key, with the blocks by name, so a failure names each one once. */
const summary = ({ otherBlocks, suggestions: _suggestions, lateParses: _lateParses, partsRead: _partsRead, ...counts }: EditorWork) => {
  const blocks: Record<string, number> = {};
  for (const name of otherBlocks) blocks[name] = (blocks[name] ?? 0) + 1;
  return { ...counts, blocks };
};
