import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import type { Browser, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { startNotebookEditorFixture } from "./shared-text-editor.browser-fixture";

const OUT = process.env.REVIEW_OUT!;
const NAME = process.env.REVIEW_NAME!;
mkdirSync(OUT, { recursive: true });
let browser: Browser;
let server: Awaited<ReturnType<typeof startNotebookEditorFixture>>;
beforeAll(async () => {
  server = await startNotebookEditorFixture();
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.stop();
});
type Rows = string[][];
// Every value stands once, so a value that somebody replaces is missed.
const start: Rows = [
  ["Task", "Team", "Left", "Owner", "Right", "Site", "Note"],
  ["Draft", "a1", "a2", "a3", "a4", "a5", "a6"],
  ["Build", "b1", "b2", "b3", "b4", "b5", "b6"],
  ["Plan", "c1", "c2", "Ann", "c4", "c5", "c6"],
  ["Test", "d1", "d2", "d3", "d4", "d5", "d6"],
  ["Pack", "e1", "e2", "e3", "e4", "e5", "e6"],
  ["Ship", "f1", "f2", "f3", "f4", "f5", "f6"],
];
const other: Rows = [
  ["Color", "Count", "Size"],
  ["Sun", "12", "7"],
  ["Moon", "14", "9"],
];
const md = (rows: Rows) => {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(rows[0]!), line(rows[0]!.map(() => "---")), ...rows.slice(1).map(line)].join("\n");
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
type Step = { page: Page; cell: (table: number, r: number, c: number) => Promise<void>; type: (word: string, pause: number) => Promise<void>; peer: (acts: [string, string, string][], pause?: number) => Promise<void> };
const run = async (answer: number, tables: number, more: string, steps: (step: Step) => Promise<void>) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  try {
    const page = await context.newPage();
    const url = new URL(server.url.href);
    url.searchParams.set("doc", ["Before", "", md(start), "", ...(tables > 1 ? ["Between", "", md(other), ""] : []), "End"].join("\n"));
    if (more) url.searchParams.set(more, "1");
    await page.goto(url.href);
    await page.waitForFunction(() => window.noteHarness?.ready());
    await page.waitForLoadState("networkidle");
    await page.evaluate((ms) => {
      window.noteHarness.delay(ms);
      const trace: string[] = [];
      (window as unknown as { trace: string[] }).trace = trace;
      const t0 = performance.now();
      const ids = new Map<Element, number>();
      const id = (field: Element) => ids.get(field) ?? (ids.set(field, ids.size + 1), ids.size);
      const where = (field: Element) => {
        const wrap = field.closest<HTMLElement>(".k2b-ste-table");
        return `field${id(field)} of table ${wrap ? [...document.querySelectorAll(".k2b-ste-table")].indexOf(wrap) : "none"} ${(field as HTMLElement).dataset.state ?? "no state"} ${wrap?.dataset.activeR ?? "-"},${wrap?.dataset.activeC ?? "-"} "${field.textContent}"`;
      };
      const note = (what: string) => trace.push(`${Math.round(performance.now() - t0)} ${what}`);
      for (const name of ["beforeinput", "focusin", "focusout", "keydown"])
        document.addEventListener(
          name,
          (event) => {
            const field = event.target as HTMLElement;
            const more = event instanceof InputEvent ? event.data : event instanceof KeyboardEvent ? event.key : "";
            if (event instanceof KeyboardEvent && event.key.length === 1) return;
            note(`${name} ${more} ${field.matches?.(".k2b-ste-field") ? where(field) : field.className}`);
            if (event instanceof InputEvent) setTimeout(() => event.defaultPrevented && note(`PREVENTED ${more}`));
          },
          true,
        );
      let last = "";
      const look = () => {
        const now = window.noteHarness.text();
        if (now !== last) note(`note: ${now.split("\n").filter((line) => line.startsWith("|") && !line.includes("---")).join(" ")}`);
        last = now;
        requestAnimationFrame(look);
      };
      look();
    }, answer / 2);
    await steps({
      page,
      cell: (table, r, c) => page.locator(".k2b-ste-table").nth(table).locator(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`).click({ position: { x: 8, y: 8 } }),
      type: async (word, pause) => {
        for (const letter of word) {
          await page.keyboard.type(letter);
          if (pause) await wait(pause);
        }
      },
      // By the words in the first column and in the titles, as the other person sees them.
      peer: (acts, pause = 0) =>
        page.evaluate(
          async ([acts, pause]) => {
            for (const [kind, row, col] of acts) {
              const lines = window.noteHarness.peerText().split("\n").filter((line) => line.startsWith("|") && !line.includes("---"));
              const table = lines.map((line) => line.slice(1, -1).split("|").map((cell) => cell.trim()));
              const r = table.findIndex((cells) => cells.includes(row));
              const c = table[0]!.indexOf(col);
              await window.noteHarness.peerTable(kind as "moveRowUp", kind.includes("Col") ? c : 0, kind.includes("Row") ? r : 0).catch(() => {});
              await new Promise((resolve) => setTimeout(resolve, pause));
            }
          },
          [acts, pause] as const,
        ),
    });
    await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText(), undefined, { timeout: 30_000 });
    await wait(1_300);
    const end = await page.evaluate(() => ({
      text: window.noteHarness.text(),
      back: [...document.querySelectorAll<HTMLTextAreaElement>("textarea.k2b-ste-recovery")].map(({ value }) => value).join("\n"),
      trace: (window as unknown as { trace: string[] }).trace,
    }));
    return end;
  } finally {
    await context.close();
  }
};
/** Row and column of every cell, by the first word of its row and the title of its column. */
const places = (text: string) => {
  const found: Record<string, string> = {};
  let titles: string[] | null = null;
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) {
      titles = null;
      continue;
    }
    if (line.includes("---")) continue;
    const row = line.slice(1, line.lastIndexOf("|")).split("|").map((cell) => cell.trim());
    titles ??= row;
    const name = row.find((cell) => ["Plan", "Build", "Test", "Pack", "Sun", "Moon", "Task", "Color"].includes(cell)) ?? "new row";
    row.forEach((cell, c) => (found[`${name}/${titles![c]}`] = cell));
    const rest = line.slice(line.lastIndexOf("|") + 1).trim();
    if (rest) found[`${name}/BEHIND THE TABLE`] = rest;
  }
  return found;
};

type Key = "Tab" | "Shift+Tab" | "Enter" | "ArrowDown" | "ArrowUp" | "ArrowRight" | "ArrowLeft" | "click" | "Escape";
const by: Record<string, [number, number]> = { Tab: [0, 1], "Shift+Tab": [0, -1], Enter: [1, 0], ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1] };
type Seen = { drawn: string[][]; chosen: string | null; state: string | null; focus: string };
/** What the person sees: the drawn cells of the first table, and the chosen cell as row/title. */
const look = (page: Page): Promise<Seen> =>
  page.evaluate(() => {
    const wrap = document.querySelector<HTMLElement>(".k2b-ste-table")!;
    const drawn = [...wrap.querySelectorAll("tr")].map((row) => [...row.querySelectorAll<HTMLElement>(".k2b-ste-cell")].map((cell) => cell.dataset.raw ?? ""));
    const field = document.activeElement as HTMLElement;
    const on = field.closest<HTMLElement>(".k2b-ste-table");
    const state = field.matches(".k2b-ste-field") ? (field.dataset.state ?? "") : null;
    const r = Number(on?.dataset.activeR);
    const c = Number(on?.dataset.activeC);
    const chosen = state ? (on === wrap ? `${drawn[r]?.[0]}/${drawn[0]?.[c]}` : "other table") : null;
    return { drawn, chosen, state, focus: field.className.toString().slice(0, 40) || field.tagName };
  });
/** The cell that the key leads to from Plan/Owner, as it is drawn. */
const beside = ({ drawn }: Seen, key: Key) => {
  const [dr, dc] = by[key] ?? [0, 0];
  const r = drawn.findIndex((row) => row.some((cell) => cell.trim() === "Plan"));
  const c = (drawn[0] ?? []).findIndex((cell) => cell.trim() === "Owner");
  if (r < 0 || c < 0) return "gone";
  return `${drawn[r + dr]?.[0]}/${drawn[0]?.[c + dc]}`;
};
const rowsOf = (text: string) => {
  const lines = text.split("\n").filter((line) => line.startsWith("|") && !line.includes("---"));
  return lines.slice(0, lines.findIndex((line) => line.includes("Color")) >>> 0).map((line) => line.slice(1, line.lastIndexOf("|")).split("|").map((cell) => cell.trim()));
};
/** The other person's table actions, where Plan/Owner stands as they see it, moved by r and c. */
const others = (page: Page, kinds: string[], pause = 0) =>
  page.evaluate(
    async ([kinds, pause]) => {
      for (const kind of kinds) {
        const table = window.noteHarness.peerText().split("\n").filter((line) => line.startsWith("|") && !line.includes("---")).map((line) => line.slice(1, -1).split("|").map((cell) => cell.trim()));
        const [name, dr = 0, dc = 0] = kind.split(":");
        const r = table.findIndex((cells) => cells.includes("Plan")) + Number(dr);
        const c = table[0]!.indexOf("Owner") + Number(dc);
        await window.noteHarness.peerTable(name as "moveRowUp", name!.includes("Row") || name!.startsWith("row") ? 0 : c, name!.includes("Col") || name!.startsWith("col") ? 0 : r).catch(() => {});
        if (pause) await new Promise((resolve) => setTimeout(resolve, pause));
      }
    },
    [kinds, pause] as const,
  );
const calm = (page: Page) =>
  page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText(), undefined, { timeout: 30_000 });
const WORD = "uvwxy";
type Case = {
  name: string;
  answer: number;
  keys: Key[];
  rounds: number;
  more?: string;
  /** Values that this sequence itself takes out, such as a deleted column. */
  may?: string[];
  before: (page: Page, offset: number, step: Step) => Promise<void>;
  word?: string;
};
const letters = async (page: Page, move: string, step: Step, offset: number, give = true) => {
  await step.cell(0, 3, 3);
  await step.type("A", 20);
  const writes = wait(offset).then(() => page.evaluate(() => {
    const text = window.noteHarness.peerText();
    const at = text.indexOf("Plan");
    let pipe = at;
    const title = text.split("\n").find((line) => line.startsWith("|"))!.split("|").findIndex((cell) => cell.trim() === "Owner");
    pipe = text.lastIndexOf("\n", at) + 1;
    for (let n = 0; n < title; n++) pipe = text.indexOf("|", pipe) + 1;
    const end = text.indexOf("|", pipe);
    const to = pipe + text.slice(pipe, end).trimEnd().length;
    window.noteHarness.edit(to, to, "Z", "peer");
  }));
  await page.keyboard.press(move);
  await step.type("BCDEFG", 25);
  await writes;
  if (give) await page.locator("textarea.k2b-ste-recovery").waitFor({ timeout: 4_000 }).catch(() => {});
};
const MOVES = { row: "Alt+ArrowDown", column: "Alt+ArrowRight" };
const SEVEN: Key[] = ["Tab", "Shift+Tab", "Enter", "ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft"];
const THREE: Key[] = ["Tab", "Enter", "ArrowDown"];
const undo = (page: Page) => page.keyboard.press("ControlOrMeta+z");
const redo = (page: Page) => page.keyboard.press("ControlOrMeta+Shift+z");
const cases: Case[] = [];
// 2: the key at once after the letters, whatever has arrived by then.
for (const way of ["row", "column"] as const)
  cases.push({ name: `K own ${way} move, letter of B, key at once`, answer: 120, keys: SEVEN, rounds: 10, word: "BCDEFG", before: (page, offset, step) => letters(page, MOVES[way], step, offset, false) });
// 3: the text came back, no cell is chosen, and then something moves.
for (const [what, act] of Object.entries({
  "B moves the row": (page: Page) => others(page, ["moveRowUp"]),
  "B moves the column": (page: Page) => others(page, ["moveColLeft"]),
  "B moves row and column": (page: Page) => others(page, ["moveRowDown", "moveColLeft"]),
  "B moves the row twice": (page: Page) => others(page, ["moveRowUp", "moveRowUp"]),
  "B moves the row above it": (page: Page) => others(page, ["moveRowUp:-1"]),
  "B adds a row above it": (page: Page) => others(page, ["rowAbove:-1"]),
  "B adds a column before it": (page: Page) => others(page, ["colLeft:0:-1"]),
  "own undo of the move": async () => {},
  "own undo and redo": async () => {},
  "own undo, B moves the row": async (page: Page) => {
    await others(page, ["moveRowUp"]);
  },
}))
  for (const way of ["row", "column"] as const)
    cases.push({
      name: `L text came back after own ${way} move, then ${what}`,
      answer: 120,
      keys: ["Tab", "Shift+Tab", "Enter", "ArrowDown"],
      rounds: Number(process.env.LAST_L ?? 4),
      word: "BCDEFG",
      before: async (page, offset, step) => {
        await letters(page, MOVES[way], step, 60);
        // Until the keys are up again, or the next key is pressed together with Control.
        if (what.startsWith("own undo")) await undo(page);
        if (what === "own undo and redo") {
          await calm(page);
          await redo(page);
        }
        const acting = act(page);
        // Half of the rounds press the key while it is on its way.
        if (offset >= 90) {
          await acting;
          await calm(page);
        } else await wait(offset);
      },
    });
// 4: the own undo is on its way for two seconds.
const slow = (name: string, own: (page: Page, step: Step) => Promise<void>, then: (page: Page, offset: number) => Promise<void>, more?: string, rounds = 20, may: string[] = []) =>
  cases.push({
    name,
    answer: 2_000,
    keys: THREE,
    rounds,
    more,
    may,
    before: async (page, offset, step) => {
      await page.evaluate(() => window.noteHarness.delay(0));
      await own(page, step);
      await calm(page);
      await page.evaluate(() => window.noteHarness.delay(1_000));
      await step.cell(0, 3, 3);
      await then(page, offset);
    },
  });
const elsewhere = async (page: Page, step: Step) => {
  await step.cell(1, 1, 1);
  await page.keyboard.press("Alt+ArrowDown");
};
const here = async (page: Page, step: Step) => {
  await step.cell(0, 5, 5);
  await page.keyboard.press("Alt+ArrowLeft");
};
const outside = async (page: Page, step: Step) => {
  await page.locator(".cm-line", { hasText: "Before" }).first().click();
  await page.keyboard.press("End");
  await step.type(" more", 10);
};
const during = (act: string[], press = undo) => async (page: Page, offset: number) => {
  await press(page);
  await wait(offset);
  const moving = others(page, act);
  // The move needs a second to arrive; the key comes before it, just after it, or after the undo.
  await wait([0, 900, 1_150, 1_400, 2_300][Math.floor(offset / 15) % 5]!);
  await moving;
};
slow("U own undo in the other table on its way 2 s, B moves the row", elsewhere, during(["moveRowDown"]), undefined, Number(process.env.LAST_U ?? 20));
slow("U own undo in this table on its way 2 s, B moves the row", here, during(["moveRowDown"]), undefined, 10);
slow("U own undo on its way, B deletes a column and moves the row", elsewhere, during(["deleteCol:0:-2", "moveRowDown"]), undefined, 5, ["Team", "a1", "b1", "c1", "d1", "e1", "f1"]);
slow("U own redo on its way, B moves the row", async (page, step) => {
  await elsewhere(page, step);
  await calm(page);
  await undo(page);
}, during(["moveRowDown"], redo), undefined, 5);
slow("U own undo of text outside the table, B moves the row", outside, during(["moveRowDown"]), undefined, 5);
slow("U host without the field: own undo on its way, B moves the row", elsewhere, during(["moveRowDown"]), "silent", 5);
/** The server takes the undo back first, and the move of B comes right behind it. Before that, a move in the same table would refuse the undo. */
const behind = (act: string[]) => async (page: Page, offset: number) => {
  await undo(page);
  await wait(1_050 + offset);
  const moving = others(page, act);
  await wait([0, 600, 950, 1_150, 1_400][Math.floor(offset / 15) % 5]!);
  await moving;
};
slow("U own undo in this table, the move of B right behind it", here, behind(["moveRowDown"]));
slow("U own undo in this table, two moves of B right behind it", here, behind(["moveRowDown", "moveColLeft"]), undefined, 10);
cases.push({
  name: "G2 undo of the own new column on its way 2 s, the move of B right behind it",
  answer: 2_000,
  keys: THREE,
  rounds: 20,
  before: async (page, offset, step) => {
    await page.evaluate(() => window.noteHarness.delay(0));
    await step.cell(0, 3, 3);
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: /^(Insert column right|Add column right|Column right|Insert right)/ }).first().click();
    await calm(page);
    await page.evaluate(() => window.noteHarness.delay(1_000));
    await step.cell(0, 3, 4);
    await behind(["moveRowDown"])(page, offset);
  },
});
/** Everything arrives in the same moment: an own undo that takes the chosen column away, and a move of B. */
const both = (order: "undo first" | "move first") => async (page: Page, offset: number, step: Step) => {
  await page.evaluate(() => window.noteHarness.delay(0));
  await step.cell(0, 3, 3);
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: /^(Insert column right|Add column right|Column right|Insert right)/ }).first().click();
  await calm(page);
  await step.cell(0, 3, 4);
  await page.evaluate(() => window.noteHarness.hold(true, { text: true }));
  if (order === "move first") await others(page, ["moveRowDown"]);
  await undo(page);
  await wait(200);
  if (order === "undo first") await others(page, ["moveRowDown"]);
  await page.evaluate(() => window.noteHarness.hold(false));
  await wait(offset);
};
for (const more of ["", "silent"])
  for (const order of ["undo first", "move first"] as const)
    cases.push({ name: `G undo of the own new column and a move of B arrive together, ${order}${more && ", host without the field"}`, answer: 0, keys: ["Tab", "Enter", "ArrowRight"], rounds: 5, more, before: both(order) });
// The way out when nothing tells where the cell is.
const lose = async (page: Page, _offset: number, step: Step) => {
  await step.cell(0, 3, 3);
  await page.keyboard.type("abcd");
  await calm(page);
  await page.evaluate(() => window.noteHarness.hold(true, { text: true }));
  await others(page, ["deleteCol:0:-2", "moveRowDown"]);
  await page.evaluate(() => window.noteHarness.hold(false, { once: true }));
  await wait(50);
  await page.keyboard.press("Tab");
  await page.keyboard.type("first");
  await wait(1_300);
};
cases.push({ name: "X nothing tells where the cell is: Tab and a word, then the key and a word", answer: 120, keys: ["click", "Escape", "Tab", "Enter"], rounds: 5, word: "first", may: ["Team", "a1", "b1", "c1", "d1", "e1", "f1"], before: lose });

const ONLY = new RegExp(process.env.LAST_ONLY ?? ".");
const OFFSETS = [0, 90, 15, 120, 35, 150, 60, 200, 75, 260, 5, 95, 20, 130, 40, 170, 65, 220, 80, 300];
for (const one of cases.filter(({ name }) => ONLY.test(name)))
  test(
    one.name,
    async () => {
      const queue = one.keys.flatMap((key) => OFFSETS.slice(0, one.rounds).map((at, i) => ({ key, at, tables: one.name.startsWith("U own undo in the other") || one.name.startsWith("U host") || one.name.includes("redo on its way") || one.name.includes("deletes a column") ? 2 : 1 + (i % 2) })));
      const bad: object[] = [];
      const ends: Record<string, number> = {};
      const orders: Record<string, number> = {};
      let done = 0;
      const lane = async () => {
        for (let item = queue.shift(); item; item = queue.shift()) {
          const { key, at, tables } = item;
          const wrong: string[] = [];
          const log: unknown[] = [];
          try {
            const end = await run(one.answer, tables, one.more ?? "", async (step) => {
              const { page } = step;
              await one.before(page, at, step);
              const before = await look(page);
              if (key === "click") await step.cell(0, 1, 4);
              else await page.keyboard.press(key);
              const after = await look(page);
              await step.type(WORD, 15);
              log.push(before, after);
            });
            done++;
            const [before, after] = log as [Seen, Seen];
            const rows = rowsOf(end.text);
            const order = `${rows[0]!.join(",")} / ${rows.map((row) => row[0]).join(",")} / ${end.text.split("\n").filter((line) => line.startsWith("|") && !line.includes("---")).map((line) => line.split("|")[1]!.trim()).join(",")} ${end.text.includes("more") ? "more" : ""}`;
            orders[order] = (orders[order] ?? 0) + 1;
            const given = end.back.replace(/\s/g, "");
            const places = rows.flatMap((row, r) => row.flatMap((cell, c) => (cell.includes(WORD) ? [{ place: `${row[0]}/${rows[0]![c]}`, cell, r, c }] : [])));
            const wanted = key === "click" ? ["Draft/Right", "Draft/Site"] : [beside(before, key), beside(after, key)];
            let how = "";
            if (places.length > 1) wrong.push(`the word stands ${places.length} times`);
            const [there] = places;
            if (there && wanted.includes(there.place)) how = "beside the cell";
            else if (there && there.place === "Plan/Owner" && key === "Enter") how = "in the cell, opened with Enter";
            else if (there && there.place === after.chosen) how = "in another cell that is shown as chosen";
            else if (there) {
              how = "in another cell";
              wrong.push(`the word stands in ${there.place}, chosen was ${after.chosen}, wanted ${wanted.join(" or ")}`);
            } else if (given.includes(WORD)) how = "notice";
            else if (key === "Escape" && end.text.includes(WORD)) how = "in the text";
            else if (end.text.includes(WORD)) {
              how = "in the text";
              wrong.push("the word stands outside the cells");
            } else wrong.push("the word is nowhere");
            if (how === "in another cell that is shown as chosen" && !/^G/.test(one.name)) wrong.push(`the word stands in ${there!.place}, which is shown as chosen; wanted ${wanted.join(" or ")}`);
            ends[how || "nowhere"] = (ends[how || "nowhere"] ?? 0) + 1;
            // Only the value in the cell that now has the word may be gone, and Ann where the person wrote over it.
            const all = end.text;
            const gone = start.flat().filter((value) => !new RegExp(`(^|[^a-zA-Z0-9])${value}`).test(all) && !(one.may ?? []).includes(value));
            const replaced = there ? start.find((row) => row[0] === there.place.split("/")[0])?.[start[0]!.indexOf(there.place.split("/")[1]!)] : undefined;
            for (const value of gone) if (value !== replaced && !(value === "Ann" && /^[KLX]/.test(one.name))) wrong.push(`${value} is gone`);
            if (/^[KL]/.test(one.name) && !all.includes("Z")) wrong.push("the letter of B is gone");
            if (one.word && !given.includes(one.word) && !rows.flat().some((cell) => cell.replaceAll("Z", "").includes(one.word!))) wrong.push(`${one.word} is not whole`);
            const first = end.trace.findIndex((line) => / beforeinput B .* chosen /.test(line));
            if (first >= 0 && wrong.length === 1 && wrong[0] === "the letter of B is gone") {
              const over = end.trace.slice(0, first).some((line) => /AZ /.test(line));
              ends[over ? "Z typed over in the chosen cell" : "Z gone, B typed into a chosen cell"] = (ends[over ? "Z typed over in the chosen cell" : "Z gone, B typed into a chosen cell"] ?? 0) + 1;
              if (over) wrong.length = 0;
            }
            if (wrong.length) bad.push({ key, at, tables, how, wrong, before, after, ...end });
          } catch (error) {
            bad.push({ key, at, tables, wrong: [String(error).slice(0, 500)], log });
          }
        }
      };
      await Promise.all([lane(), lane(), lane(), lane()]);
      console.log(`LAST ${NAME} | ${one.name} | rounds ${done} bad ${bad.length} | ${JSON.stringify(ends)} ORDER ${JSON.stringify(orders)}`);
      for (const { key, at, tables, wrong } of bad.slice(0, 5) as { key: string; at: number; tables: number; wrong: string[] }[]) console.log(`  BAD ${key} ${at} tables ${tables} ${JSON.stringify(wrong)}`);
      writeFileSync(`${OUT}/${NAME}-last-${one.name.replace(/\W+/g, "-")}.json`, JSON.stringify(bad, null, 1));
      expect(bad.length).toBe(0);
    },
    600_000,
  );
