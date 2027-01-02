/**
 * What a person writes in a table while rows, columns and the table itself move or go, with the table actions of the
 * server as they arrive in a note: planned by `table-actions.ts` in another copy of the text and sent as a Yjs update.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { MenuAction } from "@k2b/ui/text-editor";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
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
  ["Test", "Cleo", "4"],
];
const note = (rows: Rows) => {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return ["Before", "", line(rows[0]!), line(rows[0]!.map(() => "---")), ...rows.slice(1).map(line), "", "After"].join("\n");
};
/** The table of the note as a person reads it; the text around it has to stay. */
const read = (text: string): Rows | string => {
  const match = /^Before\n\n((?:\|.*\|\n)+)\nAfter$/.exec(text);
  const lines = match?.[1]!.trim().split("\n");
  if (!lines || !/^[|\s-]+$/.test(lines[1]!)) return text;
  return lines
    .filter((_, index) => index !== 1)
    .map((line) =>
      line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim()),
    );
};

/** A step that is mixed with what others changed since cannot be taken back. The editor says so and the text stays. */
const REFUSED = "The input history target is unavailable";
const open = async (rows = start, refuses = false) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  const errors = pageErrors(page);
  const url = new URL(server.url.href);
  url.searchParams.set("doc", note(rows));
  await page.goto(url.href);
  await page.waitForFunction(() => window.noteHarness?.ready());
  return {
    page,
    async [Symbol.asyncDispose]() {
      await context.close();
      expect(errors.filter((error) => !(refuses && error.includes(REFUSED)))).toEqual([]);
    },
  };
};
const text = (page: Page) => page.evaluate(() => window.noteHarness.text());
const cell = (page: Page, r: number, c: number) => page.locator(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`);
/** The chosen cell and what the field is there for, as `1,0 over Plan`. */
const field = (page: Page) =>
  page.evaluate(() => {
    const field = document.activeElement as HTMLElement;
    const { activeR, activeC } = field.closest<HTMLElement>(".k2b-ste-table")?.dataset ?? {};
    return field.matches(".k2b-ste-field") ? `${activeR},${activeC} ${field.dataset.state} ${field.textContent}`.trim() : field.className;
  });
/** Waits until the note holds these rows, and says what it holds instead when it never does. */
const holds = async (page: Page, rows: Rows, name = "") => {
  const until = performance.now() + 4_000;
  let now = read(await text(page));
  while (!Bun.deepEquals(now, rows) && performance.now() < until) {
    await page.waitForTimeout(25);
    now = read(await text(page));
  }
  // Letters in the wrong cell are one thing with a notice that gives them back, and another one without it.
  const back = await page
    .locator("textarea.k2b-ste-recovery")
    .evaluateAll((areas) => areas.map((area) => (area as HTMLTextAreaElement).value));
  const told = Bun.deepEquals(now, rows) ? name : `${name}, came back: ${JSON.stringify(back)}`;
  expect({ name: told, rows: now }).toEqual({ name, rows });
};
const peer = (page: Page, action: MenuAction, column: number, row = 0) =>
  page.evaluate(([action, column, row]) => window.noteHarness.peerTable(action, column, row), [action, column, row] as const);
const recovered = (page: Page) => page.locator("textarea.k2b-ste-recovery");

type Move = [action: MenuAction, column: number, row: number];
/** Every way in which the row or the column of the cell 1,1 changes its place, also because its neighbor moves. */
const moves: [move: Move, place: [number, number]][] = [
  [
    ["moveRowDown", 0, 1],
    [2, 1],
  ],
  [
    ["moveRowUp", 0, 2],
    [2, 1],
  ],
  [
    ["moveColLeft", 1, 0],
    [1, 0],
  ],
  [
    ["moveColRight", 0, 0],
    [1, 0],
  ],
  [
    ["moveColRight", 1, 0],
    [1, 2],
  ],
  [
    ["moveColLeft", 2, 0],
    [1, 2],
  ],
];
const apply = (rows: Rows, [action, column, row]: Move): Rows => {
  const next = structuredClone(rows);
  const by = /Down|Right/.test(action) ? 1 : -1;
  if (action === "deleteRow") next.splice(row, 1);
  else if (action === "deleteCol") for (const line of next) line.splice(column, 1);
  else if (action.startsWith("moveRow")) next.splice(row + by, 0, ...next.splice(row, 1));
  else for (const line of next) line.splice(column + by, 0, ...line.splice(column, 1));
  return next;
};

for (const opened of [false, true])
  test(`another person moves the row or the column: the cell keeps the letters, and Escape brings its content back, ${opened ? "opened" : "typed over"}`, async () => {
    for (const [move, [r, c]] of moves) {
      await using note = await open();
      const { page } = note;
      const name = move.join(" ");
      await cell(page, 1, 1).click();
      if (opened) await page.keyboard.press("F2");
      await page.keyboard.type("abc");
      await peer(page, ...move);
      const before = opened ? "Ann" : "";
      await page.keyboard.type("def");
      const moved = apply(start, move);
      const typed = structuredClone(moved);
      typed[r]![c] = `${before}abcdef`;
      await holds(page, typed, name);
      expect(`${name}: ${await field(page)}`).toBe(`${name}: ${r},${c} ${opened ? "open" : "over"} ${before}abcdef`);
      await page.keyboard.press("Escape");
      await holds(page, moved, name);
      expect(`${name}: ${await field(page)}`).toBe(`${name}: ${r},${c} chosen`);
      expect(await page.locator(".k2b-ste-notice").count()).toBe(0);
    }
  }, 60_000);

/** One way and back again, the second time because the neighbor moves, and then once more. */
const ways: Record<string, Move[]> = {
  "a column": [
    ["moveColRight", 1, 0],
    ["moveColRight", 1, 0],
    ["moveColLeft", 1, 0],
  ],
  "a row": [
    ["moveRowDown", 0, 1],
    ["moveRowDown", 0, 1],
    ["moveRowDown", 0, 1],
  ],
};
const letters = (text: string) => [...text.replace(/\s/g, "")].toSorted().join("");
/**
 * Several moves that meet letters on their way: either all of the text is in its cell and nothing came back, or all of it
 * came back. Then each other cell still holds its word, and no letter is in the note twice.
 */
const endsWell = async (page: Page, name: string, wanted: Rows, typed: string) => {
  await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText());
  const until = performance.now() + 4_000;
  for (;;) {
    const rows = read(await text(page));
    const back = await recovered(page).evaluateAll((areas) => areas.map((area) => (area as HTMLTextAreaElement).value).join("\n"));
    if (!back && Bun.deepEquals(rows, wanted)) return "there" as const;
    if (back === typed && typeof rows !== "string") {
      let more = letters(rows.flat().join(""));
      for (const letter of wanted
        .flat()
        .filter((word) => word !== typed)
        .join(""))
        more = more.replace(letter, "");
      const twice = [...more].filter((letter, at) => more.indexOf(letter) === at && more.split(letter).length > typed.split(letter).length);
      if (!twice.length && wanted.every((row, r) => row.every((word, c) => word === typed || rows[r]?.[c]?.includes(word))))
        return "back" as const;
    }
    if (performance.now() > until) expect({ name, rows, back }).toEqual({ name, rows: wanted, back: "" });
    await page.waitForTimeout(25);
  }
};
for (const [what, steps] of Object.entries(ways))
  for (const together of [false, true]) {
    // Several copies of a column cross the letters then, and the editor cannot always tell where they belong.
    const mayComeBack = together && what === "a column";
    test(`another person moves ${what} two and three times ${together ? "and all of it arrives at once" : "in a row"}: every letter stays, in the right order${mayComeBack ? ", or all of the text comes back" : ""}`, async () => {
      const ended = { there: 0, back: 0 };
      const lanes = [0, 1, 2, 3].map(async (first) => {
        for (let round = first; round < 24; round += 4) {
          await using note = await open();
          const { page } = note;
          const count = 2 + (round % 2);
          const pause = (round * 7) % 40;
          await cell(page, 1, 1).click();
          // Sometimes everything is on its way, sometimes only the end.
          const before = "ab".repeat(round % 3);
          await page.keyboard.type(before);
          if (together) await page.evaluate(() => window.noteHarness.hold(true));
          const moving = page.evaluate(
            async (steps) => {
              for (const [action, column, row] of steps) await window.noteHarness.peerTable(action, column, row);
            },
            steps.slice(0, count),
          );
          // Letters between the lines would keep the server from the second move of a row.
          if (together && what === "a row") await moving;
          const words = ["w30x", "w31x", "w 3x"];
          for (const word of words) {
            await page.keyboard.type(word);
            await page.waitForTimeout(pause);
          }
          await moving;
          if (together) await page.evaluate(() => window.noteHarness.hold(false));
          await page.keyboard.type("w34x");
          await page.keyboard.press("Tab");
          const typed = `${before}${words.join("")}w34x`;
          const rows = structuredClone(start);
          rows[1]![1] = typed;
          const wanted = steps.slice(0, count).reduce(apply, rows);
          if (mayComeBack) {
            ended[await endsWell(page, `round ${round}`, wanted, typed)]++;
            continue;
          }
          await holds(page, wanted, `round ${round}`);
          expect(await page.locator(".k2b-ste-notice").count()).toBe(0);
        }
      });
      // One that fails leaves no page behind that still works beside the next test.
      for (const lane of await Promise.allSettled(lanes)) if (lane.status === "rejected") throw lane.reason;
      if (mayComeBack) console.log(`${what}, at once: the text came back in ${ended.back} of 24 rounds`);
    }, 60_000);
  }

test("the last letters before Tab come along when another person moves the column or the row at that moment", async () => {
  for (const [move] of moves) {
    await using note = await open();
    const { page } = note;
    await cell(page, 1, 1).click();
    await page.keyboard.type("abc");
    await page.evaluate(() => window.noteHarness.hold(true));
    await peer(page, ...move);
    await page.keyboard.type("def");
    await page.keyboard.press("Tab");
    await page.keyboard.type("next");
    await page.evaluate(() => window.noteHarness.hold(false));
    await page.keyboard.type("ing");
    const rows = structuredClone(start);
    rows[1]![1] = "abcdef";
    rows[1]![2] = "nexting";
    await holds(page, apply(rows, move), move.join(" "));
    expect(await page.locator(".k2b-ste-notice").count()).toBe(0);
  }
}, 60_000);

for (const [key, move, [r, c]] of [
  ["Alt+ArrowRight", ["moveColRight", 1, 0], [1, 2]],
  ["Alt+ArrowLeft", ["moveColLeft", 1, 0], [1, 0]],
  ["Alt+ArrowDown", ["moveRowDown", 0, 1], [2, 1]],
  ["Alt+ArrowUp", ["moveRowUp", 0, 2], [1, 1]],
] as const)
  test(`${key} and typing at once: every letter is in the cell that moved, and undo goes step by step`, async () => {
    for (const pause of [0, 20, 60]) {
      await using note = await open();
      const { page } = note;
      const name = `${key} ${pause}`;
      await cell(page, key === "Alt+ArrowUp" ? 2 : 1, 1).click();
      await page.keyboard.press(key);
      for (const letter of "new") {
        await page.keyboard.type(letter);
        await page.waitForTimeout(pause);
      }
      const moved = apply(start, [...move]);
      const typed = structuredClone(moved);
      typed[r]![c] = "new";
      await holds(page, typed, name);
      expect(`${name}: ${await field(page)}`).toBe(`${name}: ${r},${c} over new`);
      await page.keyboard.press("ControlOrMeta+z");
      await holds(page, moved, name);
      await page.keyboard.press("ControlOrMeta+z");
      await holds(page, start, name);
      await page.waitForFunction(() => window.noteHarness.text() !== "" && document.activeElement?.matches(".k2b-ste-field"));
    }
  }, 60_000);

test("Alt+Arrow, typing and Tab at once: the text of the cell that the person leaves waits for the server as well", async () => {
  await using note = await open();
  const { page } = note;
  await cell(page, 1, 0).click();
  await page.keyboard.press("Alt+ArrowDown");
  for (const key of ["x", "y", "Tab", "z"]) await page.keyboard.press(key);
  const rows = apply(start, ["moveRowDown", 0, 1]);
  rows[2] = ["xy", "z", "2"];
  await holds(page, rows);
  expect(await field(page)).toBe("2,1 over z");
  expect(await page.locator(".k2b-ste-notice").count()).toBe(0);
}, 60_000);

test("Alt+Arrow right after typing keeps both words apart, and a refused action keeps what was typed", async () => {
  await using note = await open();
  const { page } = note;
  await cell(page, 1, 1).click();
  await page.keyboard.type("one");
  await page.keyboard.press("Alt+ArrowRight");
  await page.keyboard.type("two");
  const rows = apply(start, ["moveColRight", 1, 0]);
  rows[1]![2] = "two";
  await holds(page, rows);
  await page.evaluate(() => window.noteHarness.setServer("reject"));
  await page.keyboard.press("Enter");
  await page.keyboard.press("Alt+ArrowLeft");
  await page.keyboard.type("kept");
  rows[2]![2] = "kept";
  await holds(page, rows);
}, 60_000);

test("another person deletes the row, the column or the table: everything typed comes back to copy", async () => {
  for (const action of ["deleteRow", "deleteCol", "deleteTable"] as const) {
    await using note = await open();
    const { page } = note;
    await cell(page, 1, 1).click();
    await page.keyboard.type("abc");
    await peer(page, action, 1, 1);
    await page.locator(".k2b-ste-notice").waitFor();
    await page.keyboard.type("def");
    await recovered(page).waitFor();
    expect(`${action}: ${await recovered(page).inputValue()}`).toBe(`${action}: abcdef`);
    if (action === "deleteTable") expect(await text(page)).toMatch(/^Before\n+After$/);
    else expect(read(await text(page))).toEqual(apply(start, [action, 1, 1]));
  }
}, 60_000);

test.each([{ chosen: false }, { chosen: true }])(
  "a deleted table comes back as it was with Undo, and what another person wrote meanwhile stays: %o",
  async ({ chosen }) => {
    await using opened = await open();
    const { page } = opened;
    if (chosen) {
      await cell(page, 1, 1).click();
      await page.keyboard.type("Eve");
      await page.keyboard.press("Enter");
    }
    const before = await text(page);
    await page.locator(".k2b-ste-line-menu").click();
    await page.getByRole("menuitem", { name: "Delete table", exact: true }).click();
    const undo = page.locator(".k2b-ste-notice").getByRole("button", { name: "Undo", exact: true });
    await undo.waitFor();
    expect(await text(page)).toMatch(/^Before\n+After$/);
    await page.evaluate(() => window.noteHarness.peerType("After", " all"));
    await undo.click();
    await page.waitForFunction((expected) => window.noteHarness.text() === expected, `${before} all`);
    expect(await undo.count()).toBe(0);
    expect(await page.locator(".k2b-ste-table").count()).toBe(1);
  },
  60_000,
);

test("a formula shows only its result, and keys and the menu copy that", async () => {
  await using opened = await open([
    ["Task", "Hours", "Double"],
    ["Plan", "2", "=Hours * 2"],
  ]);
  const { page } = opened;
  const result = cell(page, 1, 2);
  await result.getByText("4", { exact: true }).waitFor();
  expect(await result.locator("i, button").count()).toBe(0);
  await result.click();
  expect(await page.locator(".k2b-ste-line-input").textContent()).toBe("=Hours * 2");
  const byKey = await page.evaluate(() => {
    const clipboardData = new DataTransfer();
    document.activeElement!.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }));
    return clipboardData.getData("text/plain");
  });
  expect(byKey).toBe("4");
  await page.evaluate(() => {
    const writeText = async (text: string) => void Reflect.set(window, "copied", text);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  });
  await page.locator(".k2b-ste-line-menu").click();
  await page.getByRole("menuitem", { name: "Copy table", exact: true }).click();
  await page.waitForFunction(() => Reflect.get(window, "copied") !== undefined);
  expect(await page.evaluate(() => Reflect.get(window, "copied"))).toBe("Task\tHours\tDouble\nPlan\t2\t4");
}, 60_000);

test("letters selected with the mouse in the line stay selected while another person writes above the table", async () => {
  await using opened = await open();
  const { page } = opened;
  await cell(page, 2, 0).click();
  const input = page.locator(".k2b-ste-line-input");
  await input.click();
  /** The left edge of a letter in the line. */
  const letter = (offset: number) =>
    input.evaluate((element, offset) => {
      const range = document.createRange();
      range.setStart(element.firstChild!, offset);
      range.setEnd(element.firstChild!, offset + 1);
      const { left, top, height } = range.getBoundingClientRect();
      return { x: left, y: top + height / 2 };
    }, offset);
  const selected = () => page.evaluate(() => String(getSelection()));
  await settled(page);
  const first = await letter(0);
  const third = await letter(3);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  await page.mouse.move(third.x, third.y, { steps: 6 });
  expect(await selected()).toBe("Bui");
  await page.evaluate(() => window.noteHarness.peerType("Before", "\n\nanother line"));
  await page.mouse.move(third.x + 2, third.y + 1);
  expect(await selected()).toBe("Bui");
  await page.mouse.up();
}, 60_000);

const OPEN_CELL = '.k2b-ste-field[data-state="open"]';
test.each([
  { writes: "in the cell", focused: OPEN_CELL },
  { writes: "in the line above the table", focused: ".k2b-ste-line-input" },
])(
  "undo, the search and a menu of the toolbar leave an open cell open, with the caret in its text: $writes",
  async ({ focused }) => {
    const long = "a long text that took a while to write";
    const rows = structuredClone(start);
    rows[1]![1] = long;
    const ways: Record<string, (page: Page) => Promise<void>> = {
      undo: (page) => page.keyboard.press("ControlOrMeta+z"),
      redo: async (page) => {
        await page.keyboard.press("ControlOrMeta+z");
        await holds(page, rows);
        await page.keyboard.press("ControlOrMeta+Shift+z");
      },
      search: async (page) => {
        await page.keyboard.press("ControlOrMeta+f");
        await page.locator(".cm-search input").first().waitFor();
        await page.keyboard.press("Escape");
      },
      menu: async (page) => {
        await page
          .locator(".notebooks-editor-toolbar")
          .getByRole("button", { name: /^Text style/ })
          .click();
        await page.getByRole("menu").first().waitFor();
        await page.keyboard.press("Escape");
      },
    };
    for (const [name, way] of Object.entries(ways)) {
      await using note = await open(rows);
      const { page } = note;
      await cell(page, 1, 1).click();
      await page.keyboard.press("F2");
      if (focused === ".k2b-ste-line-input") {
        await page.locator(focused).click();
        await page.keyboard.press("End");
      }
      await page.keyboard.type(" abc");
      await way(page);
      const expected = structuredClone(rows);
      expected[1]![1] = name === "undo" ? long : `${long} abc`;
      await holds(page, expected, name);
      // The search gives the focus back to the note, and the caret stands in the cell there.
      await page.waitForFunction((focused) => document.activeElement?.matches(focused), name === "search" ? OPEN_CELL : focused);
      await page.keyboard.type("xyz");
      expected[1]![1] += "xyz";
      await holds(page, expected, name);
    }
  },
  60_000,
);

test("each step beside and in a table is one undo", async () => {
  await using note = await open();
  const { page } = note;
  const undone = async (name: string, expected: string) => {
    await page.keyboard.press("ControlOrMeta+z");
    await page.waitForFunction((expected) => window.noteHarness.text() === expected, expected, { timeout: 3_000 }).catch(() => {});
    expect({ name, text: await text(page) }).toEqual({ name, text: expected });
  };
  const before = await text(page);
  // Text in a cell, and at once text in the note.
  await cell(page, 1, 1).click();
  await page.keyboard.type("cc");
  await page.locator(".cm-line", { hasText: "After" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type("dd");
  await undone("the text", before.replace("Ann", "cc"));
  await undone("the cell", before);
  // A word and a line with pipes in the empty line below the table.
  for (const typed of ["line", "| a | b |"]) {
    await cell(page, 3, 0).click();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.type(typed);
    expect(await text(page)).toBe(before.replace("4 |\n", `4 |\n\n${typed}\n`));
    await undone(typed, before);
  }
}, 60_000);

/** Seeded, so a red run can be repeated with its number. */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
for (const seed of [1, 2, 3, 4, 5, 6])
  test(`random clicks, keys, menus, moves and what another person does to the table: seed ${seed}`, async () => {
    await using note = await open(start, true);
    const { page } = note;
    const next = random(seed);
    const pick = <T>(from: readonly T[]) => from[Math.floor(next() * from.length)]!;
    const upTo = (count: number) => Math.floor(next() * count);
    let rows = structuredClone(start);
    let at = { r: 1, c: 0 };
    let state: "chosen" | "over" | "open" = "chosen";
    let began: string | null = null;
    // Undo asks for a change, so for a moment the choice goes from a cell that is gone to the next one without a word.
    let asked = false;
    const log: string[] = [];
    const appears = (what: Locator) =>
      what.waitFor({ timeout: 5_000 }).catch((error) => {
        throw new Error(log.join(" "), { cause: error });
      });
    const go = (r: number, c: number) => {
      state = "chosen";
      began = null;
      at = { r: Math.max(0, Math.min(rows.length - 1, r)), c: Math.max(0, Math.min(rows[0]!.length - 1, c)) };
    };
    const type = async (letters: string) => {
      const old = rows[at.r]![at.c]!;
      began ??= old;
      rows[at.r]![at.c] = (state === "chosen" ? "" : old) + letters;
      if (state === "chosen") state = "over";
      for (const letter of letters) await page.keyboard.type(letter);
    };
    await cell(page, 1, 0).click();
    for (let step = 0; step < 40; step++) {
      const action = pick([
        ...["click", "type", "type", "type", "Enter", "F2", "Tab", "ArrowRight", "ArrowDown", "Escape", "undo"],
        ...["cell menu", "row menu", "column menu", "own move", "own move", "peer", "peer", "peer", "peer"],
      ]);
      log.push(action);
      if (action === "undo" || action === "click" || action === "type") asked = action === "undo";
      if (action === "click") {
        const [r, c] = [upTo(rows.length), upTo(rows[0]!.length)];
        if (r === at.r && c === at.c) continue;
        log.push(`${r},${c}`);
        await cell(page, r, c).click({ position: { x: 30, y: 8 } });
        go(r, c);
      } else if (action === "type") await type(pick(["a", "bc", "def"]));
      else if (action === "undo") {
        // Where it leads is the subject of other tests. The table stays whole, and the person stays in it.
        const opened = state === "open";
        const before = await text(page);
        await page.keyboard.press("ControlOrMeta+z");
        await page.waitForFunction((before) => window.noteHarness.text() !== before, before, { timeout: 400 }).catch(() => {});
        await page.evaluate(() => window.noteHarness.settle());
        const now = read(await text(page));
        if (typeof now === "string") throw new Error(`${log.join(" ")}\n${now}`);
        rows = now;
        const [place, kind] = (await field(page)).split(" ");
        const [r, c] = place!.split(",").map(Number);
        at = { r: r!, c: c! };
        began = null;
        state = kind === "open" ? "open" : "chosen";
        expect({ log: log.join(" "), kind }).toEqual({ log: log.join(" "), kind: opened && kind === "open" ? "open" : "chosen" });
        if (state === "open") {
          await page.keyboard.press("End");
          // The first Escape has nothing to take back now, whatever came before.
          await page.keyboard.press("Escape");
          state = "chosen";
        }
      } else if (action.endsWith("menu")) {
        if (action === "cell menu") await page.keyboard.press("Shift+F10");
        else {
          const [r, c] = action === "row menu" ? [1 + upTo(rows.length - 1), 0] : [0, upTo(rows[0]!.length)];
          log.push(`${r},${c}`);
          await cell(page, r, c).hover({ force: true });
          await page
            .locator(action === "row menu" ? `tr[data-r="${r}"] .k2b-ste-rowMenu` : `.k2b-ste-columnMenu[data-c="${c}"]`)
            .click({ force: true });
          go(r, c);
        }
        await appears(page.getByRole("menu").first());
        await page.keyboard.press("Escape");
        await page.getByRole("menu").first().waitFor({ state: "detached" });
        await page.waitForFunction(() => document.activeElement?.matches(".k2b-ste-field"));
      } else if (action === "own move") {
        const [key, move, r, c] = pick([
          ["Alt+ArrowUp", "moveRowUp", -1, 0],
          ["Alt+ArrowDown", "moveRowDown", 1, 0],
          ["Alt+ArrowLeft", "moveColLeft", 0, -1],
          ["Alt+ArrowRight", "moveColRight", 0, 1],
        ] as const);
        const to = { r: at.r + r, c: at.c + c };
        if ((r && !at.r) || to.r < Number(!!r) || to.r >= rows.length || to.c < 0 || to.c >= rows[0]!.length) continue;
        log.push(key);
        await page.keyboard.press(key);
        rows = apply(rows, [move, at.c, at.r]);
        go(to.r, to.c);
        // At once, before the server answered.
        await type("mn");
      } else if (action === "peer") {
        const kind = pick(["moveRowUp", "moveRowDown", "moveColLeft", "moveColRight", "deleteRow", "deleteCol", "rowBelow"] as const);
        const [r, c] = [1 + upTo(rows.length - 1), upTo(rows[0]!.length)];
        const by = /Down|Right/.test(kind) ? 1 : -1;
        if (kind.startsWith("moveRow") && (r + by < 1 || r + by >= rows.length)) continue;
        if (kind.startsWith("moveCol") && (c + by < 0 || c + by >= rows[0]!.length)) continue;
        if ((kind === "deleteRow" && rows.length < 4) || (kind === "deleteCol" && rows[0]!.length < 3)) continue;
        const gone = (kind === "deleteRow" && r === at.r) || (kind === "deleteCol" && c === at.c);
        if (gone && asked && began === null) continue;
        log.push(`${kind} ${r},${c}`);
        // Everything typed is on the server; a move that crosses letters on their way has a test of its own.
        await holds(page, rows, log.join(" "));
        const typed = began === null ? "" : rows[at.r]![at.c]!;
        await peer(page, kind, c, r);
        if (kind === "rowBelow") {
          rows.splice(
            r + 1,
            0,
            rows[0]!.map(() => ""),
          );
          if (at.r > r) at.r++;
        } else {
          // Rows and columns can read the same, so the cell is followed by a mark.
          const marks = apply(
            rows.map((row, r) => row.map((_, c) => (r === at.r && c === at.c ? "here" : ""))),
            [kind, c, r],
          );
          rows = apply(rows, [kind, c, r]);
          const row = marks.findIndex((cells) => cells.includes("here"));
          if (!gone) at = { r: row, c: marks[row]!.indexOf("here") };
        }
        if (gone) {
          // Who had only chosen the cell hears of it with the first letter.
          if (state !== "chosen") await appears(page.locator(".k2b-ste-notice"));
          await page.keyboard.type("z");
          await appears(page.locator(".k2b-ste-notice"));
          await appears(recovered(page));
          expect({ log: log.join(" "), text: await recovered(page).inputValue() }).toEqual({ log: log.join(" "), text: `${typed}z` });
          await page.locator(".k2b-ste-notice").getByRole("button", { name: "Discard" }).click();
          await recovered(page).waitFor({ state: "detached" });
          await holds(page, rows, log.join(" "));
          await cell(page, 0, 0).click();
          go(0, 0);
        }
      } else {
        if (action === "ArrowDown" && at.r === rows.length - 1 && state !== "open") continue;
        if (action === "F2" && state !== "chosen") continue;
        await page.keyboard.press(action);
        const { r, c } = at;
        if (action === "F2" || (action === "Enter" && state === "chosen")) state = "open";
        else if (action === "Enter") go(r + 1, c);
        else if (action === "Tab") {
          const to = r * rows[0]!.length + c + 1;
          if (to === rows.length * rows[0]!.length) rows.push(rows[0]!.map(() => ""));
          go(Math.floor(to / rows[0]!.length), to % rows[0]!.length);
        } else if (action === "Escape") {
          if (state === "chosen") await cell(page, r, c).click();
          else if (began !== null) rows[r]![c] = began;
          go(r, c);
        } else if (state === "open") await page.keyboard.press("End");
        else go(r + Number(action === "ArrowDown"), c + Number(action === "ArrowRight"));
      }
      await holds(page, rows, log.join(" "));
      const shown = `${at.r},${at.c} ${state} ${state === "chosen" ? "" : rows[at.r]![at.c]!}`.trim();
      // The field follows a moment after the text.
      await page
        .waitForFunction(
          (shown) => {
            const field = document.activeElement as HTMLElement;
            const { activeR, activeC } = field.closest<HTMLElement>(".k2b-ste-table")?.dataset ?? {};
            return `${activeR},${activeC} ${field.dataset.state} ${field.textContent}`.trim() === shown;
          },
          shown,
          { timeout: 2_000 },
        )
        .catch(() => {});
      expect({ log: log.join(" "), field: await field(page) }).toEqual({ log: log.join(" "), field: shown });
    }
    // At last the table itself goes, in the middle of a word.
    await type("end");
    await holds(page, rows);
    const typed = rows[at.r]![at.c]!;
    await peer(page, "deleteTable", 0);
    await page.keyboard.type("ing");
    await recovered(page).waitFor();
    expect(await recovered(page).inputValue()).toBe(`${typed}ing`);
    expect(await text(page)).toMatch(/^Before\n+After$/);
  }, 60_000);
