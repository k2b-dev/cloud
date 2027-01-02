// Explicit entry point: nightly runs this file; ordinary unit discovery excludes test fixtures.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import type { EditorWork } from "./editor-work.browser-harness";
import { openNote } from "./long-note.browser";
import { longNote, shortNote, writingLine } from "./long-note.fixture";
import { startNotebookEditorFixture } from "./shared-text-editor.browser-fixture";

const VIEWPORT = { width: 1440, height: 900 };
const KEYS = 20;
const CLICKS = 5;
const RUNS = 3;

/** A stretch in which the page cannot answer for longer than this is one that a person notices. */
const LONG_TASK = 50;

/**
 * What #6943 has reached so far in a long note, with a margin. A key still draws every block below it again, except the
 * tables, and reads the note for each kind of block; until that ends, these limits only notice when a key gets slower.
 * The steps also notice the editor from before #6943. The goals of #6942 are lower: 16 ms and twice bare CodeMirror for
 * a key, 50 ms for everything else, and no task over 50 ms. Whoever makes a value smaller lowers it here.
 */
const REACHED = {
  /**
   * Multiples of the work of a key in bare CodeMirror in the same run: a busy machine slows both down, so only a slower
   * editor exceeds them. `slowTask` is the stretch without an answer that every tenth key exceeds. It is compared with
   * the work too: the same stretch in bare CodeMirror lasts about one frame in Chromium, also on a fast machine.
   */
  times: {
    chromium: { textWork: 19, cellWork: 19, slowTask: 21 },
    webkit: { textWork: 60, cellWork: 60, slowTask: 62 },
  },
  /**
   * What the editor does for one click or menu. The styles and the script of the browser take most of its time, so the
   * time of the old editor and of this one overlap between two machines. The steps are nearly the same on each machine:
   * the old editor needs at least 47, 47 and 209.
   */
  steps: { cellClick: 30, columnMenu: 36, slashMenu: 80 },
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
/**
 * Starts to add up how long the page is busy, without any wait. Only Chromium tells it; in WebKit the times of the keys
 * hold no wait.
 */
const busyTime = async (page: Page) => {
  if (browserName !== "chromium") return undefined;
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable");
  const read = async () => {
    const { metrics } = await session.send("Performance.getMetrics");
    return metrics.find(({ name }) => name === "TaskDuration")!.value * 1000;
  };
  const start = await read();
  return async () => (await read()) - start;
};
/** The mean of the middle half: as steady as a median, and finer than the clock of WebKit, which counts whole milliseconds. */
const middle = (values: number[]) => {
  const half = [...values].sort((a, b) => a - b).slice(Math.floor(values.length / 4), Math.ceil((values.length * 3) / 4));
  return half.reduce((sum, value) => sum + value, 0) / half.length;
};
/** Longer than the pause after which the previews read the note once more. */
const PREVIEWS = 700;
const pause = (page: Page, time = 400) => page.evaluate((time) => new Promise<void>((resolve) => setTimeout(resolve, time)), time);

/** Types into the place that has the caret, one key after the other, each once the page is done with the last. */
const typeTimed = async (page: Page) => {
  await page.keyboard.type("warm ");
  await pause(page);
  const keys = await page.evaluateHandle(() => window.editorTimes.keys());
  const task = await page.evaluateHandle(() => window.editorTimes.watchTasks());
  // First with a listener for the stretches without an answer, then alone for the time of a key.
  await page.keyboard.type("a".repeat(KEYS), { delay: 40 });
  await pause(page);
  const tasks = await task.evaluate((stop) => stop());
  const skipped = await keys.evaluate(({ times }) => times().length);
  const busy = await busyTime(page);
  for (let key = 0; key < KEYS; key++) {
    await page.keyboard.press("b");
    await page.waitForFunction((timer) => timer.idle(), keys);
  }
  const work = busy && (await busy()) / KEYS;
  const times = (await keys.evaluate(({ times, stop }) => (stop(), times()))).slice(skipped);
  return { keys: times, work: [work ?? middle(times)], tasks };
};

const timed = async (page: Page, kind: "click" | "key", shown: string, act: () => Promise<void>) => {
  const time = await page.evaluateHandle(
    ({ kind, shown }) => ({
      done: window.editorTimes.until(kind === "click" ? "pointerdown" : "keydown", () =>
        [...document.querySelectorAll(shown)].some((element) => element.getClientRects().length > 0),
      ),
    }),
    { kind, shown },
  );
  await act();
  return time.evaluate(({ done }) => done);
};

type Use = "cellClick" | "columnMenu" | "slashMenu";

/** Changes to the editor, carets set, whole notes read, blocks drawn and controls measured. */
const steps = ({ updates, selections, cellCarets, noteReads, surface, toolbarBoxes, otherBlocks }: EditorWork) =>
  updates + selections + cellCarets + noteReads + surface + toolbarBoxes + otherBlocks.length;

const measureNote = async (note: string, part: number) => {
  const page = await openNote(browser, server.url, note, writingLine(part), VIEWPORT);
  try {
    const line = writingLine(part);
    const caret = () => page.evaluate((text) => window.noteHarness.placeCaret(text, text.length), line);
    await caret();
    const text = await typeTimed(page);
    const cell = (column: number) => page.locator(`.k2b-ste-cell[data-r="${(column % 5) + 1}"][data-c="${column % 3}"]`).first();
    // The start of a cell: its middle can hold a tag, which opens on a click.
    const words = { position: { x: 14, y: 12 } };
    const press = () => page.mouse.down().then(() => page.mouse.up());
    const uses = async (column: number, measure: (use: Use, shown: string, act: () => Promise<void>) => Promise<void>) => {
      await caret();
      await pause(page);
      await cell(column).hover(words);
      await measure("cellClick", ".k2b-ste-table[data-active-r] > .k2b-ste-field:focus", press);
      await pause(page);
      const table = page.locator(".k2b-ste-table").first();
      const grip = table.locator('.k2b-ste-columnMenu[data-c="1"]');
      // The grip shows once the pointer is over its column.
      await table.locator('.k2b-ste-cell[data-r="1"][data-c="1"]').hover();
      await grip.hover();
      await measure("columnMenu", '[role="menu"]', press);
      await page.keyboard.press("Escape");
      await pause(page);
      await caret();
      await page.keyboard.press("Enter");
      await pause(page);
      await measure("slashMenu", ".cm-tooltip-autocomplete li", () => page.keyboard.press("/"));
      await page.keyboard.press("Escape");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
    };
    const times: Record<Use, number[]> = { cellClick: [], columnMenu: [], slashMenu: [] };
    for (let click = 0; click < CLICKS; click++)
      await uses(click, async (use, shown, act) => {
        times[use].push(await timed(page, use === "slashMenu" ? "key" : "click", shown, act));
      });
    const counted: Record<Use, number> = { cellClick: 0, columnMenu: 0, slashMenu: 0 };
    // Counting takes time of its own, so it has a round for itself. What follows a pause belongs to the action.
    await uses(0, async (use, shown, act) => {
      await pause(page, PREVIEWS);
      const running = await page.evaluateHandle(() => window.noteHarness.countWork(false));
      await act();
      await page.locator(shown).first().waitFor();
      await pause(page, PREVIEWS);
      counted[use] = steps(await running.evaluate((stop) => stop()));
    });
    await caret();
    await pause(page);
    await cell(3).click(words);
    await page.keyboard.press("End");
    const inCell = await typeTimed(page);
    return {
      times: { ...times, textKey: text.keys, textWork: text.work, cellKey: inCell.keys, cellWork: inCell.work },
      tasks: [...text.tasks, ...inCell.tasks],
      steps: counted,
    };
  } finally {
    await page.close();
  }
};

const measureBare = async (note: string, part: number) => {
  const page = await openNote(browser, server.url, note, writingLine(part), VIEWPORT, { bare: true });
  try {
    await page.evaluate((text) => window.bareEditor!.placeCaret(text), writingLine(part));
    return await typeTimed(page);
  } finally {
    await page.close();
  }
};

const rounded = (value: number) => Math.round(value * 10) / 10;
/**
 * What every tenth of the timed keys exceeds, in the calmest run: other programs disturb some of the runs, a slow editor
 * is slow in all of them. Each key is one stretch.
 */
const everyTenth = (runs: number[][]) => Math.min(...runs.map((tasks) => [...tasks].sort((a, b) => b - a)[(2 * KEYS) / 10]!));
const overLimit = (runs: number[][]) => runs.flat().filter((task) => task > LONG_TASK).length;

test("a key, a click and a menu in a long note stay within what they reached", async () => {
  const results: Record<string, Record<string, number>> = {};
  for (const [name, note, part] of [
    ["short", shortNote, 1],
    ["long", longNote, 3],
  ] as const) {
    const runs: Record<string, number[]> = {};
    const tasks: number[][] = [];
    const bareTasks: number[][] = [];
    const counted: Record<string, number> = {};
    const add = (samples: Record<string, number[]>) => {
      for (const [key, values] of Object.entries(samples)) runs[key] = [...(runs[key] ?? []), ...values];
    };
    for (let run = 0; run < RUNS; run++) {
      // Bare CodeMirror types before and after, so a busy moment of the machine meets both.
      const before = await measureBare(note, part);
      const found = await measureNote(note, part);
      const after = await measureBare(note, part);
      add({ ...found.times, bareKey: [...before.keys, ...after.keys], bareWork: [...before.work, ...after.work] });
      tasks.push(found.tasks);
      bareTasks.push([...before.tasks, ...after.tasks]);
      for (const [use, count] of Object.entries(found.steps)) counted[`${use}Steps`] = Math.max(counted[`${use}Steps`] ?? 0, count);
    }
    results[name] = {
      ...Object.fromEntries(Object.entries(runs).map(([key, values]) => [key, rounded(median(values))])),
      ...counted,
      slowTask: rounded(everyTenth(tasks)),
      bareSlowTask: rounded(everyTenth(bareTasks)),
      longTasks: overLimit(tasks),
      bareLongTasks: overLimit(bareTasks),
      longestTask: rounded(Math.max(...tasks.flat())),
    };
  }
  const long = results.long!;
  const times = REACHED.times[browserName === "webkit" ? "webkit" : "chromium"];
  const bare = long.bareWork!;
  const multiples = Object.fromEntries(Object.keys(times).map((key) => [key, rounded(long[key]! / bare)]));
  console.info(
    `notebook-typing ${JSON.stringify({
      commit: process.env.GITHUB_SHA ?? "local",
      runner: process.env.RUNNER_NAME ?? "local",
      browser: `${browserName} ${browser.version()}`,
      results,
      multiples,
    })}`,
  );
  const exceeded = [
    ...Object.entries(times).flatMap(([key, limit]) =>
      multiples[key]! > limit
        ? [`${key}: ${long[key]} ms is ${multiples[key]} times bare CodeMirror (${bare} ms), limit ${limit} times`]
        : [],
    ),
    ...Object.entries(REACHED.steps).flatMap(([use, limit]) =>
      long[`${use}Steps`]! > limit ? [`${use}: ${long[`${use}Steps`]} steps, limit ${limit}`] : [],
    ),
  ];
  expect(exceeded).toEqual([]);
}, 900_000);
