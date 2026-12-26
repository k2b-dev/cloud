// Explicit entry point: nightly runs this file; ordinary unit discovery excludes test fixtures.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { openNote } from "./long-note.browser";
import { longNote, shortNote, writingLine } from "./long-note.fixture";
import { startNotebookEditorFixture } from "./shared-text-editor.browser-fixture";

const VIEWPORT = { width: 1440, height: 900 };
const KEYS = 20;
const CLICKS = 5;
const RUNS = 3;

/**
 * Medians in milliseconds that a long note may not exceed: what #6943 reached, measured with four browsers at once on a
 * shared machine. The goals of #6942 are lower: 16 ms and twice bare CodeMirror for a key, 50 ms for everything else.
 * Whoever makes a value smaller lowers it here.
 */
const REACHED = {
  chromium: { textKey: 28, cellKey: 27, cellClick: 132, columnMenu: 157, slashMenu: 183, longestWhileTyping: 50 },
  webkit: { textKey: 28, cellKey: 37, cellClick: 334, columnMenu: 262, slashMenu: 250, longestWhileTyping: 61 },
};

let browser: Browser;
let server: Awaited<ReturnType<typeof startNotebookEditorFixture>>;
beforeAll(async () => {
  server = await startNotebookEditorFixture();
  browser = await launchBrowser();
}, 180_000);
afterAll(async () => {
  await browser?.close();
  server?.stop();
});

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
const pause = (page: Page) => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 400)));

/** Types into the place that has the caret, one key after the other, each once the page is done with the last. */
const typeTimed = async (page: Page) => {
  await page.keyboard.type("warm ");
  await pause(page);
  const keys = await page.evaluateHandle(() => window.editorTimes.keys());
  const task = await page.evaluateHandle(() => window.editorTimes.longestTask());
  // First with a listener for the longest stretch without an answer, then alone for the time of a key.
  await page.keyboard.type("a".repeat(KEYS), { delay: 40 });
  await pause(page);
  const longest = await task.evaluate((stop) => stop());
  const skipped = await keys.evaluate(({ times }) => times().length);
  for (let key = 0; key < KEYS; key++) {
    await page.keyboard.press("b");
    await page.waitForFunction((timer) => timer.idle(), keys);
  }
  const times = (await keys.evaluate(({ times, stop }) => (stop(), times()))).slice(skipped);
  return { keys: times, longest };
};

const timed = async (page: Page, kind: "click" | "key", shown: string, act: () => Promise<void>) => {
  const time = await page.evaluateHandle(
    ({ kind, shown }) => ({
      done: window.editorTimes.until(kind === "click" ? "pointerdown" : "keydown", kind === "click" ? "pointerup" : "input", () =>
        [...document.querySelectorAll(shown)].some((element) => element.getClientRects().length > 0),
      ),
    }),
    { kind, shown },
  );
  await act();
  return time.evaluate(({ done }) => done);
};

const measureNote = async (note: string, part: number) => {
  const page = await openNote(browser, server.url, note, writingLine(part), VIEWPORT);
  try {
    const line = writingLine(part);
    const caret = () => page.evaluate((text) => window.noteHarness.placeCaret(text, text.length), line);
    await caret();
    const text = await typeTimed(page);
    const clicks: number[] = [];
    const menus: number[] = [];
    const slashes: number[] = [];
    const cell = (column: number) => page.locator(`.k2b-ste-cell[data-r="${(column % 5) + 1}"][data-c="${column % 3}"]`).first();
    // The start of a cell: its middle can hold a tag, which opens on a click.
    const words = { position: { x: 14, y: 12 } };
    for (let click = 0; click < CLICKS; click++) {
      await caret();
      await pause(page);
      const target = cell(click);
      await target.hover(words);
      clicks.push(await timed(page, "click", '.k2b-ste-cell[data-editing="1"]:focus', () => page.mouse.down().then(() => page.mouse.up())));
      await pause(page);
      const table = page.locator(".k2b-ste-table").first();
      const grip = table.locator('.k2b-ste-columnMenu[data-c="1"]');
      // The grip shows once the pointer is over its column.
      await table.locator('.k2b-ste-cell[data-r="1"][data-c="1"]').hover();
      await grip.hover();
      menus.push(await timed(page, "click", '[role="menu"]', () => page.mouse.down().then(() => page.mouse.up())));
      await page.keyboard.press("Escape");
      await pause(page);
      await caret();
      await page.keyboard.press("Enter");
      await pause(page);
      slashes.push(await timed(page, "key", ".cm-tooltip-autocomplete li", () => page.keyboard.press("/")));
      await page.keyboard.press("Escape");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
    }
    await cell(3).click(words);
    await page.keyboard.press("End");
    const inCell = await typeTimed(page);
    return {
      textKey: text.keys,
      cellKey: inCell.keys,
      cellClick: clicks,
      columnMenu: menus,
      slashMenu: slashes,
      longestWhileTyping: [text.longest, inCell.longest],
    };
  } finally {
    await page.close();
  }
};

const measureBare = async (note: string, part: number) => {
  const page = await openNote(browser, server.url, note, writingLine(part), VIEWPORT, { bare: true });
  try {
    await page.evaluate((text) => window.bareEditor!.placeCaret(text), writingLine(part));
    return (await typeTimed(page)).keys;
  } finally {
    await page.close();
  }
};

test("a key, a click and a menu in a long note stay within the times they reached", async () => {
  const results: Record<string, Record<string, number>> = {};
  for (const [name, note, part] of [
    ["short", shortNote, 1],
    ["long", longNote, 3],
  ] as const) {
    const runs: Record<string, number[]> = {};
    for (let run = 0; run < RUNS; run++) {
      // Bare and full take turns, so a busy moment of the machine meets both.
      const samples = { bareKey: await measureBare(note, part), ...(await measureNote(note, part)) };
      for (const [key, values] of Object.entries(samples)) runs[key] = [...(runs[key] ?? []), ...values];
    }
    results[name] = Object.fromEntries(Object.entries(runs).map(([key, values]) => [key, Math.round(median(values) * 10) / 10]));
    console.info(`[${browserName}] ${name}: ${JSON.stringify(results[name])}`);
  }
  console.info(
    `notebook-typing ${JSON.stringify({
      commit: process.env.GITHUB_SHA ?? "local",
      runner: process.env.RUNNER_NAME ?? "local",
      browser: `${browserName} ${browser.version()}`,
      medians: results,
    })}`,
  );
  const long = results.long!;
  const limits = REACHED[browserName === "webkit" ? "webkit" : "chromium"];
  const exceeded = Object.entries(limits).flatMap(([key, limit]) =>
    long[key]! > limit ? [`${key}: ${long[key]} ms, limit ${limit} ms`] : [],
  );
  expect(exceeded).toEqual([]);
}, 900_000);
