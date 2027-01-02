/**
 * No letter that a person types in a table gets lost: it stands in its cell, or it comes back to copy. And it never takes
 * the place of what somebody else has in another cell. Here everything needs time to the server and back, another person
 * works in the same table, and the later part of the editor can come late or never.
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
  ["Task", "Owner", "Hours", "Site"],
  ["Plan", "Ann", "2", "Ulm"],
  ["Build", "Ben", "3", "Bonn"],
  ["Test", "Cleo", "4", "Kiel"],
];
const note = (rows: Rows) => {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return ["Before", "", line(rows[0]!), line(rows[0]!.map(() => "---")), ...rows.slice(1).map(line), "", "After"].join("\n");
};
const read = (text: string): Rows =>
  text
    .split("\n")
    .filter((line) => line.startsWith("|") && !/^[|\s-]+$/.test(line))
    .map((line) =>
      line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim()),
    );

/** How the part of the editor arrives that only a table needs. */
type Later = "there" | "late" | "never";
const open = async (rows = start, later: Later = "there", wait = 0) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  const errors = pageErrors(page);
  let bring = () => {};
  const brought = new Promise<void>((resolve) => {
    bring = resolve;
  });
  if (later !== "there")
    await page.route("**/chunk-*.js", async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      if (body.includes("k2b-ste-paste-too-large")) {
        if (later === "never") return route.abort();
        await (wait ? new Promise((resolve) => setTimeout(resolve, wait)) : brought);
      }
      await route.fulfill({ response, body }).catch(() => {});
    });
  const url = new URL(server.url.href);
  url.searchParams.set("doc", note(rows));
  await page.goto(url.href);
  await page.waitForFunction(() => window.noteHarness?.ready());
  // With the part there, everything that follows a cell is at work.
  if (later === "there") await page.waitForLoadState("networkidle");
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
const cell = (page: Page, r: number, c: number) => page.locator(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`);
const text = (page: Page) => page.evaluate(() => window.noteHarness.text());
const recovered = (page: Page) =>
  page.locator("textarea.k2b-ste-recovery").evaluateAll((areas) => areas.map((area) => (area as HTMLTextAreaElement).value).join("\n"));
/** As a program for tables puts it on the clipboard. */
const paste = (page: Page, rows: Rows, html: boolean) =>
  page.evaluate(
    ([rows, html]) => {
      const data = new DataTransfer();
      data.setData("text/plain", rows.map((row) => row.join("\t")).join("\n"));
      const lines = rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`);
      if (html) data.setData("text/html", `<table>${lines.join("")}</table>`);
      const field = document.activeElement!;
      // Without a cell there is nothing to paste into.
      if (field.matches(".k2b-ste-field"))
        field.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    },
    [rows, html] as const,
  );
/** Waits until the rows and the text that came back are these, and says what they are instead. */
const ends = async (page: Page, wanted: { rows: Rows; back: string }) => {
  const until = performance.now() + 8_000;
  let now = { rows: read(await text(page)), back: await recovered(page) };
  while (!Bun.deepEquals(now, wanted) && performance.now() < until) {
    await page.waitForTimeout(25);
    now = { rows: read(await text(page)), back: await recovered(page) };
  }
  expect(now).toEqual(wanted);
};
/** The letters of a text that another one lacks, each of them counted. */
const without = (text: string, other: string) => {
  const has = [...other.replace(/\s/g, "")];
  return [...text.replace(/\s/g, "")].filter((letter) => {
    const at = has.indexOf(letter);
    if (at >= 0) has.splice(at, 1);
    return at < 0;
  });
};
/**
 * When the editor cannot know where the letters belong, all of the text comes back, in its order. Each cell still holds its
 * word then, no letter is in the note twice, and what is there too much are letters that the server copied before.
 */
const gaveBack = (now: { rows: Rows; back: string }, wanted: Rows, typed: string, own: string) => {
  const words = wanted.map((row) => row.map((word) => (word.includes(typed) ? own : word)));
  const all = (rows: Rows) => rows.flat().join("");
  return (
    now.back.replace(/\s/g, "").includes(typed.replace(/\s/g, "")) &&
    now.rows.length === words.length &&
    words.every((row, r) => row.length === now.rows[r]!.length && row.every((word, c) => now.rows[r]![c]!.includes(word))) &&
    !without(all(now.rows), all(words) + typed.replace(own, "")).length
  );
};
/** Waits until all of the text is in its cell and nothing came back, or until it came back. Says which of them it is. */
const endsWell = async (page: Page, name: string, wanted: Rows, typed: string, own = "") => {
  await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText());
  const until = performance.now() + 4_000;
  for (;;) {
    const now = { rows: read(await text(page)), back: await recovered(page) };
    if (Bun.deepEquals(now, { rows: wanted, back: "" })) return "there";
    if (gaveBack(now, wanted, typed, own)) return "back";
    if (performance.now() > until) expect({ name, ...now }).toEqual({ name, rows: wanted, back: "" });
    await page.waitForTimeout(25);
  }
};
/** Waits until everything is sent and this word stands somewhere. Says what there is then. */
const endsWith = async (page: Page, word: string) => {
  const until = performance.now() + 8_000;
  for (;;) {
    // First this: a move that others made shows together with the last letters.
    const sent = await page.evaluate(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText());
    const now = { rows: read(await text(page)), back: await recovered(page) };
    if ((sent && [...now.rows.flat(), now.back].includes(word)) || performance.now() > until) return now;
    await page.waitForTimeout(25);
  }
};
const changed = (rows: Rows, change: (rows: Rows) => void) => {
  const next = structuredClone(rows);
  change(next);
  return next;
};
const left = (rows: Rows, c: number) => rows.map((row) => [...row.slice(0, c - 1), row[c]!, row[c - 1]!, ...row.slice(c + 1)]);

test("another person moves another row and the column in one change: all letters stand in the cell in its new place, and no other cell takes them", async () => {
  await using note = await open();
  const { page } = note;
  await cell(page, 1, 1).click();
  await page.keyboard.type("ab");
  await page.evaluate(async () => {
    window.noteHarness.hold(true, { text: true });
    await window.noteHarness.peerTable("moveRowUp", 0, 2);
    await window.noteHarness.peerTable("moveColLeft", 1, 0);
    window.noteHarness.hold(false, { once: true });
  });
  await page.keyboard.type("cd");
  const [title, , build, last] = start;
  const rows = left([title!, build!, ["Plan", "abcd", "2", "Ulm"], last!], 1);
  await ends(page, { rows, back: "" });
}, 60_000);

type Act = readonly [action: "moveColRight" | "deleteCol" | "moveRowDown" | "deleteRow", column: number, row: number];
/** What these actions make of the rows. */
const after = (acts: readonly Act[], own: string) => {
  let rows = changed(start, (rows) => (rows[1]![1] = own));
  for (const [action, c, r] of acts) {
    if (action === "moveColRight" && c + 1 < rows[0]!.length) rows = left(rows, c + 1);
    if (action === "deleteCol") rows = rows.map((row) => row.filter((_, column) => column !== c));
    if (action === "moveRowDown" && r + 1 < rows.length) rows = rows.with(r, rows[r + 1]!).with(r + 1, rows[r]!);
    if (action === "deleteRow") rows = rows.toSpliced(r, 1);
  }
  return rows;
};
/**
 * The person types beside the word of a cell while others do these things, which arrive as one change or as several. The word
 * stays in the note, no other cell changes, and all of the text is in the cell or comes back. `between`: the first letters
 * reach the server after the first of these things and before the next one.
 */
const wordStays = async (acts: readonly Act[], once: boolean, later: Later = "there", between = false) => {
  await using note = await open(start, later);
  const { page } = note;
  await cell(page, 1, 1).click();
  await page.keyboard.press("F2");
  if (later === "late") {
    await page.keyboard.type("xy");
    note.bring();
    await page.waitForLoadState("networkidle");
  }
  await page.evaluate(() => window.noteHarness.hold(true, { text: true }));
  await page.evaluate(() => window.noteHarness.delay(600));
  await page.keyboard.type("ab");
  await page.evaluate(
    async ([acts, once, between]) => {
      for (const [action, column, row] of acts) {
        await window.noteHarness.peerTable(action, column, row);
        while (between && !window.noteHarness.peerText().includes("ab")) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      window.noteHarness.hold(false, { once });
    },
    [acts, once, between] as const,
  );
  await page.keyboard.type("cd");
  const own = "own cell";
  const typed = later === "late" ? "Annxyabcd" : "Annabcd";
  const wanted = after(acts, own);
  const look = async () => {
    const [rows, back] = [read(await text(page)), await recovered(page)];
    const mine = rows.map((row, r) => row.map((words, c) => (wanted[r]?.[c] === own && words.includes("Ann") ? own : words)));
    const twice = ["Ann", "xy", "ab", "cd"].filter((part) => rows.flat().join("|").split(part).length > 2);
    return { rows: mine, whole: back.includes(typed) || rows.flat().includes(typed), twice };
  };
  await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText());
  const until = performance.now() + 4_000;
  let now = await look();
  while (!Bun.deepEquals(now, { rows: wanted, whole: true, twice: [] }) && performance.now() < until) {
    await page.waitForTimeout(25);
    now = await look();
  }
  expect({ acts, once, ...now }).toEqual({ acts, once, rows: wanted, whole: true, twice: [] });
};

