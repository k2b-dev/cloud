/**
 * Counts the work of one key and one click in a long note instead of timing it, so every run can hold it (#6943). A key
 * may change the editor once and leaves every table as it is drawn. The nightly run times the same note
 * (`typing-budget.test-fixture.ts`).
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
  return { keys: summary(keys), after: summary(after) };
};

const READS_AFTER_A_PAUSE = 6;
/** Each kind of block that is found in the text looks for its own once the button is up. */
const READS_FOR_A_CLICK = 6;
/** The toolbar checks that its tab stop is still shown, once for each state it takes; it has 26 controls. */
const BOXES_FOR_A_CLICK = 4;
/** Each kind of block that is found in the text looks for its own once. The tables are followed instead. */
const READS_FOR_A_KEY = 7;
/** A new line can end or begin a table too. */
const READS_FOR_A_LINE = 8;
/** Previews, notices, diagrams, anchors and data blocks: each is taken out and put in again once, because it moved. */
const BLOCKS_FOR_A_KEY = 20;

const NOTHING = { updates: 0, withoutEdit: [], selections: 0, cellCarets: 0, tables: 0, toolbarBoxes: 0 };
const LIMITED = { noteReads: expect.any(Number), blocks: expect.any(Number) };

/** One change to the editor for each key, and no table drawn again. */
const expectKeys = (work: ReturnType<typeof summary>, keys: number, reads = READS_FOR_A_KEY) => {
  expect(work).toEqual({ ...NOTHING, ...LIMITED, updates: keys, selections: keys });
  expect(work.noteReads).toBeLessThanOrEqual(reads * keys);
  expect(work.blocks).toBeLessThanOrEqual(BLOCKS_FOR_A_KEY * keys);
};
/** The previews and the draft read the text after the pause; the previews that arrive are the only change. */
const expectPause = (after: ReturnType<typeof summary>) => {
  expect(after).toEqual({ ...NOTHING, ...LIMITED, updates: 1, withoutEdit: expect.any(Array) });
  expect(after.noteReads).toBeLessThanOrEqual(READS_AFTER_A_PAUSE);
};

/** Tall enough that every kind of block below the paragraph is drawn. */
const open = async () => {
  const page = await openNote(browser, server.url, longNote, writingLine(3), { width: 1280, height: 2600 });
  return { page, errors: pageErrors(page) };
};

test("a key in the text changes the editor once and draws no table again", async () => {
  const { page, errors } = await open();
  try {
    await page.evaluate((line) => window.noteHarness.placeCaret(line, line.length), writingLine(3));
    const { keys, after } = await typed(page);
    expectKeys(keys, KEYS.length);
    expectPause(after);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("a key in a table cell changes the editor once and draws no other table again", async () => {
  const { page, errors } = await open();
  try {
    await page.evaluate((line) => window.noteHarness.placeCaret(line, line.length), writingLine(3));
    await page.locator(".k2b-ste-cell", { hasText: "Part 3.2" }).click({ position: ON_WORDS });
    const { keys, after } = await typed(page);
    expectKeys(keys, KEYS.length);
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
      blocks: 0,
      tables: 0,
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

test("a new line above the blocks changes the editor once and draws no table again", async () => {
  const { page, errors } = await open();
  try {
    await page.evaluate((line) => window.noteHarness.placeCaret(line, line.length), writingLine(3));
    await page.keyboard.type(" ");
    await pause(page);
    expectKeys(summary(await count(page, () => page.keyboard.press("Enter"), { typing: true })), 1, READS_FOR_A_LINE);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("the menu after / on a new line draws no table again", async () => {
  const { page, errors } = await open();
  try {
    await page.evaluate((line) => window.noteHarness.placeCaret(line, line.length), writingLine(3));
    await page.keyboard.press("Enter");
    await pause(page);
    const { noteReads, blocks, tables } = summary(
      await count(
        page,
        async () => {
          await page.keyboard.press("/");
          await page.locator(".cm-tooltip-autocomplete li").first().waitFor();
        },
        { typing: true },
      ),
    );
    expect(tables).toBe(0);
    expect(noteReads).toBeLessThanOrEqual(READS_FOR_A_KEY);
    expect(blocks).toBeLessThanOrEqual(BLOCKS_FOR_A_KEY);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

/** The counts that are held for every key. A table that is drawn again counts apart from the other blocks. */
const summary = ({
  otherBlocks,
  suggestions: _suggestions,
  lateParses: _lateParses,
  partsRead: _partsRead,
  surface: _surface,
  ...counts
}: EditorWork) => {
  const tables = otherBlocks.filter((block) => block.startsWith("k2b-ste-table")).length;
  return { ...counts, tables, blocks: otherBlocks.length - tables };
};
