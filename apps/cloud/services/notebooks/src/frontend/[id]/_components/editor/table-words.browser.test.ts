/**
 * Words that a person types into one cell while the answer to their own table action is on its way: the cell shows the
 * last word at once, the next word starts from it, and it is what the note holds in the end.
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

type Rows = string[][];
const start: Rows = [
  ["Task", "Owner", "Hours"],
  ["Plan", "Ann", "2"],
  ["Build", "Ben", "3"],
  ["Test", "Cleo", "w2x1z"],
];
const lines = (rows: Rows) => {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return ["Before", "", line(rows[0]!), line(rows[0]!.map(() => "---")), ...rows.slice(1).map(line), "", "After"].join("\n");
};
const open = async (rows = start, wait = 0) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  const errors = pageErrors(page);
  const url = new URL(server.url.href);
  url.searchParams.set("doc", lines(rows));
  await page.goto(url.href);
  await page.waitForFunction(() => window.noteHarness?.ready());
  // The part of the editor that changes rows and columns loads after the first one.
  await page.waitForLoadState("networkidle");
  await page.evaluate((ms) => window.noteHarness.delay(ms), wait);
  return {
    page,
    async [Symbol.asyncDispose]() {
      await context.close();
      expect(errors).toEqual([]);
    },
  };
};
const cell = (page: Page, r: number, c: number) => page.locator(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`);
/** What the page shows: every cell, and the field in its place while the person writes. */
const shown = (page: Page) =>
  page.evaluate(() => {
    const field = document.querySelector<HTMLElement>('.k2b-ste-field:is([data-state="over"], [data-state="open"])');
    const { activeR, activeC } = field?.closest<HTMLElement>(".k2b-ste-table")?.dataset ?? {};
    return [...document.querySelectorAll(".k2b-ste-table tr")].map((row) =>
      [...row.querySelectorAll<HTMLElement>(".k2b-ste-cell")].map((cell) =>
        ((field && cell.dataset.r === activeR && cell.dataset.c === activeC ? field : cell).textContent ?? "").trim(),
      ),
    );
  });
const tableOf = (text: string): Rows =>
  text
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .filter((_, index) => index !== 1)
    .map((line) =>
      line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim()),
    );
const notes = (page: Page) =>
  page.evaluate(() => ({
    mine: window.noteHarness.text(),
    theirs: window.noteHarness.peerText(),
    back: [...document.querySelectorAll<HTMLTextAreaElement>("textarea.k2b-ste-recovery")].map(({ value }) => value),
  }));
/** The answer is there, and both people have the same text. Words that waited go into the note right after it. */
const sent = (page: Page) =>
  page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText(), undefined, {
    timeout: 30_000,
  });
/** What `look` sees as soon as it is `wanted`, and what it sees after three seconds otherwise. */
const settled = async <Seen>(look: () => Promise<Seen>, wanted: Seen) => {
  const until = performance.now() + 3_000;
  let now = await look();
  while (!Bun.deepEquals(now, wanted) && performance.now() < until) {
    await Bun.sleep(25);
    now = await look();
  }
  return now;
};

for (const [name, row, key, leaves] of [
  ["a cell of another row, which the person leaves", 1, "Alt+ArrowDown", true],
  ["a cell of another row, which stays open", 1, "Alt+ArrowDown", false],
  ["a cell of the row that moves, which the person leaves", 3, "Alt+ArrowUp", true],
  ["a cell of the row that moves, which stays open", 3, "Alt+ArrowUp", false],
] as const)
  test(`two words typed one after the other into ${name}, while an own move waits for its answer: the cell holds the last one`, async () => {
    await using note = await open(start, 200);
    const { page } = note;
    const choose = async () => {
      const at = (await shown(page)).findIndex((cells) => cells[0] === "Test");
      await cell(page, at, 2).click();
      return (await shown(page))[at]![2];
    };
    await cell(page, row, 1).click();
    // The answer comes after both words, however slow this machine is.
    await page.evaluate(() => window.noteHarness.hold(true));
    await page.keyboard.press(key);
    await choose();
    await page.keyboard.type("w2x7z");
    await cell(page, 0, 0).click();
    const between = await choose();
    await page.keyboard.type("w2x11z");
    if (leaves) await cell(page, 0, 0).click();
    await page.evaluate(() => window.noteHarness.hold(false));
    await sent(page);
    const wanted = { between: "w2x7z", screen: "w2x11z", note: "w2x11z", other: "w2x11z", back: [] as string[] };
    const ends = async () => ({ between, ...(await word(page)), back: await back(page) });
    expect(await settled(ends, wanted)).toEqual(wanted);
  }, 60_000);