test("others delete a column and move a row at once while the person types beside the word of a cell: the word stays", async () => {
  await wordStays(
    [
      ["deleteCol", 0, 1],
      ["moveRowDown", 0, 2],
    ],
    true,
  );
}, 60_000);

test("others move the row of a cell and then delete a column while the person types beside its word: the word stays", async () => {
  await wordStays(
    [
      ["moveRowDown", 0, 1],
      ["deleteCol", 0, 1],
    ],
    false,
  );
}, 60_000);

for (const later of ["there", "late"] as const)
  test(`whatever two things others do while the person types beside the word of a cell${later === "late" ? ", and the later part of the editor comes after the first letters" : ""}: the word stays, and nothing is in the note twice`, async () => {
    const acts: Act[] = [
      ["moveColRight", 1, 0],
      ["deleteCol", 0, 1],
      ["moveRowDown", 0, 1],
      ["deleteRow", 0, 2],
    ];
    const pairs = acts.flatMap((one) =>
      acts.filter((two) => two !== one).flatMap((two) => [true, false].map((once) => [[one, two], once] as const)),
    );
    const lanes = [0, 1, 2, 3].map(async (lane) => {
      for (let at = lane; at < pairs.length; at += 4) await wordStays(...pairs[at]!, later);
    });
    for (const lane of await Promise.allSettled(lanes)) if (lane.status === "rejected") throw lane.reason;
  }, 60_000);

test("others move the row of a cell, and the letters of the person reach the server before the next thing that others do: the table stays, and the word too", async () => {
  const seconds: Act[] = [
    ["moveColRight", 1, 0],
    ["deleteCol", 0, 1],
    ["deleteRow", 0, 2],
  ];
  for (const later of ["there", "late"] as const) {
    const rounds = seconds.map((second) => wordStays([["moveRowDown", 0, 1], second], false, later, true));
    for (const round of await Promise.allSettled(rounds)) if (round.status === "rejected") throw round.reason;
  }
}, 60_000);

test("others move a column two and three times, and the later part of the editor comes after the first letters: all of the text is in the cell or comes back", async () => {
  const rounds = [2, 3].flatMap((times) => [false, true].flatMap((once) => ["w30x", "3", "2w3"].map((first) => ({ times, once, first }))));
  const lanes = [0, 1, 2, 3].map(async (lane) => {
    for (let at = lane; at < rounds.length; at += 4) {
      const { times, once, first } = rounds[at]!;
      await using note = await open(start, "late");
      const { page } = note;
      await cell(page, 1, 1).click();
      await page.keyboard.type(first);
      note.bring();
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => window.noteHarness.hold(true));
      const moving = page.evaluate(async (times) => {
        const { peerTable } = window.noteHarness;
        for (const action of (["moveColRight", "moveColRight", "moveColLeft"] as const).slice(0, times)) await peerTable(action, 1, 0);
      }, times);
      await page.keyboard.type("w31xw 3xw34x", { delay: 15 });
      await moving;
      await page.evaluate((once) => window.noteHarness.hold(false, { once }), once);
      const typed = `${first}w31xw 3xw34x`;
      const rows = changed(start, (rows) => (rows[1]![1] = typed));
      await endsWell(page, `${times} ${once} ${first}`, times === 2 ? rows : left(rows, 1), typed);
    }
  });
  for (const lane of await Promise.allSettled(lanes)) if (lane.status === "rejected") throw lane.reason;
}, 60_000);

test("somebody else deletes the column of a cell that the person just left: its text comes back, and the word in the next cell stays", async () => {
  const rows = changed(start, (rows) => (rows[1]![2] = ""));
  for (const first of ["one", "x"]) {
    await using note = await open(rows);
    const { page } = note;
    await cell(page, 1, 2).click();
    // The next cell is written first, so the editor follows it first.
    await page.evaluate(() => window.noteHarness.delay(600));
    await page.keyboard.type("two");
    await cell(page, 1, 1).click();
    await page.keyboard.type(first);
    await cell(page, 3, 0).click();
    await page.evaluate(() => window.noteHarness.peerTable("deleteCol", 1, 0));
    await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText());
    await ends(page, {
      rows: changed(rows, (rows) => (rows[1]![2] = "two")).map((row) => row.toSpliced(1, 1)),
      back: first,
    });
  }
}, 60_000);

test("somebody else moves the cell, or the letters that stayed behind, before the server knows that the editor brought them along: no letter is in the note twice", async () => {
  const seconds: Act[] = [
    ["moveColRight", 0, 0],
    ["moveColRight", 1, 0],
    ["moveColRight", 2, 0],
    ["moveRowDown", 0, 1],
    ["moveRowDown", 0, 2],
    ["deleteCol", 1, 0],
  ];
  const rounds = seconds.flatMap((second) => [150, 250, 350].map((pause) => ({ second, pause })));
  const lanes = [0, 1, 2, 3].map(async (lane) => {
    for (let at = lane; at < rounds.length; at += 4) {
      const { second, pause } = rounds[at]!;
      await using note = await open();
      const { page } = note;
      await cell(page, 1, 1).click();
      await page.keyboard.type("cf");
      await page.waitForFunction(() => window.noteHarness.sent());
      await page.evaluate(() => window.noteHarness.delay(300));
      const moving = page.evaluate(
        async ([second, pause]) => {
          await window.noteHarness.peerTable("moveColRight", 1, 0);
          // The last letters are at the server by now, beside the cell that took the old place.
          await new Promise((resolve) => setTimeout(resolve, 200 + pause));
          await window.noteHarness.peerTable(...second);
        },
        [second, pause] as const,
      );
      await page.keyboard.type("gjq");
      await moving;
      const typed = "cfgjq";
      await endsWell(page, `${second} ${pause}`, after([["moveColRight", 1, 0], second], typed), typed);
    }
  });
  for (const lane of await Promise.allSettled(lanes)) if (lane.status === "rejected") throw lane.reason;
}, 60_000);

test("others move a column and delete its neighbor while a paste is on its way in it: each word of it is in the note or comes back", async () => {
  const rounds = [20, 120].flatMap((latency) =>
    [0, 30, 60].flatMap((first) => [0, 30, 60, 120].map((second) => ({ latency, first, second }))),
  );
  const lanes = [0, 1, 2, 3].map(async (lane) => {
    for (let at = lane; at < rounds.length; at += 4) {
      const { latency, first, second } = rounds[at]!;
      await using note = await open();
      const { page } = note;
      await page.evaluate((ms) => window.noteHarness.delay(ms), latency);
      await cell(page, 2, 0).click();
      await paste(page, [["one", "two"]], false);
      await cell(page, 0, 0).click();
      await page.keyboard.type("own");
      const moving = page.evaluate(
        async ([first, second]) => {
          const { peerTable } = window.noteHarness;
          await new Promise((resolve) => setTimeout(resolve, first));
          await peerTable("moveColLeft", 1, 1);
          await new Promise((resolve) => setTimeout(resolve, second));
          await peerTable("deleteCol", 0, 3);
        },
        [first, second] as const,
      );
      await page.keyboard.type("letters", { delay: 25 });
      await moving;
      await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText());
      // The second column goes, and "two" with it.
      const neither = async () => {
        const all = `${await text(page)}\n${await recovered(page)}`;
        return ["one", "ownletters", "Plan", "Test", "Bonn"].filter((word) => !all.includes(word));
      };
      const until = performance.now() + 3_000;
      let now = await neither();
      while (now.length && performance.now() < until) {
        await page.waitForTimeout(25);
        now = await neither();
      }
      expect({ latency, first, second, neither: now }).toEqual({ latency, first, second, neither: [] });
    }
  });
  for (const lane of await Promise.allSettled(lanes)) if (lane.status === "rejected") throw lane.reason;
}, 60_000);

