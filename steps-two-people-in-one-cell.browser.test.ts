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
const start: Rows = [
  ["Task", "Owner", "Hours", "Site", "Note"],
  ["Plan", "Ann", "2", "Ulm", "red"],
  ["Build", "Ben", "3", "Bonn", "blue"],
  ["Test", "Cleo", "4", "Kiel", "green"],
  ["Pack", "Dora", "5", "Rom", "white"],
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
const run = async (answer: number, tables: number, steps: (step: Step) => Promise<void>) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  try {
    const page = await context.newPage();
    const url = new URL(server.url.href);
    url.searchParams.set("doc", ["Before", "", md(start), "", ...(tables > 1 ? ["Between", "", md(other), ""] : []), "End"].join("\n"));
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

const originals = [...start, ...other].flat();
/** The other person writes a letter at the end of a cell, as they see the note now. */
const letter = (page: Page, sign: string, row = "Plan", col = 1) =>
  page.evaluate(
    ([sign, row, col]) => {
      const text = window.noteHarness.peerText();
      const line = text.split("\n").find((one) => one.startsWith("|") && one.includes(row))!;
      let at = text.indexOf(line);
      for (let n = 0; n <= col; n++) at = text.indexOf("|", at) + 1;
      const end = text.indexOf("|", at);
      const to = at + text.slice(at, end).trimEnd().length;
      window.noteHarness.edit(to, to, sign, "peer");
    },
    [sign, row, col] as const,
  );
const calm = async (page: Page) => {
  await page.waitForFunction(() => window.noteHarness.sent() && window.noteHarness.text() === window.noteHarness.peerText(), undefined, { timeout: 30_000 });
  await wait(1_300);
};
const textNow = (page: Page) => page.evaluate(() => window.noteHarness.text());
const back = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll<HTMLTextAreaElement>("textarea.k2b-ste-recovery")].map(({ value }) => value).join("\n"));
/** Cells that hold something that was not there and that is not expected in them. */
const strange = (text: string, may: Record<string, (cell: string) => boolean>, without: string[]) => {
  const wrong: string[] = [];
  const now = places(text);
  for (const [name, cell] of Object.entries(now)) if (cell && !originals.includes(cell) && !may[name]?.(cell)) wrong.push(`${name}: ${cell}`);
  const all = Object.values(now).join(" ");
  const tables = all.includes("Sun") ? originals : start.flat();
  for (const word of tables) if (!without.includes(word) && !all.includes(word)) wrong.push(`${word}: gone`);
  return wrong;
};
type Case = { name: string; answer: number; round: (step: Step, offset: number, wrong: string[], log: string[], open: boolean) => Promise<void> };
const cases: Case[] = [];
for (const answer of [120, 500, 2_000])
  for (const way of ["stays", "Tab", "own move, stays", "own move, Tab"])
    cases.push({
      name: `M B adds a letter to the cell of A, ${way}, answer ${answer}`,
      answer,
      round: async ({ page, cell, type }, offset, wrong, log, open) => {
        await cell(0, 1, 1);
        if (open) await page.keyboard.press("F2");
        const before = open ? "Ann" : "";
        await type("A", 20);
        const writes = wait(offset).then(() => letter(page, "Z"));
        if (way.startsWith("own")) await page.keyboard.press("Alt+ArrowDown");
        // After the own move the word is selected or open as it was, so the first letter can replace the A.
        await type("BCDEFG", 25);
        if (way.endsWith("Tab")) {
          await page.keyboard.press("Tab");
          await type("xy", 25);
        }
        await writes;
        await calm(page);
        const text = await textNow(page);
        const given = (await back(page)).replace(/\s/g, "");
        log.push(text, given);
        const mine = (places(text)["Plan/Owner"] ?? "").replaceAll("Z", "");
        if (!text.includes("Z")) wrong.push(`Z of the other person is gone: ${JSON.stringify(places(text)["Plan/Owner"])}`);
        if (!mine.includes("BCDEFG") && !given.replaceAll("Z", "").includes("BCDEFG")) wrong.push(`the word of A is not whole: ${JSON.stringify(mine)}, before it ${before}`);
        if (way.endsWith("Tab") && !given.includes("xy") && places(text)["Plan/Hours"] !== "xy") wrong.push(`xy: ${places(text)["Plan/Hours"]}`);
        wrong.push(...strange(text, { "Plan/Owner": () => true, "Plan/Hours": (one) => one === "xy" }, ["Ann", "2"]));
      },
    });