const back = (page: Page) => notes(page).then(({ back }) => back);
/** The hours of the row "Test", wherever its columns stand by now. */
const word = async (page: Page) => {
  const hours = (rows: Rows) => rows.find((cells) => cells.includes("Test"))?.[2];
  const { mine, theirs } = await notes(page);
  return { screen: hours(await shown(page)), note: hours(tableOf(mine)), other: hours(tableOf(theirs)) };
};
/** The screen, the note and the second person end with this text, and only `returned` came back to copy. */
const holds = async (page: Page, text: string, returned: string[] = []) => {
  const wanted = { screen: text, note: text, other: text, back: returned };
  expect(await settled(async () => ({ ...(await word(page)), back: await back(page) }), wanted)).toEqual(wanted);
};
const choose = async (page: Page) => {
  const at = (await shown(page)).findIndex((cells) => cells[0] === "Test");
  await cell(page, at, 2).click();
};
const leave = (page: Page) => cell(page, 0, 0).click();
/** Types a word into the cell, goes on to another cell and comes back, all before the answer. */
const firstWord = async (page: Page) => {
  await choose(page);
  await page.keyboard.type("w2x7z");
  await leave(page);
  expect((await word(page)).screen).toBe("w2x7z");
  await choose(page);
};
/** The own action that waits for its answer. The person stands in the owner cell of the first row. */
const ownActions = {
  "a moved row": (page: Page) => page.keyboard.press("Alt+ArrowDown"),
  "a moved column": (page: Page) => page.keyboard.press("Alt+ArrowLeft"),
  "a new column": (page: Page) => page.locator(".k2b-ste-addColumn").click(),
};
const held = async (page: Page, action: keyof typeof ownActions, steps: () => Promise<unknown>) => {
  await cell(page, 1, 1).click();
  await page.evaluate(() => window.noteHarness.hold(true));
  await ownActions[action](page);
  await steps();
  await page.evaluate(() => window.noteHarness.hold(false));
  await sent(page);
};

const secondChanges: [name: string, change: (page: Page) => Promise<unknown>, ends: string][] = [
  ["deleted", (page) => page.keyboard.press("Delete"), ""],
  [
    "erased letter by letter",
    async (page) => {
      await page.keyboard.press("Enter");
      for (let key = 0; key < 3; key++) await page.keyboard.press("Backspace");
    },
    "w2",
  ],
  [
    "added to",
    async (page) => {
      await page.keyboard.press("Enter");
      await page.keyboard.type("+1");
    },
    "w2x7z+1",
  ],
  [
    "pasted over",
    (page) =>
      page.evaluate(() => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "w2x11z");
        document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
      }),
    "w2x11z",
  ],
  [
    "written over with an input method",
    (page) =>
      page.evaluate(() => {
        const field = document.activeElement!;
        field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        for (const text of ["w", "w2x11", "w2x11z"]) {
          field.textContent = text;
          field.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true, inputType: "insertCompositionText" }));
        }
        field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "w2x11z" }));
      }),
    "w2x11z",
  ],
  ["taken back with Undo", (page) => page.keyboard.press("ControlOrMeta+z"), "w2x1z"],
];
for (const [name, change, ends] of secondChanges)
  test(`a word in a cell is ${name} while an own move waits for its answer: the cell holds just that`, async () => {
    await using note = await open();
    const { page } = note;
    await held(page, "a moved row", async () => {
      await firstWord(page);
      await change(page);
      await leave(page);
    });
    await holds(page, ends);
  }, 60_000);