test("others move a cell and write in it before the letters of the person are there: both stand in it, and nothing is written over", async () => {
  await using note = await open();
  const { page } = note;
  await page.evaluate(() => {
    window.noteHarness.hold(true, { text: true });
    window.noteHarness.delay(1_500);
  });
  await cell(page, 1, 1).click();
  await page.keyboard.type("ab");
  await page.evaluate(async () => {
    const { hold, peerTable, peerType } = window.noteHarness;
    await peerTable("moveColLeft", 1, 0);
    peerType("Ann", "x");
    peerType("Bonn", "y");
    hold(false);
  });
  const rows = changed(left(start, 1), (rows) => {
    rows[1]![0] = "abx";
    rows[2]![3] = "Bonny";
  });
  await ends(page, { rows, back: "" });
  await page.waitForFunction(() => window.noteHarness.sent());
  await page.keyboard.type("c");
  rows[1]![0] = "abcx";
  await ends(page, { rows, back: "" });
}, 60_000);

test("a paste and letters on their way while the column moves: both keep their cell, and nobody loses one", async () => {
  for (const html of [false, true]) {
    await using note = await open();
    const { page } = note;
    await page.evaluate(() => window.noteHarness.delay(120));
    await cell(page, 2, 1).click();
    await paste(page, [["pasted", "9"]], html);
    await cell(page, 1, 1).click();
    const moving = page.evaluate(() => window.noteHarness.peerTable("moveColLeft", 1, 0));
    for (const letter of "cdefghij") await page.keyboard.type(letter, { delay: 25 });
    await moving;
    await ends(page, {
      rows: changed(left(start, 1), (rows) => {
        rows[1]![0] = "cdefghij";
        rows[2]![0] = "pasted";
        rows[2]![2] = "9";
      }),
      back: "",
    });
  }
}, 60_000);

test("many letters on their way in a table at the end of the note, while others move the column: the caret stays in the note", async () => {
  for (const times of [1, 2, 3]) {
    await using note = await open();
    const { page } = note;
    await cell(page, 3, 3).click();
    await page.keyboard.type("ab");
    await page.evaluate(async (times) => {
      window.noteHarness.hold(true, { text: true });
      for (const [action, column] of [
        ["moveColLeft", 3],
        ["moveColRight", 2],
        ["moveColLeft", 3],
      ].slice(0, times) as ["moveColLeft", number][])
        await window.noteHarness.peerTable(action, column, 0);
    }, times);
    await page.keyboard.type("cdefghijklmnopqrstuvwxyz");
    await page.evaluate(() => window.noteHarness.hold(false));
    await page.keyboard.type("0123");
    const rows = changed(start, (rows) => (rows[3]![3] = "abcdefghijklmnopqrstuvwxyz0123"));
    await ends(page, { rows: times % 2 ? left(rows, 3) : rows, back: "" });
  }
}, 60_000);

test("a paste over cells that the person just wrote in, while others move columns and a row: no part of it stays with another cell", async () => {
  const lanes = [0, 1, 2, 3].map(async (lane) => {
    for (let round = lane; round < 20; round += 4) {
      await using note = await open();
      const { page } = note;
      await page.evaluate(() => window.noteHarness.delay(120));
      await cell(page, 0, 0).click();
      await page.keyboard.type("first");
      await page.keyboard.press("Tab");
      await page.keyboard.type("second");
      await cell(page, 1, 1).click();
      await page.keyboard.type("third");
      await cell(page, 0, 0).click();
      await paste(
        page,
        [
          ["p1", "p2"],
          ["p3", "p4"],
        ],
        round % 2 === 0,
      );
      await cell(page, 1, 2).click();
      const moving = page.evaluate(async (wait) => {
        await new Promise((resolve) => setTimeout(resolve, wait));
        const { peerTable } = window.noteHarness;
        await peerTable("moveColRight", 1, 0);
        await peerTable("moveColLeft", 2, 0);
        await peerTable("moveColRight", 1, 0);
        await peerTable("moveRowUp", 0, 3);
      }, round * 15);
      await page.keyboard.type("own", { delay: 15 });
      await moving;
      await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText());
      const known = new Set([...start.flat(), "first", "second", "third", "p1", "p2", "p3", "p4", "own", ""]);
      const wrong = async () => {
        const [cells, back] = [read(await text(page)).flat(), await recovered(page)];
        const strange = cells.filter((cell) => !known.has(cell));
        const missing = ["p1", "p2", "p3", "p4", "own"].filter((word) => !cells.includes(word) && !back.includes(word));
        return strange.length || missing.length ? { round, strange, missing, cells, back } : null;
      };
      const until = performance.now() + 4_000;
      let now = await wrong();
      while (now && performance.now() < until) {
        await page.waitForTimeout(50);
        now = await wrong();
      }
      expect(now).toBeNull();
    }
  });
  for (const lane of await Promise.allSettled(lanes)) if (lane.status === "rejected") throw lane.reason;
}, 60_000);

for (const html of [false, true])
  for (const opened of [false, true])
    test(`typing goes on after a paste of cells that waits too long, as ${html ? "HTML" : "text"} over ${opened ? "an open" : "a chosen"} cell`, async () => {
      for (const later of ["late", "never"] as const) {
        await using note = await open(start, later);
        const { page } = note;
        await cell(page, 1, 1).click();
        if (opened) await page.keyboard.press("F2");
        await paste(page, [["one", "two"]], html);
        await page.keyboard.type("ab");
        note.bring();
        if (later === "late") await page.locator("textarea.k2b-ste-recovery").waitFor();
        await page.keyboard.type("cd");
        await page.waitForTimeout(100);
        await page.keyboard.type("ef");
        await ends(page, { rows: changed(start, (rows) => (rows[1]![1] = `${opened ? "Ann" : ""}abcdef`)), back: "one\ttwo" });
      }
    }, 60_000);

test("the editor becomes read-only while text waits for a move: the person gets it back", async () => {
  await using note = await open();
  const { page } = note;
  await page.evaluate(() => window.noteHarness.delay(250));
  await cell(page, 1, 1).click();
  await page.keyboard.press("Alt+ArrowDown");
  await page.keyboard.type("xyz");
  await page.keyboard.press("Tab");
  await page.waitForTimeout(100);
  await page.evaluate(() => window.noteHarness.setReadOnly(true));
  const [title, plan, build, last] = start;
  await ends(page, { rows: [title!, build!, plan!, last!], back: "xyz" });
}, 60_000);

test("the cell is gone and the person types on, with a break: all of it comes back, one after the other", async () => {
  await using note = await open();
  const { page } = note;
  await cell(page, 1, 1).click();
  await page.keyboard.type("ab");
  await page.evaluate(() => window.noteHarness.peerTable("deleteRow", 0, 1));
  await page.keyboard.type("cd");
  await page.locator("textarea.k2b-ste-recovery").waitFor();
  await page.keyboard.type("ef");
  await ends(page, { rows: start.filter((_, r) => r !== 1), back: "abcd\n\nef" });
  await cell(page, 1, 1).click();
  await page.keyboard.type("gh");
  await ends(page, {
    rows: changed(start, (rows) => rows.splice(1, 1)).map((row, r) => (r === 1 ? ["Build", "gh", "3", "Bonn"] : row)),
    back: "abcd\n\nef",
  });
}, 60_000);

test("the text of a cell comes back, and Tab goes on where it was deleted: the next word goes into a cell, into the note without a table, and comes back too if nothing tells where the cell is", async () => {
  const ways: Act[][] = [
    [["deleteRow", 0, 1]],
    [["deleteCol", 1, 0]],
    [
      ["deleteCol", 0, 1],
      ["moveRowDown", 0, 1],
    ],
  ];
  for (const acts of [...ways, []]) {
    await using note = await open();
    const { page } = note;
    await cell(page, 1, 1).click();
    await page.keyboard.type("ab");
    await page.evaluate(async (acts) => {
      const { hold, peerTable } = window.noteHarness;
      hold(true, { text: true });
      if (!acts.length) await peerTable("deleteTable", 0, 1);
      for (const act of acts) await peerTable(...act);
    }, acts);
    await page.keyboard.type("cd");
    await page.evaluate(() => window.noteHarness.hold(false, { once: true }));
    await page.locator("textarea.k2b-ste-recovery").waitFor();
    await page.keyboard.press("Tab");
    await page.keyboard.type("next");
    await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText());
    // The row moved as well, in the same change.
    const lost = acts.length > 1;
    if (lost) await page.waitForFunction(() => [...document.querySelectorAll("textarea")].some(({ value }) => value.includes("next")));
    const now = await text(page);
    expect({
      acts,
      back: (await recovered(page)).replace(/\s+/g, " "),
      found: acts.length ? read(now).flat().includes("next") : now.includes("next"),
    }).toEqual({ acts, back: lost ? "abcd next" : "abcd", found: !lost });
  }
}, 60_000);

