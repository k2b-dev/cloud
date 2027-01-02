/**
 * Letters that are on their way to the server while it moves their row or column. The server leads them to the new place
 * of their cell, and the editor shows the move together with them: the text stands there once, whole and in order, and
 * nobody gets anything back to copy.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { MenuAction } from "@k2b/ui/text-editor";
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

type Rows = string[][];
type Move = [action: MenuAction, column: number, row: number];
const start: Rows = [
  ["Task", "Owner", "Hours"],
  ["Plan", "Ann", "2"],
  ["Build", "Ben", "3"],
  ["Test", "Cleo", "4"],
  ["Pack", "Dora", "5"],
];
const other: Rows = [
  ["Color", "Count"],
  ["Red", "12"],
  ["Blue", "14"],
];
const lines = (rows: Rows) => {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(rows[0]!), line(rows[0]!.map(() => "---")), ...rows.slice(1).map(line)].join("\n");
};
const apply = (rows: Rows, [action, column, row]: Move): Rows => {
  const next = structuredClone(rows);
  const by = /Down|Right/.test(action) ? 1 : -1;
  if (action.startsWith("moveRow")) next.splice(row + by, 0, ...next.splice(row, 1));
  else for (const line of next) line.splice(column + by, 0, ...line.splice(column, 1));
  return next;
};
const write = (rows: Rows, r: number, c: number, word: string): Rows => rows.with(r, rows[r]!.with(c, word));

/** How the part of the editor arrives that only a table needs. `before`: an editor that was opened before the update. */
type Way = { wait: number; tables: 1 | 2; later?: "late" | "never"; before?: true };
const open = async ({ wait, tables, later, before }: Way) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  const errors = pageErrors(page);
  let bring = () => {};
  const brought = new Promise<void>((resolve) => {
    bring = resolve;
  });
  if (later)
    await page.route("**/chunk-*.js", async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      if (body.includes("k2b-ste-paste-too-large")) {
        if (later === "never") return route.abort();
        await brought;
      }
      await route.fulfill({ response, body }).catch(() => {});
    });
  const url = new URL(server.url.href);
  url.searchParams.set("doc", ["Before", ...[start, other].slice(0, tables).map(lines), "After"].join("\n\n"));
  if (before) url.searchParams.set("waits", "no");
  await page.goto(url.href);
  await page.waitForFunction(() => window.noteHarness?.ready());
  if (!later) await page.waitForLoadState("networkidle");
  await page.evaluate((ms) => window.noteHarness.delay(ms), wait);
  return {
    page,
    bring,
    async [Symbol.asyncDispose]() {
      await context.close();
      expect(
        errors.filter((error) => !(later === "never" && /chunk-|ERR_FAILED|dynamically imported|Importing a module/.test(error))),
      ).toEqual([]);
    },
  };
};
const cell = (page: Page, r: number, c: number) => page.locator(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`).first();
/** One move right after the other, as soon as the server takes the next one. */
const moving = (page: Page, moves: readonly Move[]) =>
  page.evaluate(async (moves) => {
    for (const [action, column, row] of moves) await window.noteHarness.peerTable(action, column, row);
  }, moves);
/** What the server does meanwhile reaches the person only after these keys, also in a slow browser. */
const answersLater = async (page: Page, keys: () => Promise<unknown>) => {
  await page.evaluate(() => window.noteHarness.hold(true));
  await keys();
  await page.evaluate(() => window.noteHarness.hold(false));
};
/** Once everything is sent, the whole note is this, both people have it, and nothing came back. */
const ends = async (page: Page, rows: Rows, { tables }: Way, about: object) => {
  await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText(), undefined, {
    timeout: 20_000,
  });
  const look = () =>
    page.evaluate(() => ({
      text: window.noteHarness.text(),
      back: [...document.querySelectorAll<HTMLTextAreaElement>("textarea.k2b-ste-recovery")].map(({ value }) => value),
    }));
  const tidy = (text: string) => text.replace(/ +/g, " ").replace(/\| (?=\|)/g, "| ");
  const wanted = { text: ["Before", ...[rows, other].slice(0, tables).map(lines), "After"].join("\n\n"), back: [] };
  const until = performance.now() + 3_000;
  let now = await look();
  while (!Bun.deepEquals({ ...now, text: tidy(now.text) }, { ...wanted, text: tidy(wanted.text) }) && performance.now() < until) {
    await page.waitForTimeout(25);
    now = await look();
  }
  expect({ about, ...now, text: tidy(now.text).split("\n") }).toEqual({ about, ...wanted, text: tidy(wanted.text).split("\n") });
};
/** Several notes at once. Each one has its own delays, so they do not wait for each other. */
const sideBySide = async <T>(items: readonly T[], run: (item: T) => Promise<void>) => {
  const queue = [...items];
  const wrong: unknown[] = [];
  const lane = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item).catch((error) => wrong.push(error));
  };
  await Promise.all(Array.from({ length: 6 }, lane));
  if (wrong.length) throw new Error(`${wrong.length} of ${items.length}:\n${wrong.map(String).join("\n\n")}`);
};

const series: [name: string, moves: Move[], place: [row: number, column: number]][] = [
  ["a row", [["moveRowDown", 0, 1]], [2, 1]],
  ["a column", [["moveColRight", 1, 1]], [1, 2]],
  [
    "a row twice",
    [
      ["moveRowDown", 0, 1],
      ["moveRowDown", 0, 2],
    ],
    [3, 1],
  ],
  [
    "a column, a row and the column back",
    [
      ["moveColLeft", 1, 1],
      ["moveRowDown", 0, 1],
      ["moveColRight", 0, 1],
    ],
    [2, 1],
  ],
  [
    "a column and then the row",
    [
      ["moveColRight", 1, 1],
      ["moveRowDown", 0, 1],
    ],
    [2, 2],
  ],
  [
    "a column and then the next one",
    [
      ["moveColRight", 1, 1],
      ["moveColLeft", 1, 1],
    ],
    [1, 2],
  ],
];
const waits = [120, 500, 2_000];
const ways: Way[] = [
  ...waits.flatMap((wait) => ([1, 2] as const).map((tables) => ({ wait, tables }))),
  { wait: 500, tables: 2, later: "late" },
  { wait: 500, tables: 2, later: "never" },
  { wait: 500, tables: 2, before: true },
];
for (const [name, moves, place] of series) {
  test(`somebody moves ${name} while a word is on its way: it stands in its cell, whole and in order`, async () => {
    await sideBySide(ways, async (way) => {
      await using note = await open(way);
      const { page } = note;
      await cell(page, 1, 1).click();
      await page.keyboard.type("ABC", { delay: 20 });
      await Promise.all([page.keyboard.type("DEFGH", { delay: 20 }), moving(page, moves)]);
      note.bring();
      await ends(page, write(moves.reduce(apply, start), ...place, "ABCDEFGH"), way, way);
    });
  }, 120_000);

  test(`somebody moves ${name} while the person takes their word back: the old word is there once, and no letter stays`, async () => {
    // An editor that was opened before the update takes its letters out of the old place itself, and then they can be gone.
    const now = ways.filter(({ before }) => !before);
    await sideBySide(now, async (way) => {
      await using note = await open(way);
      const { page } = note;
      await cell(page, 1, 1).click();
      await page.keyboard.type("ABCD", { delay: 20 });
      await answersLater(page, () => Promise.all([page.keyboard.press("ControlOrMeta+z"), moving(page, moves)]));
      note.bring();
      await ends(page, moves.reduce(apply, start), way, way);
    });
  }, 120_000);
}

for (const how of ["Tab and a word", "three pasted rows"] as const)
  test(`the person moves a column and at once adds a row with ${how}: all of it stands below the title where they wrote it`, async () => {
    // Without the later part of the editor, nobody can move a column. An editor that was opened before the update takes its
    // text out of the old place itself, and the person can get it back.
    const now = ways.filter(({ before, later }) => !before && !later);
    await sideBySide(now, async (way) => {
      await using note = await open(way);
      const { page } = note;
      if (how === "Tab and a word") {
        await cell(page, 4, 0).click();
        await answersLater(page, async () => {
          await page.keyboard.press("Alt+ArrowRight");
          for (let key = 0; key < 3; key++) await page.keyboard.press("Tab");
          await page.keyboard.type("new", { delay: 20 });
        });
        await ends(page, [...apply(start, ["moveColRight", 0, 0]), ["", "new", ""]], way, way);
        return;
      }
      await cell(page, 4, 1).click();
      // The moved column is the last one at once, so the second pasted column stands in a new one behind it.
      const rows = apply(start, ["moveColRight", 1, 0]).map((row) => [...row, ""]);
      await answersLater(page, async () => {
        await page.keyboard.press("Alt+ArrowRight");
        await page.evaluate(() => {
          const clipboardData = new DataTransfer();
          clipboardData.setData("text/plain", "p1\tq1\np2\tq2\np3\tq3");
          document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
        });
      });
      await ends(page, [...rows.with(4, ["Pack", "5", "p1", "q1"]), ["", "", "p2", "q2"], ["", "", "p3", "q3"]], way, way);
    });
  }, 120_000);

test("the person moves the first row while somebody adds a letter to the same cell: no text goes behind the line below the titles", async () => {
  await sideBySide([0, 60, 120, 180, 240, 300, 360, 420], async (after) => {
    const way: Way = { wait: 120, tables: 1 };
    await using note = await open(way);
    const { page } = note;
    await cell(page, 1, 1).click();
    await page.keyboard.type("A");
    const letter = (async () => {
      await page.waitForTimeout(after);
      await page.evaluate(() => window.noteHarness.peerType(window.noteHarness.peerText().includes("| A") ? "| A" : "Ann", "Z"));
    })();
    await page.keyboard.press("Alt+ArrowDown");
    await page.keyboard.type("BCDEFG", { delay: 20 });
    await page.keyboard.press("Tab");
    await page.keyboard.type("xy", { delay: 20 });
    await letter;
    // What the person types while their own move is on its way stands in the field, and goes into the note after the move.
    await page.waitForFunction(
      () =>
        window.noteHarness.sent() &&
        window.noteHarness.text() === window.noteHarness.peerText() &&
        /\| xy \|$/m.test(window.noteHarness.text()),
    );
    const { text, back } = await page.evaluate(() => ({
      text: window.noteHarness.text().split("\n"),
      back: [...document.querySelectorAll<HTMLTextAreaElement>("textarea.k2b-ste-recovery")].map(({ value }) => value).join(""),
    }));
    expect({ after, line: text[3], rows: text.length }).toEqual({ after, line: "| --- | --- | --- |", rows: 10 });
    const mine = text
      .find((line) => line.startsWith("| Plan"))!
      .split("|")[2]!
      .trim();
    // Nothing replaces what somebody else wrote in the cell meanwhile. Then the person gets the word back.
    expect({ after, mine, back, word: (mine + back).replace(/^AZ|Z/, "") }).toEqual({ after, mine, back, word: "BCDEFG" });
  });
}, 120_000);

test("the first row moves away while the person types in it: the table stays one table", async () => {
  await sideBySide(waits, async (wait) => {
    const way: Way = { wait, tables: 2 };
    await using note = await open(way);
    const { page } = note;
    await cell(page, 1, 0).click();
    await page.keyboard.type("AB", { delay: 20 });
    const moves: Move[] = [
      ["moveRowDown", 0, 1],
      ["moveRowDown", 0, 1],
    ];
    await Promise.all([page.keyboard.type("CDEF", { delay: 20 }), moving(page, moves)]);
    await ends(page, write(moves.reduce(apply, start), 1, 0, "ABCDEF"), way, way);
  });
}, 120_000);

test("the person moves a second row before the answer to their first move: the words that wait for it stand in their cells", async () => {
  const way: Way = { wait: 0, tables: 2 };
  await using note = await open(way);
  const { page } = note;
  await answersLater(page, async () => {
    await cell(page, 1, 0).click();
    await page.keyboard.press("Alt+ArrowDown");
    await cell(page, 3, 1).click();
    await page.keyboard.type("AB");
    await page.keyboard.press("Alt+ArrowDown");
    await page.keyboard.type("CDEF");
    await page.keyboard.press("Tab");
    await page.keyboard.type("xy");
  });
  // Both moves happen, one after the other, and the words go along.
  const moved = apply(apply(start, ["moveRowDown", 0, 1]), ["moveRowDown", 0, 3]);
  await ends(page, write(write(moved, 4, 1, "CDEF"), 4, 2, "xy"), way, way);
}, 60_000);