for (const answer of [120, 500, 2_000])
  for (const move of ["", "moveRowDown", "moveColRight"])
    cases.push({
      name: `V word, letter of B, ${move || "no move"}, both undo and redo, answer ${answer}`,
      answer,
      round: async ({ page, cell, type, peer }, offset, wrong, log) => {
        await cell(0, 1, 1);
        await type("ABCDEF", 20);
        await cell(0, 3, 3);
        const writes = letter(page, "Z");
        await type("pqrs", 20);
        await writes;
        const moving = move ? peer([[move, "Plan", "Owner"]]) : undefined;
        await wait(offset);
        const may = {
          "Plan/Owner": (one: string) => ["ABCDEF", "Ann"].includes(one.replaceAll("Z", "")) || one === "Z",
          "Test/Site": (one: string) => one === "pqrs",
        };
        const look = async (what: string) => {
          const text = await textNow(page);
          const given = (await back(page)).replace(/\s/g, "");
          log.push(what, text, given);
          const now = strange(text, given ? { ...may, "Plan/Owner": () => true } : may, ["Ann", "Kiel"]);
          if (now.length) wrong.push(`${what}: ${now.join(", ")}`);
          return text;
        };
        for (const key of ["undo", "undo", "redo", "redo"]) {
          await page.keyboard.press(key === "undo" ? "ControlOrMeta+z" : "ControlOrMeta+Shift+z");
          await wait(60);
        }
        await moving;
        await calm(page);
        const one = await look("undo twice and redo twice at once");
        if (!one.includes("Z")) wrong.push("Z of the other person is gone after the undo of A");
        await page.evaluate(() => window.noteHarness.peerUndo());
        await calm(page);
        await look("undo of B");
        await page.keyboard.press("ControlOrMeta+z");
        await calm(page);
        await look("undo of A");
        await page.keyboard.press("ControlOrMeta+Shift+z");
        await calm(page);
        await look("redo of A");
      },
    });
const OFFSETS = [0, 15, 35, 60, 90, 130, 180, 240, 320, 420];
const ONLY = new RegExp(process.env.BOTH_ONLY ?? ".");
for (const one of cases.filter(({ name }) => ONLY.test(name)))
  test(
    one.name,
    async () => {
      // Each pause with one table and with two; the cell is selected or open in turns.
      const queue = Array.from({ length: Number(process.env.BOTH_TIMES ?? 1) }).flatMap(() => OFFSETS).flatMap((at, i) => [1, 2].map((tables) => ({ at, tables, open: (i + tables) % 2 === 0 })));
      const bad: { at: number; tables: number; open: boolean; wrong: string[]; log: string[] }[] = [];
      let [notices, done, torn, over] = [0, 0, 0, 0];
      const lane = async () => {
        for (let item = queue.shift(); item; item = queue.shift()) {
          const { at, tables, open } = item;
          const [wrong, log]: [string[], string[]] = [[], []];
          try {
            const end = await run(one.answer, tables, (step) => one.round(step, at, wrong, log, open));
            done++;
            if (end.back) notices++;
            // The letter of B stands behind the line under the titles, so the table is none any more.
            if (/^\|[ |-]+\|[^\s|-]/m.test(end.text)) torn++;
            // A typed over the letter of B after it was drawn in the chosen cell.
            const first = end.trace.findIndex((line) => / beforeinput B .* chosen /.test(line));
            if (first >= 0 && end.trace.slice(0, first).some((line) => /AZ \|/.test(line))) {
              if (wrong.some((one) => one.startsWith("Z of"))) over++;
              wrong.splice(0, wrong.length, ...wrong.filter((one) => !one.startsWith("Z of")));
            }
            if (wrong.length) bad.push({ at, tables, open, wrong, log, ...end } as never);
          } catch (error) {
            bad.push({ at, tables, open, wrong: [String(error).slice(0, 400)], log });
          }
        }
      };
      await Promise.all([lane(), lane(), lane(), lane()]);
      console.log(`BOTH ${NAME} | ${one.name} | rounds ${done} with a notice ${notices} bad ${bad.length} table broken by the letter of B ${torn} A typed over the drawn letter ${over}`);
      for (const { at, tables, open, wrong } of bad.slice(0, 4)) console.log(`  BAD ${at} tables ${tables} open ${open} ${JSON.stringify(wrong)}`);
      writeFileSync(`${OUT}/${NAME}-both-${one.name.replace(/\W+/g, "-")}.json`, JSON.stringify(bad, null, 1));
      expect(bad.length).toBe(0);
    },
    300_000,
  );