test("somebody deletes the table of a cell, and another table stands below: the letters come back, the next key leads into the note, and the other table stays", async () => {
  const other = "| One | Two |\n| --- | --- |\n| red | blue |\n| sun | moon |";
  const rows = read(other);
  for (const later of ["there", "never"] as const)
    for (const typed of ["ab", ""])
      for (const key of later === "there" ? ["Tab", "Enter", "ArrowDown"] : [""]) {
        await using note = await open(start, later);
        const { page } = note;
        await page.evaluate((other) => window.noteHarness.peerType("After", `\n\n${other}\n\nEnd`), other);
        await page.waitForFunction(() => window.noteHarness.text().endsWith("End"));
        await cell(page, 1, 1).first().click();
        await page.keyboard.type(typed);
        await page.waitForFunction(() => window.noteHarness.sent());
        await page.evaluate(() => window.noteHarness.peerTable("deleteTable", 0, 1));
        await page.keyboard.type("cd");
        await ends(page, { rows, back: `${typed}cd` });
        if (!key) continue;
        await page.keyboard.press(key);
        await page.keyboard.type("next");
        await ends(page, { rows, back: `${typed}cd` });
        expect(await text(page)).toContain("next");
      }
}, 120_000);

test("somebody deletes the table above while a person types in the one below: every letter stays in its cell", async () => {
  for (const typed of ["ab", ""]) {
    await using note = await open();
    const { page } = note;
    await page.evaluate(() => window.noteHarness.peerType("After", "\n\n| One | Two |\n| --- | --- |\n| red | blue |\n\nEnd"));
    await page.waitForFunction(() => window.noteHarness.text().endsWith("End"));
    await page.locator(".k2b-ste-table").nth(1).locator('.k2b-ste-cell[data-r="1"][data-c="1"]').click();
    await page.keyboard.type(typed);
    await page.evaluate(() => window.noteHarness.peerTable("deleteTable", 0, 1));
    await page.keyboard.type("cd");
    await ends(page, {
      rows: [
        ["One", "Two"],
        ["red", `${typed}cd`],
      ],
      back: "",
    });
  }
}, 60_000);

test("somebody deletes the row of a cell, and Enter goes on one row below its place: no title changes", async () => {
  await using note = await open();
  const { page } = note;
  await cell(page, 1, 1).click();
  await page.keyboard.type("ab");
  await page.waitForFunction(() => window.noteHarness.sent());
  await page.evaluate(() => window.noteHarness.peerTable("deleteRow", 0, 1));
  await page.keyboard.type("cd");
  await page.keyboard.press("Enter");
  await page.keyboard.type("next");
  await ends(page, {
    rows: changed(start, (rows) => {
      rows.splice(1, 1);
      rows[2]![1] = "next";
    }),
    back: "abcd",
  });
}, 60_000);

test("the cell is gone and then the whole table, and the person types on: all of it comes back", async () => {
  await using note = await open();
  const { page } = note;
  await cell(page, 1, 1).click();
  await page.keyboard.type("ab");
  await page.evaluate(() => window.noteHarness.peerTable("deleteRow", 0, 1));
  await page.keyboard.type("cd");
  await page.locator("textarea.k2b-ste-recovery").waitFor();
  await page.keyboard.type("ef");
  await page.evaluate(() => window.noteHarness.peerTable("deleteTable", 0, 1));
  await page.keyboard.type("gh");
  await ends(page, { rows: [], back: "abcd\n\nefgh" });
}, 60_000);

/** Another table below, whose words nobody touches. */
const other = [
  ["Color", "Count", "Size"],
  ["Red", "12", "7"],
  ["Blue", "14", "9"],
];
const addTable = async (page: Page, rows: Rows) => {
  await page.evaluate((table) => window.noteHarness.peerType("After", `\n\n${table}\n\nEnd`), note(rows).split("\n\n")[1]!);
  await page.waitForFunction(() => window.noteHarness.text().endsWith("End"));
};
const openTwo = async (rows = start, delay = 0) => {
  const opened = await open(rows);
  const { page } = opened;
  await addTable(page, other);
  await page.evaluate((delay) => window.noteHarness.delay(delay), delay);
  return opened;
};
/** Several notes at once. Each one has its own delays, so they do not wait for each other. */
const sideBySide = async <T>(items: readonly T[], run: (item: T) => Promise<void>) => {
  const queue = [...items];
  const lane = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item);
  };
  // All of them end before the test does, so that nothing of it runs into the next one.
  const failed = (await Promise.allSettled([lane(), lane(), lane(), lane()])).find((ended) => ended.status === "rejected");
  if (failed) throw failed.reason;
};

test("somebody else moves the row twice in quick succession while the person types: the letters stay in their order", async () => {
  const rows = [...start, ["Pack", "Dora", "5", "Rom"]];
  const word = "ABCDEFGHIJKL";
  const items = [20, 66].flatMap((wait) => [0, 30, 60].map((pause) => ({ wait, pause })));
  await sideBySide(items, async ({ wait, pause }) => {
    await using note = await openTwo(rows, 120);
    const { page } = note;
    await cell(page, 1, 1).first().click();
    const moves = (async () => {
      await page.waitForTimeout(wait);
      await page.evaluate(async (pause) => {
        const waits = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
        // The server refuses a move while letters stand beside the table, and the other person tries again.
        const move = async (row: number) => {
          while (
            !(await window.noteHarness.peerTable("moveRowDown", 0, row).then(
              () => true,
              () => false,
            ))
          )
            await waits(10);
        };
        await move(1);
        await waits(pause);
        await move(2);
      }, pause);
    })();
    await Promise.all([page.keyboard.type(word, { delay: 25 }), moves]);
    const now = await endsWith(page, word);
    const [title, plan, build, last, pack] = rows;
    const moved = [title!, build!, last!, plan!, pack!];
    const wanted = now.back ? moved : changed(moved, (rows) => (rows[3]![1] = word));
    expect({ wait, pause, ...now }).toEqual({ wait, pause, rows: [...wanted, ...other], back: now.back ? word : "" });
  });
}, 120_000);

/** Each of these words stands in exactly one cell, or came back in one piece. The words of `rest` are all still there. */
const wordsStay = async (page: Page, words: readonly string[], rest: readonly string[], about: object) => {
  await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText());
  // Text whose cell is gone comes back once the person stopped for a moment.
  const until = performance.now() + 4_000;
  for (;;) {
    const now = { rows: read(await text(page)), back: await recovered(page) };
    const cells = now.rows.flat();
    const back = now.back.replace(/\s/g, "");
    const missing = [
      ...words.filter((word) => !back.includes(word) && cells.filter((cell) => cell === word).length !== 1),
      ...rest.filter((word) => !back.includes(word) && !cells.includes(word)),
      // A part of a word. Only when the word came back, letters that the server copied before can still be there.
      ...(back ? [] : cells.filter((cell) => cell && ![...words, ...rest, ...start.flat()].includes(cell))),
    ];
    if (!missing.length) return;
    if (performance.now() > until) expect({ ...about, missing, ...now }).toEqual({ ...about, missing: [], ...now });
    await page.waitForTimeout(25);
  }
};

test("somebody else moves the row while the person types and goes on in the next cell or in another table: no text goes into another cell", async () => {
  const ways = ["other table", "Tab before", "Tab after"] as const;
  const items = ways.flatMap((way) => [10, 45, 100, 190].map((wait) => ({ way, wait })));
  await sideBySide(items, async ({ way, wait }) => {
    await using note = await openTwo(start, way === "Tab after" ? 250 : 60);
    const { page } = note;
    const moves = async (...rows: number[]) => {
      await page.waitForTimeout(wait);
      for (const row of rows) await page.evaluate((row) => window.noteHarness.peerTable("moveRowDown", 0, row).catch(() => {}), row);
    };
    const rest = [...start, ...other].flat();
    const stay = (words: string[], replaced: string[]) =>
      wordsStay(
        page,
        words,
        rest.filter((word) => !replaced.includes(word)),
        { way, wait },
      );
    await cell(page, 1, way === "other table" ? 1 : 2)
      .first()
      .click();
    if (way === "other table") {
      await page.keyboard.type("AB", { delay: 10 });
      await Promise.all([page.keyboard.type("C"), moves(1)]);
      await cell(page, 1, 1).last().click();
      await page.keyboard.type("uvwxyz", { delay: 60 });
      await stay(["ABC", "uvwxyz"], ["Ann", "12"]);
    } else if (way === "Tab before") {
      await page.keyboard.type("AB", { delay: 10 });
      await page.keyboard.press("Tab");
      await page.keyboard.type("C", { delay: 60 });
      await Promise.all([page.keyboard.type("DEFGHIJK", { delay: 10 }), moves(1)]);
      await stay(["AB", "CDEFGHIJK"], ["2", "Ulm"]);
    } else {
      await page.keyboard.type("AB", { delay: 10 });
      await Promise.all([page.keyboard.type("CDEFGHIJK", { delay: 25 }), moves(1, 2)]);
      await page.keyboard.press("Tab");
      await page.keyboard.type("xy", { delay: 25 });
      await stay(["ABCDEFGHIJK", "xy"], ["2", "Ulm"]);
    }
  });
}, 120_000);