for (const action of ["a moved column", "a new column"] as const)
  test(`two words into one cell while ${action} waits for its answer: the cell holds the last one`, async () => {
    await using note = await open();
    const { page } = note;
    await held(page, action, async () => {
      await cell(page, 3, 2).click();
      await page.keyboard.type("w2x7z");
      await leave(page);
      await cell(page, 3, 2).click();
      await page.keyboard.type("w2x11z");
    });
    await leave(page);
    await holds(page, "w2x11z");
  }, 60_000);

/** A paste that needs one more column writes the whole table anew, so a word that the person leaves waits. */
const pasteWider = (page: Page) =>
  page.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "p\tq");
    document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
for (const [name, second, ends] of [
  ["a second word", (page: Page) => page.keyboard.type("w2x11z"), "w2x11z"],
  [
    "more letters",
    async (page: Page) => {
      await page.keyboard.press("Enter");
      await page.keyboard.type("+1");
    },
    "w2x7z+1",
  ],
  ["nothing", async () => {}, "w2x7z"],
] as const)
  test(`while a paste that adds a column waits, a cell holds a word and the person comes back for ${name}`, async () => {
    await using note = await open();
    const { page } = note;
    await cell(page, 1, 2).click();
    await page.evaluate(() => window.noteHarness.hold(true));
    await pasteWider(page);
    await firstWord(page);
    await second(page);
    await leave(page);
    expect((await word(page)).screen).toBe(ends);
    await page.evaluate(() => window.noteHarness.hold(false));
    await sent(page);
    await holds(page, ends);
  }, 60_000);

test("somebody else moves the row while two words wait: the cell holds the last one in its new place", async () => {
  await using note = await open();
  const { page } = note;
  await held(page, "a moved row", async () => {
    await firstWord(page);
    await page.evaluate(() => void window.noteHarness.peerTable("moveRowUp", 0, 3));
    await page.keyboard.type("w2x11z");
    await leave(page);
  });
  await holds(page, "w2x11z");
}, 60_000);

test("somebody else writes in the cell while the word waits: theirs stays, and the person gets the word back", async () => {
  await using note = await open();
  const { page } = note;
  await held(page, "a moved row", async () => {
    await choose(page);
    await page.keyboard.type("w2x7z");
    await page.evaluate(() => window.noteHarness.peerReplace("w2x1z", "theirs"));
    await leave(page);
  });
  await holds(page, "theirs", ["w2x7z"]);
}, 60_000);

test("somebody else writes in a cell whose word waits for a wider paste: the person gets the word back", async () => {
  await using note = await open();
  const { page } = note;
  await cell(page, 1, 2).click();
  await page.evaluate(() => window.noteHarness.hold(true));
  await pasteWider(page);
  await choose(page);
  await page.keyboard.type("w2x7z");
  await leave(page);
  await page.evaluate(() => window.noteHarness.peerReplace("w2x1z", "theirs"));
  await choose(page);
  await page.keyboard.type("w2x11z");
  await page.evaluate(() => window.noteHarness.hold(false));
  await sent(page);
  await leave(page);
  await page.waitForFunction(() => document.querySelector("textarea.k2b-ste-recovery"));
  expect((await word(page)).note).toBe("theirs");
  expect((await back(page)).join()).toContain("w2x11z");
}, 60_000);

test("somebody else deletes the row while two words wait: the person sees it and gets the last one back", async () => {
  await using note = await open();
  const { page } = note;
  await held(page, "a moved row", async () => {
    await firstWord(page);
    await page.keyboard.type("w2x11z");
    await page.evaluate(() => void window.noteHarness.peerTable("deleteRow", 0, 3));
  });
  await page.waitForFunction(() => document.querySelector("textarea.k2b-ste-recovery"));
  expect((await back(page)).join()).toContain("w2x11z");
}, 60_000);
