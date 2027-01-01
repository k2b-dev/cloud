import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { Config, Entry } from "../../test/v2-table-cell-changes.fixture";

// A drawn cell shows the texts of its row at every moment (#7658): also when the row gets a second text, its mark or its
// person while it is on screen, and loses them again. After every step each drawn cell is compared with its row, and at the
// end with a table that is drawn anew from the same rows, so nothing of an earlier state stays behind.

setDefaultTimeout(15_000);

const css = readFileSync(join(import.meta.dir, "v2.css"), "utf8");
const root = mkdtempSync(join(tmpdir(), "table-cell-changes-"));
let browser: Browser;
let client: string;
let server: typeof import("../../test/v2-table-cell-changes.server");
beforeAll(async () => {
  const file = join(root, "render.js");
  await Bun.write(file, await bundleV2Entry("v2-table-cell-changes.server.tsx", "ssr"));
  server = await import(file);
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-cell-changes.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

type Way = "browser" | "server";
const withPage = async (config: Config, way: Way, width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  try {
    const sent = way === "server" ? server.render(config) : { html: "", script: "" };
    await page.route("http://cells.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head>${sent.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sent.html}</div><script>window.__cells={config:${JSON.stringify(config)}}</script></body></html>`,
      }),
    );
    await page.goto("http://cells.test/");
    await page.addScriptTag({ content: client });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const tableRow = ".k2-table > tbody > tr:has(> td .k2-cell-line)";
const phoneRow = ".k2-table-phone .k2-row";
/** What every drawn row shows, by its place among the rows: the texts of each cell and how many marks and persons lead it. */
const shown = (page: Page, selector: string) =>
  page.evaluate(
    ({ selector, phone }) =>
      Object.fromEntries(
        [...document.querySelectorAll<HTMLElement>(selector)].map((row) => {
          const texts = (part: ParentNode, lines: string) => [...part.querySelectorAll(lines)].map((line) => line.textContent);
          const leads = (part: ParentNode) => part.querySelectorAll(".k2-mk, .k2-av").length;
          const name = texts(row, phone ? ".k2-row-title" : ".k2-cell-line")[0] ?? "";
          const cells = phone
            ? [{ texts: texts(row, ".k2-row-title, .k2-row-l2, .k2-chip"), leads: leads(row) }]
            : [...row.querySelectorAll(":scope > td")].map((cell) => ({ texts: texts(cell, ".k2-cell-line"), leads: leads(cell) }));
          return [name, cells];
        }),
      ),
    { selector, phone: selector === phoneRow },
  );
const expected = (row: Entry, phone: boolean, personFirst: boolean, marked: boolean) => {
  const leads = row.lead ? 1 : 0;
  if (phone) return [{ texts: [row.name, row.note ?? row.state, row.state], leads }];
  const cell = (first: string, leads = 0) => ({ texts: row.note === undefined ? [first] : [first, row.note], leads });
  return [
    cell(row.name, personFirst ? leads : 0),
    cell(row.state),
    cell(row.state, marked ? 1 : 0),
    cell(row.state, leads),
    cell(row.state),
    cell(row.state),
  ];
};
/** Compares every drawn cell with its row. */
const compare = async (page: Page, step: string) => {
  const [rows, personFirst] = await page.evaluate(() => [window.__cells.rows(), Boolean(window.__cells.config.personFirst)] as const);
  const phone = (page.viewportSize()?.width ?? 0) < 480;
  const drawn = await shown(page, phone ? phoneRow : tableRow);
  const names = Object.keys(drawn);
  expect(names.length, step).toBeGreaterThan(5);
  expect(drawn, step).toEqual(
    Object.fromEntries(
      rows.filter((row) => names.includes(row.name)).map((row) => [row.name, expected(row, phone, personFirst, Boolean(rows[2]?.lead))]),
    ),
  );
  return names;
};
/** The markup of the drawn cells without what only names them, and without what the server writes in another way. */
const markup = (page: Page) =>
  page.evaluate(
    (selector) =>
      [...document.querySelectorAll(selector)].map((row) =>
        row.innerHTML
          .replaceAll(/<!--.*?-->| (?:id|data-hk|aria-labelledby)="[^"]*"| style=""/g, "")
          .replaceAll(' "', '"')
          .replaceAll("><", ">\n<"),
      ),
    `${tableRow}, ${phoneRow}`,
  );
const change = (page: Page, index: number, patch: Partial<Entry>) =>
  page.evaluate(({ index, patch }) => window.__cells.change(index, { note: undefined, ...patch }), { index, patch });
const scrollTo = async (page: Page, top: number) => {
  await page
    .locator((page.viewportSize()?.width ?? 0) < 480 ? ".k2-pane > .k2-scroll" : ".k2-table-scroll")
    .first()
    .evaluate((view, top) => {
      view.scrollTop = top;
    }, top);
  await settled(page);
};

// One and two texts, each with and without what leads the cell: this way goes from every state to every other one.
const states = {
  one: { lead: false },
  two: { note: "a note", lead: false },
  "led one": { lead: true },
  "led two": { note: "a note", lead: true },
} as const satisfies Record<string, Partial<Entry>>;
const way: readonly (keyof typeof states)[] = [
  "two",
  "one",
  "led one",
  "one",
  "led two",
  "two",
  "led one",
  "two",
  "led two",
  "led one",
  "led two",
  "one",
];

for (const [form, width] of [
  ["table", 1440],
  ["phone form", 390],
] as const)
  for (const virtual of [false, true])
    for (const drawn of ["browser", "server"] as const) {
      const title = `${form}, ${virtual ? "a window of rows" : "all rows"}, drawn by the ${drawn}`;
      test(`${title}: a cell follows its row through every change of its texts, its mark and its person`, () =>
        withPage({ virtual, count: virtual ? 200 : 12 }, drawn, width, async (page) => {
          await compare(page, "first picture");
          let round = 0;
          // the first text stays in one round and changes together with the rest in the other
          for (const renamed of [false, true])
            for (const state of way) {
              round += 1;
              await change(page, 2, { ...states[state], ...(renamed && { name: `Renamed ${round}`, state: `Changed ${round}` }) });
              await compare(page, `${round}: ${state}`);
              // the same once more with a new object, and a neighbour one step behind
              await change(page, 2, states[state]);
              await change(page, 4, { ...states[way[(round + 5) % way.length] ?? "one"], state: `Behind ${round}` });
              await compare(page, `${round}: ${state} again`);
            }
          await settled(page);
          const after = await markup(page);
          await page.evaluate(() => window.__cells.redraw());
          await settled(page);
          expect(after).toEqual(await markup(page));
        }));
    }

for (const [form, width] of [
  ["table", 1440],
  ["phone form", 390],
] as const)
  test(`${form}: a row that changed out of the window shows its texts when it comes back`, () =>
    withPage({ virtual: true, count: 200 }, "browser", width, async (page) => {
      let round = 0;
      for (const state of way) {
        round += 1;
        const before = way[round % way.length] ?? "one";
        await change(page, 2, states[before]);
        expect(await compare(page, `${round}: ${before} in the window`)).toContain("Entry 2");
        await scrollTo(page, 6000);
        expect(await compare(page, `${round}: away`)).not.toContain("Entry 2");
        await change(page, 2, { ...states[state], state: `Changed ${round}` });
        await scrollTo(page, 0);
        expect(await compare(page, `${round}: ${state} back in the window`)).toContain("Entry 2");
      }
    }));

for (const [label, rows] of [
  ["that keeps the rows drawn", 200],
  ["with skeletons in between", 3],
] as const)
  test(`a row that changed while the table loads again ${label} shows its texts`, () =>
    withPage({ virtual: true, count: 200 }, "browser", 1440, async (page) => {
      let round = 0;
      for (const state of way) {
        round += 1;
        const before = way[round % way.length] ?? "one";
        await page.evaluate((rows) => window.__cells.load(rows), rows);
        await settled(page);
        expect(await page.locator(".k2-table tr[data-loading]").count()).toBeGreaterThan(0);
        await change(page, 2, { ...states[before], state: `Loaded ${round}` });
        await page.evaluate(() => window.__cells.load(undefined));
        await settled(page);
        await compare(page, `${round}: ${before} after loading`);
        await change(page, 2, states[state]);
        await compare(page, `${round}: ${state} after it`);
      }
    }));

for (const drawn of ["browser", "server"] as const)
  test(`cells with signs, drawn by the ${drawn}: a cell follows its row through every change`, () =>
    withPage({ virtual: false, count: 12, first: "element", signs: true }, drawn, 1440, async (page) => {
      let round = 0;
      for (const state of way) {
        round += 1;
        await change(page, 2, { ...states[state], name: `Renamed ${round}`, state: `Changed ${round}` });
        await compare(page, `${round}: ${state}`);
        expect(await page.locator(".k2-table tbody tr").nth(2).locator(".k2-cell-sign").count()).toBe(4);
      }
    }));

for (const personFirst of [false, true])
  for (const virtual of [false, true])
    test(`the focus stays on the link of a ${personFirst ? "led " : ""}cell while the rest of the cell changes, virtual=${virtual}`, () =>
      withPage({ virtual, count: 60, personFirst }, "browser", 1440, async (page) => {
        const link = await page.locator('.k2-table a[href="#E-2"]').elementHandle();
        if (!link) throw new Error("no link");
        await link.focus();
        let round = 0;
        for (const state of way) {
          round += 1;
          await change(page, 2, states[state]);
          await compare(page, `${round}: ${state}`);
          expect(await link.evaluate((link) => document.activeElement === link)).toBe(true);
        }
        // the second text comes and goes also without a new object for the row
        for (const note of ["a remark", undefined, "a remark", undefined]) {
          await page.evaluate((note) => window.__cells.remark(note), note);
          expect(await link.evaluate((link) => link.closest("td")?.textContent)).toBe(`Entry 2${note ?? ""}`);
          expect(await link.evaluate((link) => document.activeElement === link)).toBe(true);
        }
        await page.keyboard.press("Tab");
        expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("State 2");
      }));

for (const first of [undefined, "element", "parts"] as const)
  for (const signs of [false, true])
    test(`a cell keeps its texts when the row gets or loses its link, the first text is ${first ?? "words"}${signs ? " after a sign" : ""}`, () =>
      withPage({ virtual: false, count: 12, first, signs }, "browser", 1440, async (page) => {
        for (const state of ["one", "two", "led two", "led one"] as const) {
          await change(page, 2, states[state]);
          for (const on of [false, true, false, true]) {
            await page.evaluate((on) => window.__cells.link(on), on);
            await compare(page, `${state}, link=${on}`);
            expect(await page.locator('.k2-table a[href="#E-2"]').count()).toBe(on ? 1 : 0);
            // one sign in each column that asks for one, before the words
            const row = page.locator(".k2-table tbody tr").nth(2);
            expect(await row.locator(".k2-cell-line > .k2-cell-sign:first-child").count()).toBe(signs ? 4 : 0);
            expect(await row.locator("td:first-child .k2-dot, td:first-child .k2-strong").count()).toBe(first ? 1 : 0);
          }
        }
      }));
