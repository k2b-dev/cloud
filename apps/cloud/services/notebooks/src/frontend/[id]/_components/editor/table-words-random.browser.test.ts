/**
 * Two people in one table: one moves rows and columns and writes into the same cells again and again, while the other
 * one writes in a column of their own and moves rows. Every cell ends with what was typed last into it. Each run has a
 * fixed seed, and a failure prints its steps.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../../../../packages/ui/test/browser";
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

const start = [
  ["Task", "Owner", "Hours", "Note"],
  ["Plan", "Ann", "2", "a"],
  ["Build", "Ben", "3", "b"],
  ["Test", "Cleo", "4", "c"],
];
const lines = (rows: string[][]) => {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return ["Before", "", line(rows[0]!), line(rows[0]!.map(() => "---")), ...rows.slice(1).map(line), "", "After"].join("\n");
};
/** What each cell holds, found by the title of its row and of its column, which nobody writes in. */
const cellsOf = (rows: string[][]) =>
  Object.fromEntries(rows.slice(1).flatMap((row) => row.slice(1).map((text, c) => [`${row[0]} / ${rows[0]![c + 1]}`, text])));
const noteCells = (text: string) =>
  cellsOf(
    text
      .split("\n")
      .filter((line) => line.startsWith("|"))
      .filter((_, index) => index !== 1)
      .map((line) =>
        line
          .slice(1, -1)
          .split("|")
          .map((cell) => cell.trim()),
      ),
  );
/** The cells as the page shows them, with the field in its place while the person writes. */
const grid = (page: Page) =>
  page.evaluate(() => {
    const field = document.querySelector<HTMLElement>('.k2b-ste-field:is([data-state="over"], [data-state="open"])');
    const { activeR, activeC } = field?.closest<HTMLElement>(".k2b-ste-table")?.dataset ?? {};
    return [...document.querySelectorAll(".k2b-ste-table tr")].map((row) =>
      [...row.querySelectorAll<HTMLElement>(".k2b-ste-cell")].map((cell) =>
        ((field && cell.dataset.r === activeR && cell.dataset.c === activeC ? field : cell).textContent ?? "").trim(),
      ),
    );
  });
/** Chooses the cell of this row and column, wherever both stand by now. */
const choose = async (page: Page, row: string, column: string) => {
  for (let tries = 0; tries < 20; tries++) {
    const rows = await grid(page);
    const [r, c] = [rows.findIndex((cells) => cells[0] === row), rows[0]!.indexOf(column)];
    await page.locator(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`).click();
    const at = await page.evaluate(() => ({ ...document.querySelector<HTMLElement>(".k2b-ste-table")!.dataset }));
    const now = await grid(page);
    if (now[Number(at.activeR)]?.[0] === row && now[0]![Number(at.activeC)] === column) return;
  }
  throw new Error(`${row} / ${column} was not chosen`);
};
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const walk = async (seed: number, wait: number) => {
  const next = random(seed);
  const one = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  const errors = pageErrors(page);
  const log: string[] = [];
  try {
    const url = new URL(server.url.href);
    url.searchParams.set("doc", lines(start));
    await page.goto(url.href);
    await page.waitForFunction(() => window.noteHarness?.ready());
    await page.waitForLoadState("networkidle");
    await page.evaluate((ms) => window.noteHarness.delay(ms), wait);
    const typed = cellsOf(start);
    let words = 0;
    for (let round = 0; round < 6; round++) {
      // An own move: a row below the titles, or one of the two columns that the person writes in.
      const rows = await grid(page);
      const row = 1 + Math.floor(next() * 3);
      const column = one(["Owner", "Hours"]);
      const title = rows[row]![0]!;
      await choose(page, title, column);
      const by = next() < 0.6 ? (row === 1 ? "Down" : "Up") : column === "Owner" ? "Right" : "Left";
      const at = rows[0]!.indexOf(column) + (by === "Right" ? 1 : by === "Left" ? -1 : 0);
      if (at >= 1) {
        log.push(`move ${title} / ${column} ${by}`);
        await page.keyboard.press(`Alt+Arrow${by}`);
      }
      // A few changes at once, most of them to one cell, so that they come before the answer.
      const cell = { row: one(["Plan", "Build", "Test"]), column: one(["Owner", "Hours"]) };
      for (let change = 0; change < 4; change++) {
        if (next() < 0.25) Object.assign(cell, { row: one(["Plan", "Build", "Test"]), column: one(["Owner", "Hours"]) });
        const name = `${cell.row} / ${cell.column}`;
        await choose(page, cell.row, cell.column);
        const how = next();
        if (how < 0.6) {
          typed[name] = `w${++words}z`;
          await page.keyboard.type(typed[name]);
        } else if (how < 0.8) {
          typed[name] += `+${++words}`;
          await page.keyboard.press("Enter");
          await page.keyboard.type(`+${words}`);
        } else {
          typed[name] = "";
          await page.keyboard.press("Delete");
        }
        log.push(`${name} = "${typed[name]}"`);
        await choose(page, cell.row, "Task");
        if (next() < 0.2) {
          const name = `${one(["Plan", "Build", "Test"])} / Note`;
          const old = typed[name]!;
          typed[name] = `p${++words}z`;
          log.push(`other person: ${name} = "${typed[name]}"`);
          await page.evaluate(([old, now]) => window.noteHarness.peerReplace(`| ${old} |`, `| ${now} |`), [old, typed[name]!] as const);
        }
      }
    }
    await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText(), undefined, {
      timeout: 30_000,
    });
    const look = async () => {
      const end = await page.evaluate(() => ({
        note: window.noteHarness.text(),
        theirs: window.noteHarness.peerText(),
        back: [...document.querySelectorAll<HTMLTextAreaElement>("textarea.k2b-ste-recovery")].map(({ value }) => value),
      }));
      const screen = cellsOf(await grid(page));
      return { seed, wait, log, screen, note: noteCells(end.note), other: noteCells(end.theirs), back: end.back };
    };
    // Words that waited go into the note right after the answer.
    const wanted = { seed, wait, log, screen: typed, note: typed, other: typed, back: [] as string[] };
    const until = performance.now() + 5_000;
    let now = await look();
    while (!Bun.deepEquals(now, wanted) && performance.now() < until) {
      await Bun.sleep(25);
      now = await look();
    }
    expect(now).toEqual(wanted);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

for (const wait of [50, 200, 1_000])
  test(`after changes during own moves, every cell holds what was typed last into it, with answers after ${wait} ms`, async () => {
    const wrong: string[] = [];
    await Promise.all([1, 2, 3].map((seed) => walk(seed, wait).catch((error) => wrong.push(String(error)))));
    if (wrong.length) throw new Error(wrong.join("\n\n"));
  }, 240_000);