test("somebody else moves the cell of a word, and the person takes the next word back: the first one stays in one piece", async () => {
  // In a row that moves, Tab would lead to a cell that the server writes anew as well. No undo can find what that one held.
  const ways = [
    { move: "moveColLeft", way: "Tab" },
    { move: "moveColLeft", way: "click" },
    { move: "moveRowDown", way: "click" },
  ] as const;
  const items = ways.flatMap((way) => [0, 60, 200].map((wait) => ({ ...way, wait })));
  await sideBySide(items, async ({ move, way, wait }) => {
    await using note = await openTwo(start, 250);
    const { page } = note;
    await cell(page, 1, 1).first().click();
    await page.keyboard.type("ABCD", { delay: 60 });
    const moving = page.evaluate(([move, column, row]) => window.noteHarness.peerTable(move, column, row), [
      move,
      ...(move === "moveColLeft" ? [1, 0] : [0, 1]),
    ] as [typeof move, number, number]);
    await page.keyboard.type("EFG");
    await page.waitForTimeout(wait);
    if (way === "Tab") await page.keyboard.press("Tab");
    else await cell(page, 3, 3).first().click();
    await page.keyboard.type("pqrs", { delay: 60 });
    await moving;
    // Both the move and the letters behind it are there now.
    await page.waitForTimeout(700);
    await page.keyboard.press("ControlOrMeta+z");
    const rest = [...start, ...other].flat();
    await wordsStay(
      page,
      ["ABCDEFG"],
      // The cell beside the word, whose text the second word replaced before the undo brought it back.
      rest.filter((word) => word !== "Ann"),
      { move, way, wait },
    );
  });
}, 120_000);

test("letters wait in the field for an own move, and somebody else adds one to that cell: it stays, and the word is there or comes back", async () => {
  const items = ["Tab", "stay"].flatMap((way) => [0, 10, 20, 30, 45, 60].map((wait) => ({ way, wait })));
  let crossed = 0;
  await sideBySide(items, async ({ way, wait }) => {
    await using note = await openTwo(start, 60);
    const { page } = note;
    await cell(page, 2, 2).first().click();
    // The move waits until the server has this letter.
    await page.keyboard.type("7");
    await page.keyboard.press("Alt+ArrowUp");
    await page.keyboard.type("8");
    await page.keyboard.press("Tab");
    await page.keyboard.type("ABCD");
    await page.waitForTimeout(wait);
    // On a slow machine the word can be there already, and then nothing crosses.
    const writes = await page.evaluate(() => {
      if (!window.noteHarness.peerText().includes("Bonn")) return false;
      window.noteHarness.peerType("Bonn", "Z");
      return true;
    });
    if (!writes) return;
    crossed++;
    if (way === "Tab") {
      // The letter is there, and the row has not moved yet.
      await page.waitForFunction(() => window.noteHarness.text().includes("Z"));
      await page.keyboard.press("Tab");
    }
    await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText());
    await page.waitForTimeout(1_200);
    const now = { text: await text(page), back: (await recovered(page)).replace(/\s/g, "") };
    const word = `${now.back} ${now.text}`.replaceAll("Z", "").includes("ABCD");
    expect({ way, wait, ...now, letter: now.text.includes("Z"), word }).toMatchObject({ letter: true, word: true });
  });
  expect(crossed).toBeGreaterThan(5);
}, 60_000);

// Nothing stands beside the cell, above it and below it, so a word there replaces nothing.
const apart = [
  ["Task", "Left", "Owner", "Right", "Space", "Site"],
  ["Draft", "d1", "", "d3", "d4", "Ulm"],
  ["Plan", "", "Ann", "", "", "Bonn"],
  ["Build", "b1", "", "b3", "b4", "Kiel"],
  ["Test", "t1", "", "t3", "t4", "Rom"],
  ["Pack", "p1", "Dora", "p3", "p4", "Graz"],
];
const steps = {
  Tab: [0, 1],
  "Shift+Tab": [0, -1],
  Enter: [1, 0],
  ArrowDown: [1, 0],
  ArrowUp: [-1, 0],
  ArrowRight: [0, 1],
  ArrowLeft: [0, -1],
} as const;

test("the text of a cell comes back after an own move, and the next key goes on from that cell in its new place: every other cell keeps its value", async () => {
  const items = Object.entries(steps).flatMap(([key, by]) => ["row", "column"].map((moves) => ({ key, by, moves, then: "" })));
  // When no cell is chosen any more, somebody else moves the row on, or the person takes their own move back.
  items.push({ key: "Tab", by: steps.Tab, moves: "row", then: "again" });
  for (const moves of ["row", "column"]) items.push({ key: "Tab", by: steps.Tab, moves, then: "undo" });
  await sideBySide(items, async ({ key, by, moves, then }) => {
    await using note = await openTwo(apart, 300);
    const { page } = note;
    await cell(page, 2, 2).first().click();
    await page.keyboard.type("A");
    await page.keyboard.press(moves === "row" ? "Alt+ArrowDown" : "Alt+ArrowRight");
    await page.keyboard.type("BCDEFG");
    // The move is on its way then, and this letter still comes first. Any earlier, the editor would not move the cell at all.
    await page.evaluate(async () => {
      while (!window.noteHarness.posts()) await new Promise((resolve) => setTimeout(resolve, 5));
      window.noteHarness.peerType("| A", "Z");
    });
    await page.locator("textarea.k2b-ste-recovery").waitFor();
    let wanted = changed(apart, (rows) => {
      rows[2]![2] = "AZ";
      if (moves === "row") rows.splice(2, 2, rows[3]!, rows[2]!);
    });
    if (moves === "column") wanted = left(wanted, 3);
    if (then === "undo") {
      await page.keyboard.press("ControlOrMeta+z");
      wanted = changed(apart, (rows) => {
        rows[2]![2] = "AZ";
      });
      await ends(page, { rows: [...wanted, ...other], back: "BCDEFG" });
    }
    if (then === "again") {
      await page.evaluate(() => window.noteHarness.peerTable("moveRowDown", 0, 3));
      await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText());
      wanted = changed(wanted, (rows) => rows.splice(3, 2, rows[4]!, rows[3]!));
    }
    const r = wanted.findIndex((row) => row.includes("AZ"));
    const c = wanted[r]!.indexOf("AZ") + by[1];
    expect(wanted[r + by[0]]![c]).toBe("");
    wanted[r + by[0]]![c] = "xy";
    await page.keyboard.press(key);
    await page.keyboard.type("xy");
    await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText());
    const now = { rows: read(await text(page)), back: await recovered(page) };
    expect({ key, moves, then, ...now }).toEqual({ key, moves, then, rows: [...wanted, ...other], back: "BCDEFG" });
  });
}, 90_000);

test("the person takes back a column that they wrote as Markdown: the next key goes on from where its cell was", async () => {
  const before = [
    ["Item", "Note"],
    ["Pen", ""],
    ["Paper", ""],
  ];
  const source = ["| Item | Note | Price |", "| --- | --- | --- |", "| Pen |  | 3 |", "| Paper |  | 4 |"].join("\n");
  const items = ["Tab", "Enter", "ArrowLeft", "ArrowUp"].flatMap((key) => ["keys", "menu"].map((by) => ({ key, by })));
  const ended: object[] = [];
  await sideBySide(items, async ({ key, by }) => {
    await using note = await openTwo(before, 60);
    const { page } = note;
    await cell(page, 2, 0).first().click();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Edit as Markdown", exact: true }).click();
    const draft = page.locator(".k2b-ste-table-source .cm-content");
    await draft.fill(source);
    await page.getByRole("button", { name: "Show as table", exact: true }).click();
    await draft.waitFor({ state: "detached" });
    if (by === "keys") await page.keyboard.press("ControlOrMeta+z");
    else {
      await page.getByRole("button", { name: /^Text style/ }).click();
      await page.getByRole("menuitem", { name: /^Undo/ }).click();
    }
    await page.waitForFunction(() => window.noteHarness.sent() && !window.noteHarness.text().includes("Price"));
    await page.keyboard.press(key);
    await page.keyboard.type("xy");
    ended.push({ key, by, ...(await endsWith(page, "xy")) });
  });
  // Its column was the last one, so what stands there now is the empty cell beside it.
  const rows = [...changed(before, (rows) => (rows[2]![1] = "xy")), ...other];
  expect(ended).toHaveLength(items.length);
  for (const end of ended) expect(end).toEqual({ ...end, rows, back: "" });
}, 60_000);

