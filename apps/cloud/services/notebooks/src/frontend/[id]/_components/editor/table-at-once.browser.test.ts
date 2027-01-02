/**
 * Rows and columns that stand there before the server answers. The note itself changes only with the answer, so the tests
 * keep the answers back, let them come late or in another order, and refuse them, while the person goes on.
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
const start: Rows = [
  ["Task", "Owner", "Hours"],
  ["Plan", "Ann", "2"],
  ["Build", "Ben", "3"],
  ["Test", "Cleo", "4"],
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
/** Chooses this cell, if it is not chosen or open yet. False when somebody else has just taken it out of the table. */
const press = async (page: Page, r: number, c: number) => {
  const at = `${r},${c} `;
  if ((await field(page)).startsWith(at)) return true;
  await cell(page, r, c)
    .click({ timeout: 1_000 })
    .catch(() => {});
  return (await field(page)).startsWith(at);
};
const act = (page: Page, action: MenuAction) => page.evaluate((action) => window.noteHarness.act(action), action);
const hold = (page: Page, on: boolean) => page.evaluate((on) => window.noteHarness.hold(on), on);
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
/** The chosen cell and what the field is there for, as `1,0 over Plan`. */
const field = (page: Page) =>
  page.evaluate(() => {
    const field = document.activeElement as HTMLElement;
    const { activeR, activeC } = field.closest<HTMLElement>(".k2b-ste-table")?.dataset ?? {};
    return field.matches(".k2b-ste-field") ? `${activeR},${activeC} ${field.dataset.state} ${field.textContent}`.trim() : field.className;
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
const sent = (page: Page) =>
  page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText(), undefined, {
    timeout: 30_000,
  });
/** Once the server has everything: both people have these rows, the page shows them, and nothing came back. */
const ends = async (page: Page, rows: Rows, back: string[] = []) => {
  await sent(page);
  const now = await notes(page);
  expect({ mine: tableOf(now.mine), back: now.back }).toEqual({ mine: rows, back });
  expect(now.theirs).toBe(now.mine);
  expect(await shown(page)).toEqual(rows);
};

const actions: [action: MenuAction, rows: Rows, place: string][] = [
  ["rowAbove", [...start.slice(0, 2), ["", "", ""], ...start.slice(2)], "2,1"],
  ["rowBelow", [...start.slice(0, 3), ["", "", ""], ...start.slice(3)], "3,1"],
  ["colLeft", start.map(([a, b, c]) => [a!, "", b!, c!]), "2,1"],
  ["colRight", start.map(([a, b, c]) => [a!, b!, "", c!]), "2,2"],
  ["deleteRow", start.toSpliced(2, 1), "1,1"],
  ["deleteCol", start.map((row) => row.toSpliced(1, 1)), "2,0"],
  ["moveRowUp", [start[0]!, start[2]!, start[1]!, start[3]!], "1,1"],
  ["moveRowDown", [start[0]!, start[1]!, start[3]!, start[2]!], "3,1"],
  ["moveColLeft", start.map(([a, b, c]) => [b!, a!, c!]), "2,0"],
  ["moveColRight", start.map(([a, b, c]) => [a!, c!, b!]), "2,2"],
];
for (const [action, rows, place] of actions)
  test(`${action} stands there before the server answers, and a refusal takes it back and offers to try again`, async () => {
    await using note = await open();
    const { page } = note;
    await cell(page, 2, 1).click();
    await hold(page, true);
    await act(page, action);
    // At once: nothing waits between the press and this look.
    expect(await shown(page)).toEqual(rows);
    expect(await field(page)).toBe(`${place} chosen`);
    expect(tableOf((await notes(page)).mine)).toEqual(start);
    await hold(page, false);
    await ends(page, rows);
    expect(await field(page)).toBe(`${place} chosen`);
    await page.keyboard.press("ControlOrMeta+z");
    await ends(page, start);

    await cell(page, 2, 1).click();
    await page.evaluate(() => {
      window.noteHarness.setServer("reject");
      window.noteHarness.delay(60);
    });
    await act(page, action);
    expect(await shown(page)).toEqual(rows);
    const notice = page.locator(".k2b-ste-notice");
    await notice.getByText("The table changed. Check it and try again.").waitFor();
    expect(await notice.textContent()).toMatch(/^The (row|column) was not (inserted|deleted|moved)\. /);
    await ends(page, start);
    expect(await field(page)).toMatch(/^\d,\d chosen$/);
    await page.evaluate(() => window.noteHarness.setServer("apply"));
    const posts = await page.evaluate(() => window.noteHarness.posts());
    await notice.getByRole("button", { name: "Try again" }).click();
    expect(await shown(page)).toEqual(rows);
    await ends(page, rows);
    expect(await notice.count()).toBe(0);
    expect(await page.evaluate(() => window.noteHarness.posts())).toBe(posts + 1);
  }, 60_000);

for (const wait of [0, 150, 1_000])
  test(`three new columns, a move, words and a deleted row without a pause, ${wait} ms on the line: all of it stands where the person put it`, async () => {
    await using note = await open(start, wait);
    const { page } = note;
    await cell(page, 1, 1).click();
    await act(page, "colRight");
    await page.keyboard.type("one");
    await act(page, "colRight");
    await page.keyboard.type("two");
    await act(page, "colRight");
    await page.keyboard.type("three");
    await page.keyboard.press("Alt+ArrowLeft");
    await page.keyboard.press("ArrowDown");
    await act(page, "deleteRow");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.type("four");
    const rows = [
      ["Task", "Owner", "", "", "", "Hours"],
      ["Plan", "Ann", "one", "three", "two", "2"],
      ["Test", "Cleo", "", "four", "", "4"],
    ];
    expect(await shown(page)).toEqual(rows);
    await page.keyboard.press("Enter");
    await ends(page, rows);
    // Each action and each word is one step back.
    for (let step = 0; step < 9; step++) await page.keyboard.press("ControlOrMeta+z");
    await ends(page, start);
  }, 60_000);

test("undo before the answer takes back one step at a time, and redo brings it again", async () => {
  await using note = await open(start, 100);
  const { page } = note;
  await cell(page, 1, 1).click();
  await act(page, "colRight");
  await page.keyboard.type("new");
  await page.keyboard.press("Tab");
  const column = (word: string) => start.map(([a, b, c], r) => [a!, b!, r === 1 ? word : "", c!]);
  expect(await shown(page)).toEqual(column("new"));
  await page.keyboard.press("ControlOrMeta+z");
  expect(await shown(page)).toEqual(column(""));
  await page.keyboard.press("ControlOrMeta+z");
  expect(await shown(page)).toEqual(start);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  expect(await shown(page)).toEqual(column(""));
  await page.keyboard.press("ControlOrMeta+Shift+z");
  expect(await shown(page)).toEqual(column("new"));
  await ends(page, column("new"));
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await ends(page, start);
}, 60_000);

test("undo after own actions leads back to the cell of the words, and every press takes one step back", async () => {
  await using note = await open(start, 100);
  const { page } = note;
  const back = async () => {
    await page.keyboard.press("ControlOrMeta+z");
    await sent(page);
  };
  const columns = (...words: string[]) => start.map(([a, b, c], r) => [a!, b!, ...words.map((word) => (r === 1 ? word : "")), c!]);
  await cell(page, 1, 1).click();
  for (const word of ["one", "two"]) {
    await act(page, "colRight");
    await page.keyboard.type(word);
  }
  await page.keyboard.press("Enter");
  await ends(page, columns("one", "two"));
  await back();
  expect(await shown(page)).toEqual(columns("one", ""));
  expect(await field(page)).toBe("1,3 chosen");
  // The column of the chosen cell goes, and the next press still takes a step back.
  await back();
  expect(await shown(page)).toEqual(columns("one"));
  await back();
  expect(await shown(page)).toEqual(columns(""));
  expect(await field(page)).toBe("1,2 chosen");
  await back();
  await ends(page, start);
}, 60_000);

test("a refused column takes what was built on it along, and the words in it come back", async () => {
  await using note = await open(start, 150);
  const { page } = note;
  await cell(page, 1, 1).click();
  await page.evaluate(() => window.noteHarness.setServer("reject"));
  await act(page, "colRight");
  await page.keyboard.type("lost");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.type("here");
  await page.locator(".k2b-ste-notice").getByText("The column was not inserted.").waitFor();
  expect(await shown(page)).toEqual(start);
  expect(await field(page)).toBe("2,1 chosen");
  await page.evaluate(() => window.noteHarness.setServer("apply"));
  await page.keyboard.type("Ina");
  const [back] = (await notes(page)).back;
  expect(back!.split(/\s+/).sort()).toEqual(["here", "lost"]);
  await ends(page, start.with(2, ["Build", "Ina", "3"]), [back!]);
}, 60_000);

test("an action whose outcome is unknown never runs twice: it stays until the person stops waiting, and nothing offers to repeat it", async () => {
  await using note = await open();
  const { page } = note;
  await cell(page, 1, 1).click();
  await page.evaluate(() => window.noteHarness.setServer("unknown"));
  await act(page, "colRight");
  await page.getByRole("button", { name: "Stop waiting" }).waitFor();
  expect((await shown(page))[0]).toEqual(["Task", "Owner", "", "Hours"]);
  await page.getByRole("button", { name: "Stop waiting" }).click();
  await page.locator(".k2b-ste-notice").getByText("Nobody can tell yet whether this table change arrived.").waitFor();
  expect(await page.getByRole("button", { name: "Try again" }).count()).toBe(0);
  expect(await page.evaluate(() => window.noteHarness.posts())).toBe(1);
  await ends(page, start);
}, 60_000);

test("without a connection an action does not begin, and says what helps", async () => {
  await using note = await open();
  const { page } = note;
  await cell(page, 1, 1).click();
  await page.evaluate(() => window.noteHarness.setOnline(false));
  await act(page, "deleteRow");
  await page.locator(".k2b-ste-notice").getByText("Reconnect to insert").waitFor();
  expect(await shown(page)).toEqual(start);
  expect(await page.evaluate(() => window.noteHarness.posts())).toBe(0);
}, 60_000);

test("formulas name the same cells in the picture as in the note", async () => {
  const sums: Rows = [
    ["A", "B", "C"],
    ["1", "2", "=A1+B1"],
    ["3", "4", "=B2*10"],
  ];
  await using note = await open(sums);
  const { page } = note;
  await cell(page, 1, 0).click();
  await hold(page, true);
  await act(page, "colLeft");
  await cell(page, 1, 3).click();
  await page.keyboard.press("Enter");
  const before = await field(page);
  await page.keyboard.press("Escape");
  await hold(page, false);
  await sent(page);
  const formula = tableOf((await notes(page)).mine)[1]![3]!;
  expect(formula).not.toBe("=A1+B1");
  expect(before).toBe(`1,3 open ${formula}`);
}, 60_000);

test("a moved row takes the result of its formula along, also when every row has the same formula", async () => {
  await using note = await open([
    ["A", "B", "C"],
    ["1", "2", "=ROWSUM()"],
    ["30", "40", "=ROWSUM()"],
  ]);
  const { page } = note;
  const results = async () => (await shown(page)).slice(1).map((row) => row[2]!.replace(/\D.*/s, ""));
  await cell(page, 1, 0).click();
  expect(await results()).toEqual(["3", "70"]);
  await hold(page, true);
  await act(page, "moveRowDown");
  await page.waitForFunction(() => document.querySelector(".k2b-ste-table tr:nth-child(2)")?.textContent?.includes("40"));
  expect(await results()).toEqual(["70", "3"]);
  await hold(page, false);
  await sent(page);
  expect(await results()).toEqual(["70", "3"]);
}, 60_000);

test("others see nothing of it before the server confirms it, and their letters stand in the picture at once", async () => {
  await using note = await open();
  const { page } = note;
  await cell(page, 1, 1).click();
  await page.evaluate(() => window.noteHarness.delay(400));
  await act(page, "moveColRight");
  await page.evaluate(() => window.noteHarness.delay(0));
  await page.evaluate(() => window.noteHarness.peerType("Cleo", "patra"));
  expect(tableOf((await notes(page)).theirs)[3]).toEqual(["Test", "Cleopatra", "4"]);
  await page.waitForFunction(() => document.querySelector(".k2b-ste-table")?.textContent?.includes("Cleopatra"));
  expect((await shown(page))[3]).toEqual(["Test", "4", "Cleopatra"]);
  await ends(
    page,
    start.map(([a, b, c]) => [a!, c!, b === "Cleo" ? "Cleopatra" : b!]),
  );
}, 60_000);

for (const { axis, insert, remove, at, own, beside, theirs, size, rows } of [
  {
    axis: "column",
    insert: "colRight",
    remove: "deleteCol",
    at: [1, 2],
    own: [1, 4],
    beside: 0,
    theirs: [1, 1],
    size: [4, 5],
    rows: start.map(([a, b, c], r) => [a!, r === 1 ? "there" : "", b!, c!]),
  },
  {
    axis: "row",
    // A row at the end would not wait for the server.
    insert: "rowAbove",
    remove: "deleteRow",
    at: [3, 1],
    own: [4, 1],
    beside: 1,
    theirs: [2, 1],
    size: [6, 3],
    rows: start.toSpliced(2, 0, ["", "there", ""]),
  },
] as const)
  test(`a ${axis} that somebody else inserts is not taken for an own one that still waits: each keeps its words, and only the own one goes`, async () => {
    await using note = await open(start, 300);
    const { page } = note;
    await cell(page, at[0], at[1]).click();
    await act(page, insert);
    await page.keyboard.type("mine");
    // Not beside the own one, because the server would refuse that.
    await page.evaluate(([action, beside]) => window.noteHarness.peerTable(action, beside, beside), [
      axis === "column" ? "colRight" : "rowBelow",
      beside,
    ] as const);
    // Theirs comes before the answer to the own one.
    await page.waitForFunction((cells) => document.querySelectorAll(".k2b-ste-table .k2b-ste-cell").length === cells, size[0] * size[1]);
    expect((await shown(page))[own[0]]![own[1]]).toBe("mine");
    await cell(page, theirs[0], theirs[1]).click();
    await page.keyboard.type("there");
    await cell(page, own[0], own[1]).click();
    await act(page, remove);
    expect(await shown(page)).toEqual(rows);
    expect(await page.evaluate(() => window.noteHarness.sent())).toBe(false);
    await ends(page, rows);
  }, 60_000);

/** Two people at once, with answers that come late, in another order or as a refusal. */
const walk = async (seed: number) => {
  let value = seed * 7919 + 17;
  const random = (below: number) => {
    value = (value * 48271) % 2147483647;
    return value % below;
  };
  const waits = [0, 40, 200][seed % 3]!;
  await using note = await open(start, waits);
  const { page } = note;
  const log: string[] = [];
  /** Words, and the row and column that they were written in where these have a name. */
  const typed = new Map<string, { row: string; title: string }>();
  const may = new Set<string>();
  const gone = (words: string[]) => words.forEach((word) => may.add(word));
  await cell(page, 1, 1).click();
  for (let round = 0; round < 14; round++) {
    const rows = await shown(page);
    const [height, width] = [rows.length, rows[0]!.length];
    const pick = random(12);
    const [r, c] = [1 + random(height - 1), random(width)];
    if (pick < 4) {
      const word = `w${seed}x${round}z`;
      const open = await field(page);
      // The person goes on in the cell that is open, so this is no new word.
      if (open.startsWith(`${r},${c} o`)) continue;
      const there = await press(page, r, c);
      const now = await shown(page);
      if (!there || c === 0) {
        log.push("skip");
        continue;
      }
      gone([now[r]![c]!]);
      typed.set(word, { row: now[r]![0]!, title: now[0]![c]! });
      await page.keyboard.type(word);
      if (random(2)) await page.keyboard.press(["Enter", "Tab"][random(2)]!);
      log.push(`type ${word} at ${r},${c}`);
    } else if (pick < 9) {
      const action = (
        [
          "rowBelow",
          "rowAbove",
          "colRight",
          "colLeft",
          "moveRowUp",
          "moveRowDown",
          "moveColLeft",
          "moveColRight",
          "deleteRow",
          "deleteCol",
        ] as const
      )[random(10)]!;
      if (action === "deleteRow" && height < 4) continue;
      if (action === "deleteCol" && (width < 4 || c === 0)) continue;
      if (!(await press(page, r, c))) continue;
      const now = await shown(page);
      if (action === "deleteRow") gone(now[r] ?? []);
      if (action === "deleteCol") gone(now.map((row) => row[c] ?? ""));
      const refuses = random(5) === 0;
      if (refuses) {
        await sent(page);
        await page.evaluate(() => window.noteHarness.setServer("reject"));
      }
      await act(page, action);
      log.push(`${action} at ${r},${c}${refuses ? " refused" : ""}`);
      if (refuses) {
        await sent(page);
        await page.evaluate(() => window.noteHarness.setServer("apply"));
      }
    } else if (pick === 9) {
      await hold(page, true);
      await act(page, "colRight");
      const word = `h${seed}x${round}z`;
      typed.set(word, { row: (await shown(page))[Number((await field(page))[0])]?.[0] ?? "", title: "" });
      await page.keyboard.type(word);
      log.push(`hold colRight ${word}`);
      await hold(page, false);
    } else {
      const theirs = tableOf((await notes(page)).theirs);
      const [pr, pc] = [1 + random(theirs.length - 1), random(theirs[0]!.length)];
      const moves = (["moveRowDown", "moveRowUp", "rowBelow", "colRight", "deleteRow"] as const)[random(5)]!;
      if (moves === "moveRowDown" && pr >= theirs.length - 1) continue;
      if (moves === "moveRowUp" && pr < 2) continue;
      if (moves === "deleteRow") {
        const row = theirs[pr]!.filter(Boolean);
        if (theirs.length < 4 || !row.length) continue;
        gone(row);
        // Words that are on their way into this row come back to the person or go with it.
        for (const mine of await shown(page)) if (mine.some((text) => row.includes(text))) gone(mine);
      }
      // The server refuses it when the person has just changed the same place.
      const done = await page.evaluate(
        ([action, c, r]) =>
          window.noteHarness.peerTable(action, c, r).then(
            () => "",
            () => " refused",
          ),
        [moves, pc, pr] as const,
      );
      log.push(`peer ${moves} at ${pr},${pc}${done}`);
    }
  }
  // Ends the writing as a click into the text does.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.evaluate(() => window.noteHarness.setServer("apply"));
  await sent(page);
  const now = await notes(page);
  const rows = tableOf(now.mine);
  const about = { seed, log: log.join("; "), text: rows.map((row) => row.join(" | ")), back: now.back };
  expect({ ...about, drawn: await shown(page) }).toEqual({ ...about, drawn: rows });
  expect({ ...about, same: now.theirs === now.mine }).toEqual({ ...about, same: true });
  expect({ ...about, even: rows.every((row) => row.length === rows[0]!.length) }).toEqual({ ...about, even: true });
  const all = rows.flat();
  const wrong: string[] = [];
  const places = [...start.flat().map((word) => [word, undefined] as const), ...typed];
  for (const [word, place] of places) {
    const count = all.filter((text) => text === word).length;
    const back = now.back.join(" ").includes(word);
    if (count > 1) wrong.push(`${word} twice`);
    if (!count && !back && !may.has(word)) wrong.push(`${word} lost`);
    if (!count || !place?.row || !start.some(([tag]) => tag === place.row)) continue;
    const row = rows.find((row) => row.includes(word))!;
    if (row[0] !== place.row && row.every((text) => text !== place.row)) wrong.push(`${word} in the row of ${row[0]}, not ${place.row}`);
    if (place.title && start[0]!.includes(place.title) && rows[0]![row.indexOf(word)] !== place.title)
      wrong.push(`${word} below ${rows[0]![row.indexOf(word)]}, not ${place.title}`);
  }
  expect({ ...about, wrong }).toEqual({ ...about, wrong: [] });
};
for (const lane of [0, 1, 2, 3])
  test(`two people change the table at random, with late, reordered and refused answers: no cell and no word is lost, lane ${lane}`, async () => {
    for (let seed = lane; seed < 24; seed += 4) await walk(seed);
  }, 180_000);