test("an own undo is on its way for two seconds, and somebody else moves the row of the cell: the next word goes beside the cell or comes back, and every other cell keeps its value", async () => {
  const keys = ["Tab", "Enter", "ArrowDown"] as const;
  const items = keys.flatMap((key) => [true, false].map((found) => ({ key, found })));
  await sideBySide(items, async ({ key, found }) => {
    await using note = await openTwo(apart, 1_000);
    const { page } = note;
    // The own step is in the other table, so nothing that somebody else does stands in the way of its undo.
    const before = await text(page);
    await cell(page, 1, 1).last().click();
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForFunction((before) => window.noteHarness.sent() && window.noteHarness.text() !== before, before);
    await cell(page, 2, 2).first().click();
    await page.keyboard.press("ControlOrMeta+z");
    await page.evaluate(async (found) => {
      const { hold, peerTable } = window.noteHarness;
      hold(true, { text: true });
      // With a column deleted in the same change, nothing tells where the row is.
      if (!found) await peerTable("deleteCol", 0, 2);
      await peerTable("moveRowDown", 0, 2);
      hold(false, { once: true });
    }, found);
    // The undo is still on its way.
    expect(await page.evaluate(() => window.noteHarness.sent())).toBe(false);
    await page.keyboard.press(key);
    await page.keyboard.type("next");
    const sent = () => page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText());
    await sent();
    let wanted = changed(apart, (rows) => rows.splice(2, 2, rows[3]!, rows[2]!));
    // The cell is still chosen, and Enter opens it.
    if (found && key === "Enter") wanted[3]![2] = "Annnext";
    else if (found) wanted[3 + steps[key][0]]![2 + steps[key][1]] = "next";
    else {
      wanted = wanted.map((row) => row.slice(1));
      // The undo that came in between does not make the place known.
      await page.keyboard.press(key);
      await page.keyboard.type("more");
      await page.waitForFunction(() =>
        [window.noteHarness.text(), ...[...document.querySelectorAll("textarea")].map(({ value }) => value)].some((text) =>
          text.includes("more"),
        ),
      );
      await sent();
    }
    const now = { rows: read(await text(page)), back: (await recovered(page)).replace(/\s+/g, " ") };
    expect({ key, found, ...now }).toEqual({ key, found, rows: [...wanted, ...other], back: found ? "" : "next more" });
  });
}, 90_000);

test("the server needs two seconds, and the person goes on with Enter, or takes a word back and clicks on another cell: every word stays", async () => {
  const items = [false, true].flatMap((moved) =>
    [false, true].flatMap((undo) => [1, 2].map((tables) => ({ moved, undo, tables, wait: undo ? 150 : 45 }))),
  );
  await sideBySide(items, async (item) => {
    const { moved, undo, tables, wait } = item;
    await using note = tables > 1 ? await openTwo() : await open();
    const { page } = note;
    await page.evaluate(() => window.noteHarness.delay(1_000));
    await cell(page, 1, 3).first().click();
    const moving = moved && page.evaluate(() => window.noteHarness.peerTable("moveRowDown", 0, 1).catch(() => {}));
    await page.waitForTimeout(wait);
    await page.keyboard.type("ABCDEF", { delay: 10 });
    await page.keyboard.press("Enter");
    await page.keyboard.type("pqrs", { delay: 25 });
    if (undo) {
      await page.keyboard.press("ControlOrMeta+z");
      await page.waitForTimeout(100);
      await cell(page, 3, 1).first().click();
      await page.keyboard.type("uvw", { delay: 25 });
    }
    await moving;
    const rest = [...start, ...(tables > 1 ? other : [])].flat();
    // Enter leads to the cell below, and a row that moves meanwhile decides which one that is.
    const replaced = ["Ulm", "Bonn", "Kiel", ...(undo ? ["Ben", "Cleo"] : [])];
    await wordsStay(
      page,
      ["ABCDEF", undo ? "uvw" : "pqrs"],
      rest.filter((word) => !replaced.includes(word)),
      item,
    );
  });
}, 120_000);

/** What a person does last in a cell before somebody else takes it away, and the rows after that. */
const ownSteps: Record<string, { run: (page: Page) => Promise<void>; rows?: Rows }> = {
  undo: {
    run: async (page) => {
      await page.keyboard.type("Zoe");
      await page.keyboard.press("ControlOrMeta+z");
      await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text().includes("| Ann |"));
    },
  },
  "a new column": {
    run: async (page) => {
      await page.keyboard.press("Shift+F10");
      await page.getByRole("menuitem", { name: "Insert column left", exact: true }).click();
      await page.waitForFunction(() => window.noteHarness.sent() && /Task \|\s*\| Owner/.test(window.noteHarness.text()));
      await page.waitForFunction(() => document.querySelector<HTMLElement>(".k2b-ste-table")?.dataset.activeC === "1");
    },
    rows: start.map((row) => row.toSpliced(1, 0, "")),
  },
  "a paste with a new column": {
    run: async (page) => {
      await paste(page, [["Eva", "5", "Rom", "yes"]], false);
      await page.waitForFunction(() => window.noteHarness.sent() && /\|\s*yes\s*\|/.test(window.noteHarness.text()));
    },
    rows: start.map((row, r) => (r === 1 ? ["Plan", "Eva", "5", "Rom", "yes"] : [...row, ""])),
  },
};
test("after an own undo, a new column or a paste, somebody else takes the cell away: the next word comes back and never goes into another cell", async () => {
  const items = Object.keys(ownSteps).flatMap((step) =>
    (["deleteTable", "deleteRow", "deleteCol"] as const).flatMap((act) => [300, 1500].map((wait) => ({ step, act, wait }))),
  );
  await sideBySide(items, async ({ step, act, wait }) => {
    await using note = await openTwo();
    const { page } = note;
    const { run, rows = start } = ownSteps[step]!;
    await cell(page, 1, 1).first().click();
    await run(page);
    // The moment at which the other person comes is what this is about.
    await page.waitForTimeout(wait);
    await page.evaluate((act) => window.noteHarness.peerTable(act, act === "deleteCol" ? 1 : 0, act === "deleteCol" ? 0 : 1), act);
    await page.keyboard.type("word");
    const rest = {
      deleteTable: [],
      deleteRow: rows.filter((_, r) => r !== 1),
      deleteCol: rows.map((row) => row.filter((_, column) => column !== 1)),
    }[act];
    await ends(page, { rows: [...rest, ...other], back: "word" });
  });
}, 120_000);

test("somebody deletes one of two columns or rows that read the same: the next word never goes into the other one", async () => {
  const columns = start.map((row) => [row[0]!, "", "", ...row.slice(1)]);
  const twice = start.toSpliced(1, 0, start[1]!);
  const items = [
    { rows: columns, act: "deleteCol", at: [1, 0], rest: columns.map((row) => row.toSpliced(1, 1)), back: "word" },
    // The cell of the person stays, and so does the word.
    {
      rows: columns,
      act: "deleteCol",
      at: [2, 0],
      rest: changed(start, (rows) => rows.forEach((row, r) => row.splice(1, 0, r === 1 ? "word" : ""))),
      back: "",
    },
    { rows: twice, act: "deleteRow", at: [0, 1], rest: start, back: "word" },
  ] as const;
  await sideBySide(items, async ({ rows, act, at, rest, back }) => {
    await using note = await openTwo(rows);
    const { page } = note;
    await cell(page, 1, 1).first().click();
    await page.evaluate(([act, column, row]) => window.noteHarness.peerTable(act, column, row), [act, ...at] as const);
    await page.keyboard.type("word");
    await ends(page, { rows: [...rest, ...other], back });
  });
}, 60_000);

test("somebody deletes the row of a cell while its menu is open: the next word comes back, and an arrow key goes on beside its place", async () => {
  await using note = await openTwo();
  const { page } = note;
  await cell(page, 2, 1).first().click();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menu").first().waitFor();
  await page.evaluate(() => window.noteHarness.peerTable("deleteRow", 0, 2));
  await page.waitForFunction(() => !window.noteHarness.text().includes("Build"));
  await page.keyboard.press("Escape");
  await page.getByRole("menu").first().waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.matches(".k2b-ste-field"));
  await page.keyboard.type("word");
  const rows = start.filter((_, r) => r !== 2);
  await ends(page, { rows: [...rows, ...other], back: "word" });
  await page.keyboard.press("ArrowDown");
  await page.keyboard.type("next");
  await ends(page, { rows: [...changed(rows, (rows) => (rows[2]![1] = "next")), ...other], back: "word" });
}, 60_000);

test("a paste adds a column, and the person goes on to another cell before the server answers: the paste and the next word stay where they belong", async () => {
  const small = start.map((row) => row.slice(0, 3));
  const items = [0, 50, 150, 400].flatMap((delay) => ["Tab", "click", "stay"].map((way) => ({ delay, way })));
  await sideBySide(items, async ({ delay, way }) => {
    await using note = await openTwo(small, delay);
    const { page } = note;
    await cell(page, 1, 2).first().click();
    await paste(page, [["8", "Done"]], false);
    const rows = small.map((row, r) => (r === 1 ? ["Plan", "Ann", "8", "Done"] : [...row, ""]));
    if (way === "stay") {
      // Without going on, the paste keeps its cells, and the word comes back.
      await page.keyboard.type("wording", { delay: 40 });
      const now = await endsWith(page, "wording");
      if (now.back) expect({ delay, way, ...now }).toEqual({ delay, way, rows: [...rows, ...other], back: "wording" });
      else
        expect({ delay, way, ...now }).toEqual({
          delay,
          way,
          rows: [...changed(rows, (rows) => (rows[1]![2] = "wording")), ...other],
          back: "",
        });
      return;
    }
    if (way === "Tab") await page.keyboard.press("Tab");
    else await cell(page, 3, 0).first().click();
    await page.keyboard.type("wording", { delay: 40 });
    const [r, c] = way === "Tab" ? [2, 0] : [3, 0];
    const now = await endsWith(page, "wording");
    expect({ delay, way, ...now }).toEqual({
      delay,
      way,
      rows: [...changed(rows, (rows) => (rows[r]![c] = "wording")), ...other],
      back: "",
    });
  });
}, 120_000);

test("another person moves the column of a cell that was just left, and the later part of the editor is late or missing: its text goes along", async () => {
  for (const later of ["late", "never"] as const) {
    await using note = await open(start, later);
    const { page } = note;
    await cell(page, 1, 1).click();
    await page.keyboard.type("ab");
    await page.evaluate(async () => {
      window.noteHarness.hold(true, { text: true });
      await window.noteHarness.peerTable("moveColLeft", 1, 0);
    });
    await page.keyboard.type("cd");
    await page.keyboard.press("Tab");
    await page.evaluate(() => window.noteHarness.hold(false));
    const rows = changed(left(start, 1), (rows) => (rows[1]![0] = "abcd"));
    await ends(page, { rows, back: "" });
    note.bring();
    // Once the server has everything, a move takes the whole cell along, and there is nothing to give back.
    await page.waitForFunction(() => window.noteHarness.sent());
    await cell(page, 3, 2).click();
    await page.keyboard.type("ef");
    await page.keyboard.press("Tab");
    await page.waitForFunction(() => window.noteHarness.sent());
    await page.evaluate(() => window.noteHarness.peerTable("moveColRight", 2, 0));
    await page.waitForFunction(() => window.noteHarness.text() === window.noteHarness.peerText());
    expect(read(await text(page))[3]![3]).toBe("ef");
    expect(await recovered(page)).toBe("");
  }
}, 60_000);

/** Seeded, so a red run can be repeated with its number. */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** What the person wrote in one go, and what stood in the cell then, also if they replaced it: the server can bring that back. `gone`: typed without a cell. `wide`: needs a new column. */
type Word = { letters: string; beside: string; gone?: true; wide?: true };
declare global {
  interface Window {
    words: Word[];
    /** What the person wrote over. */
    replaced: string;
    /** What the second person typed. */
    others: string;
  }
}
/** Every letter in the table is there only once, so each one can be found again. */
const watch = () => {
  window.words = [];
  window.replaced = "";
  window.others = "";
  const raw = (field: HTMLElement, r: number, c: number) =>
    field.parentElement!.querySelector<HTMLElement>(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`)?.dataset.raw ?? "";
  let last: string | undefined;
  document.addEventListener(
    "beforeinput",
    (event) => {
      const field = event.target;
      if (!(field instanceof HTMLElement) || !field.matches(".k2b-ste-field") || !event.data) return;
      const { state } = field.dataset;
      const { activeR, activeC } = field.closest<HTMLElement>(".k2b-ste-table")?.dataset ?? {};
      const now = raw(field, Number(activeR), Number(activeC));
      // Right after an own move the field is empty again, and the next letter replaces the word.
      const fresh = state === "chosen" || (!!state && !field.textContent);
      if (fresh) window.replaced += now;
      const old = window.words.at(-1);
      if (!old || fresh || last !== state) {
        window.words.push({ letters: event.data, beside: now, ...(!state && { gone: true }) });
      } else old.letters += event.data;
      last = state === "chosen" ? "over" : state;
    },
    true,
  );
  document.addEventListener("keydown", ({ key }) => {
    if (["Tab", "Enter", "F2"].includes(key)) last = undefined;
  });
  document.addEventListener("mousedown", () => {
    last = undefined;
  });
  document.addEventListener(
    "paste",
    (event) => {
      last = undefined;
      const field = event.target;
      if (!(field instanceof HTMLElement) || !field.dataset.state) return;
      const width = field.closest(".k2b-ste-table")!.querySelector("tr")!.children.length;
      const { activeR, activeC } = field.closest<HTMLElement>(".k2b-ste-table")?.dataset ?? {};
      event
        .clipboardData!.getData("text/plain")
        .split("\n")
        .forEach((row, r) =>
          row.split("\t").forEach((letters, c) => {
            if (window.words.some((word) => word.letters === letters)) return;
            const now = raw(field, Number(activeR) + r, Number(activeC) + c);
            window.replaced += now;
            window.words.push({ letters, beside: now, ...(Number(activeC) + c >= width && { wide: true }) });
          }),
        );
    },
    true,
  );
};
/** What is wrong now: a letter that is nowhere or twice, one in a cell that is not its own, or another cell that lost its content. */
const wrongs = ([rest, follows]: readonly [rest: string, follows: boolean]) => {
  const { text, taken, peerText } = window.noteHarness;
  const now = text();
  const back = [...document.querySelectorAll<HTMLTextAreaElement>("textarea.k2b-ste-recovery")].map(({ value }) => value).join("\n");
  const field = document.querySelector<HTMLElement>(".cm-editor .k2b-ste-field:focus")?.textContent ?? "";
  const cells = now
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .flatMap((line) => line.split("|").map((cell) => cell.trim()));
  const wrong: string[] = [];
  for (const line of now.split("\n")) if (/^\|.*[^|\s]\s*$/.test(line)) wrong.push(`text behind the last cell: ${line}`);
  /** The letters of a word in the order in which they stand there. */
  const ordered = (letters: string, place: string) => {
    const there = [...place].filter((sign) => letters.includes(sign)).map((sign) => letters.indexOf(sign));
    return there.every((at, index) => !index || there[index - 1]! < at);
  };
  const mayGo = window.replaced + taken();
  const count = (sign: string) => now.split(sign).length - 1;
  for (const { letters, beside, gone, wide } of window.words) {
    // Who opens a cell again writes beside the words that are in it.
    let mine = letters + beside + window.others;
    for (let size = 0; size < mine.length; ) {
      size = mine.length;
      for (const word of window.words)
        if ([...word.beside].some((sign) => mine.includes(sign)) && !mine.includes(word.letters)) mine += word.letters + word.beside;
    }
    for (const sign of letters.replace(/\s/g, "")) {
      if (count(sign) > 1) wrong.push(`${sign} is twice in the note`);
      if (!count(sign) && !back.includes(sign) && !field.includes(sign) && !mayGo.includes(sign) && !wide) wrong.push(`${sign} is lost`);
    }
    const homes = cells.filter((cell) => [...letters].some((sign) => sign.trim() && cell.includes(sign)));
    // Only the later part of the editor can bring letters after a cell that the server wrote anew.
    if (!follows) continue;
    if (gone && homes.length) wrong.push(`${letters} is in a cell again`);
    if (homes.length > 1) wrong.push(`${letters} is in several cells: ${homes}`);
    for (const home of homes) if (!ordered(letters, home)) wrong.push(`${letters} is in another order: ${home}`);
    for (const home of homes) for (const sign of home) if (sign.trim() && !mine.includes(sign)) wrong.push(`${letters} is with ${sign}`);
  }
  for (const sign of rest + window.others) {
    if (count(sign) > 1) wrong.push(`${sign} is twice`);
    // What somebody else wrote in the cell of this person comes back with it.
    if (!count(sign) && !mayGo.includes(sign) && !peerText().includes(sign) && !(window.others.includes(sign) && back.includes(sign)))
      wrong.push(`${sign} of another cell is lost`);
  }
  return wrong;
};

/**
 * `LETTERS_ROUNDS` makes the run longer, for a change of what follows a cell, and `LETTERS_FIRST` begins with another seed.
 * Eight seeds always run. In 34 and 4043, a word that the person replaced comes back in parts after several moves that
 * overlap. In 3008, a pasted text went out of the note and nobody got it back. In 4032, a letter of somebody else was lost,
 * and in 6006 a word beside a column that somebody deleted. Earlier versions failed in the others.
 */
const always = [
  [3008, 5],
  [4032, 6006],
  [34, 3007],
  [4043, 2001],
];
const ROUNDS = Number(process.env.LETTERS_ROUNDS ?? 4);
const STEPS = 25;
const first = Number(process.env.LETTERS_FIRST ?? 0);
test(
  "every letter stays, whatever others do and however long it takes",
  async () => {
    const lanes = [0, 1, 2, 3].map(async (lane) => {
      const seeds = Array.from({ length: ROUNDS }, (_, round) => first + round * 4 + lane);
      for (const seed of [...always[lane]!, ...seeds]) {
        const next = random(seed);
        const pick = <T>(from: readonly T[]) => from[Math.floor(next() * from.length)]!;
        const upTo = (count: number) => Math.floor(next() * count);
        let used = 0;
        /** A sign that nobody wrote before. */
        const sign = () => String.fromCodePoint(0xac00 + used++);
        const signs = (count: number) => Array.from({ length: count }, sign).join("");
        const later = pick(["there", "there", "there", "there", "late", "never"] as const);
        // Some cells are empty, and nothing tells them apart.
        const empty = pick([0, 0, 0.2]);
        const rows = Array.from({ length: 4 }, (_, r) => Array.from({ length: 4 }, () => (r && next() < empty ? "" : signs(1 + upTo(3)))));
        // Half of the new seeds have another table below, in which the person writes as well.
        const two = seed >= first && seed % 2 === 1 && !always.flat().includes(seed);
        const below = Array.from({ length: 3 }, (_, r) => Array.from({ length: 3 }, (_, c) => String.fromCodePoint(0x4e00 + r * 3 + c)));
        const rest = [...rows, ...(two ? below : [])].flat().join("");
        const latency = pick([0, 20, 120]);
        await using note = await open(rows, later, 200 + upTo(1_200));
        const { page } = note;
        if (two) await addTable(page, below);
        const log = [`seed ${seed} later ${later} latency ${latency}`];
        await page.evaluate(watch);
        await page.evaluate((ms) => window.noteHarness.delay(ms), latency);
        const holds = async () => {
          const until = performance.now() + 9_000;
          let wrong = await page.evaluate(wrongs, [rest, later === "there"] as const);
          while (wrong.length && performance.now() < until) {
            await page.waitForTimeout(50);
            wrong = await page.evaluate(wrongs, [rest, later === "there"] as const);
          }
          if (wrong.length)
            throw new Error(
              `${log.join("\n")}\n${wrong.join("\n")}\n${await text(page)}\nback: ${await recovered(page)}\nbegan: ${JSON.stringify(rows)}`,
            );
        };
        const shape = async () => {
          const now = read(await page.evaluate(() => window.noteHarness.peerText().split("\n\n|").slice(0, 2).join("\n\n|")));
          return { height: now.length, width: now[0]?.length ?? 0, now };
        };
        const click = async () => {
          const { height, width } = await shape();
          const [r, c] = [upTo(height), upTo(width - 1)];
          // Somebody else can have taken the cell away just now.
          await cell(page, r, c)
            .first()
            .click({ position: { x: 20, y: 8 }, timeout: 1_000 })
            .catch(() => {});
          return `${r},${c}`;
        };
        const type = async () => {
          const letters = signs(1 + upTo(5));
          const pause = pick([0, 0, 15, 60]);
          for (const letter of letters) {
            await page.keyboard.type(letter);
            if (pause) await page.waitForTimeout(pause);
          }
          return `${letters} ${pause}`;
        };
        const peer = async () => {
          const { height, width } = await shape();
          const kind = pick([
            "moveRowUp",
            "moveRowDown",
            "moveColLeft",
            "moveColRight",
            "moveColLeft",
            "moveColRight",
            "deleteRow",
            "deleteCol",
          ] as const);
          const [r, c] = [1 + upTo(height - 1), upTo(width)];
          const by = /Down|Right/.test(kind) ? 1 : -1;
          if (kind.startsWith("moveRow") && (r + by < 1 || r + by >= height)) return "-";
          if (kind.startsWith("moveCol") && (c + by < 0 || c + by >= width)) return "-";
          if ((kind === "deleteRow" && height < 4) || (kind === "deleteCol" && width < 4)) return "-";
          // Two actions at once can meet in the same row, and the server then refuses the second one.
          await page.evaluate(([kind, c, r]) => window.noteHarness.peerTable(kind, c, r).catch(() => {}), [kind, c, r] as const);
          return `${kind} ${r},${c}`;
        };
        let held = false;
        let readOnly = false;
        await cell(page, 1, 1).first().click();
        for (let step = 0; step < STEPS; step++) {
          const action: string = readOnly
            ? pick(["peer", "write", "wait"])
            : pick([
                ...["click", "click", "type", "type", "type", "type", "type", "Tab", "Enter", "F2", "paste", "paste", "own", "own"],
                ...["peer", "peer", "peer", "peer", "peer at once", "other", "hold", "wait", "read"],
                ...(two ? ["below", "below", "below"] : []),
              ]);
          let what = "";
          if (action === "click") what = await click();
          else if (action === "type") what = await type();
          else if (action === "below") {
            const [r, c] = [upTo(3), upTo(3)];
            await page
              .locator(".k2b-ste-table")
              .last()
              .locator(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`)
              .click({ timeout: 1_000 })
              .catch(() => {});
            what = `${r},${c} ${await type()}`;
          } else if (action === "Tab" || action === "Enter" || action === "F2") await page.keyboard.press(action);
          else if (action === "paste") {
            what = await click();
            const cells = Array.from({ length: 1 + upTo(2) }, () => [signs(2), signs(2)]);
            await paste(page, cells, next() < 0.5);
            what += ` ${JSON.stringify(cells)}`;
            if (next() < 0.5) what += ` ${await click()} ${await type()}`;
          } else if (action === "own") {
            const key = pick(["Alt+ArrowUp", "Alt+ArrowDown", "Alt+ArrowLeft", "Alt+ArrowRight"]);
            await page.keyboard.press(key);
            what = `${key} ${await type()}`;
            if (next() < 0.5) {
              await page.keyboard.press("Tab");
              what += ` Tab ${await type()}`;
            }
          } else if (action === "peer") what = await peer();
          else if (action === "peer at once") {
            // Another person's changes and this person's letters cross.
            const [one, two] = await Promise.all([peer(), type()]);
            what = `${one} ${two}`;
          } else if (action === "other") {
            const { now } = await shape();
            const beside = pick(now.flat().filter(Boolean));
            const letter = sign();
            if (beside)
              await page.evaluate(
                ([beside, letter]) => {
                  if (!window.noteHarness.peerText().includes(beside)) return;
                  window.others += letter;
                  window.noteHarness.peerType(beside, letter);
                },
                [beside, letter] as const,
              );
            what = `${letter} after ${beside}`;
          } else if (action === "hold") {
            const once = next() < 0.6;
            held = !held;
            await page.evaluate(([on, once]) => window.noteHarness.hold(on, { text: true, once }), [held, once] as const);
            what = held ? "on" : once ? "one change" : "several";
          } else if (action === "wait") await page.waitForTimeout(pick([50, 200, 1_100]));
          else {
            readOnly = action === "read";
            await page.evaluate((on) => window.noteHarness.setReadOnly(on), readOnly);
          }
          log.push(`${action} ${what}`);
          if (!readOnly) await holds();
        }
        await page.evaluate(() => {
          window.noteHarness.setReadOnly(false);
          window.noteHarness.hold(false, { once: true });
        });
        log.push("end");
        await page.waitForFunction(
          () => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText(),
          undefined,
          {
            timeout: 10_000,
          },
        );
        await page.waitForTimeout(latency + 50);
        await holds();
      }
    });
    // One that fails leaves no page behind that still works beside the next test.
    const failed = (await Promise.allSettled(lanes)).flatMap((lane) => (lane.status === "rejected" ? [lane.reason] : []));
    if (failed.length) throw new Error(failed.map(String).join("\n\n"));
  },
  60_000 + ROUNDS * 60_000,
);
