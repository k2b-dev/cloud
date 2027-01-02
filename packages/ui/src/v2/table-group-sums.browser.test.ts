import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-group-sums.client";
import type { SumsOptions } from "../../test/v2-table-group-sums.fixture";

// The sums of a group stand below the figures of their columns (#7587), to the pixel, in the server's picture already and
// while a person drags a column, scrolls or changes the order. `GROUP_SUMS_SHOTS=<dir>` keeps pictures.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
const shots = process.env.GROUP_SUMS_SHOTS;
const root = mkdtempSync(join(tmpdir(), "group-sums-"));
let browser: Browser;
let client: string;
let render: typeof import("../../test/v2-table-group-sums.server").render;
beforeAll(async () => {
  const file = join(root, "render.js");
  await Bun.write(file, await bundleV2Entry("v2-table-group-sums.server.tsx", "ssr"));
  ({ render } = await import(file));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-group-sums.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

// Each test steps through several widths, which takes longer than the 5 s of a plain test on a busy machine.
const stepsMs = 30_000;

/** The width of the pane itself, to half a pixel. */
const pane = async (page: Page, px: number) => {
  await page.evaluate((width) => {
    document.querySelector<HTMLElement>(".k2-pane")!.style.cssText = `flex:none;width:${width}px`;
  }, px);
  await settled(page);
};

/**
 * Per head of a group what a person sees: the sums by the name of the column they stand below, the one text at its end and
 * the name. `off` holds the largest distance between the end of a sum and the end of the figures in its column, `wrong`
 * every sum and name out of place.
 */
const read = (page: Page) =>
  page.evaluate(() => {
    const shows = (element: Element) => element.getClientRects().length > 0;
    /** Where the words a person reads in there end, without those for assistive technology and without signs. */
    const words = (element: Element) => {
      const range = document.createRange();
      const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let end: number | undefined;
      while (texts.nextNode()) {
        const text = texts.currentNode;
        if (!text.textContent?.trim() || text.parentElement?.closest(".k2-hidden-text, .k2-icon")) continue;
        range.selectNodeContents(text);
        end = range.getBoundingClientRect().right;
      }
      // a text that is cut ends where its cell has no more room
      const style = getComputedStyle(element);
      const room = element.getBoundingClientRect().right - Number.parseFloat(style.paddingRight);
      return end === undefined ? undefined : Math.min(end, room);
    };
    const table = document.querySelector("table.k2-table")!;
    const columns = [...table.querySelectorAll<HTMLTableCellElement>("thead th")].filter(shows);
    const rows = [...table.querySelectorAll<HTMLTableRowElement>("tbody > tr:not([data-group], .k2-virtual-gap)")];
    let off = 0;
    const wrong: string[] = [];
    const heads = [...table.querySelectorAll<HTMLElement>("tbody > tr[data-group]")].filter(shows).map((head) => {
      const sums: Record<string, string> = {};
      let first = Number.POSITIVE_INFINITY;
      for (const sum of [...head.querySelectorAll<HTMLElement>(".k2-group-sum")].filter(shows)) {
        const title = sum.querySelector(".k2-hidden-text")!.textContent!.replace(/: $/, "");
        sums[title] = sum.innerText.replace(`${title}:`, "").trim();
        const column = columns.find((column) => column.textContent === title);
        if (!column) {
          wrong.push(`${title} has no column`);
          continue;
        }
        const place = sum.parentElement!.getBoundingClientRect();
        const cell = column.getBoundingClientRect();
        off = Math.max(off, Math.abs(place.left - cell.left), Math.abs(place.right - cell.right));
        const end = words(sum)!;
        for (const row of rows) {
          const figure = words(row.cells[column.cellIndex]!);
          if (figure !== undefined) off = Math.max(off, Math.abs(figure - end));
        }
        first = Math.min(first, cell.left);
      }
      const label = head.querySelector(".k2-group-label")!.getBoundingClientRect();
      for (const part of head.querySelectorAll(".k2-group-row > *"))
        if (shows(part) && part.getBoundingClientRect().right > first + 0.5) wrong.push(`${part.textContent} reaches into a sum`);
      if (label.width < 8) wrong.push("no room for the name");
      const meta = head.querySelector(".k2-group-row-meta");
      return { sums, meta: meta && shows(meta) ? meta.textContent : undefined };
    });
    return { heads, off, wrong };
  });

const withPage = async (options: SumsOptions, run: (page: Page) => Promise<void>, width = 1600, dark = false) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    const sent = render(options);
    await page.route("http://sums.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8">${sent.script}<link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex;flex-direction:column}#root>.k2-ws{flex:1;min-height:0}</style></head><body class="k2-ui"><div id="root">${sent.html}</div><script>window.__sumsOptions=${JSON.stringify(options)}</script></body></html>`,
      });
    });
    await page.goto("http://sums.test/");
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    const before = await read(page);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__sums !== undefined);
    await settled(page);
    // nothing jumps when the script arrives; a long list then draws the rows its window needs
    const after = await read(page);
    expect(after.heads.slice(0, 3)).toEqual(before.heads.slice(0, 3));
    expect([before.wrong, before.off <= 0.1 || before.off]).toEqual([[], true]);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Every sum ends where the figures of its column end, and no name reaches into one. */
const inPlace = async (page: Page, where: unknown) => {
  const { heads, off, wrong } = await read(page);
  expect({ where, wrong, near: off <= 0.1 || off }).toEqual({ where, wrong: [], near: true });
  return heads;
};

const titles = (heads: Awaited<ReturnType<typeof inPlace>>) =>
  heads.map(({ sums, meta }) => [...Object.keys(sums), ...(meta ? ["meta"] : [])]);

const ways: [string, SumsOptions][] = [
  ["a plain table", {}],
  ["columns that share the room", { shares: true }],
  ["personal columns", { personal: true }],
  ["check boxes, a menu and a shortcut", { select: true, ends: true }],
  ["a first column that stays", { sticky: true, select: true }],
  ["signs and an editor in the cells, symbols beside them", { cells: true, actions: true }],
  ["a long list", { virtual: true, rows: 300 }],
  ["a long list with personal columns", { virtual: true, personal: true, rows: 300 }],
  ["a column that drops, groups as headings", { drop: true, headings: true }],
  ["symbols before the name", { first: true }],
];
for (const [name, options] of ways)
  test(
    `${name}: each sum ends with the figures of its column, at every width`,
    () =>
      withPage(options, async (page) => {
        for (const px of [1533, 1200.5, 901, 900, 899, 701, 699, 620]) {
          await pane(page, px);
          const heads = await inPlace(page, px);
          const wide = px >= 900;
          expect([px, titles(heads).slice(0, 3)]).toEqual([
            px,
            wide ? [["We receive", "We pay"], ["We receive", "We pay"], ["We receive"]] : [["Amount"], ["Amount"], ["Amount"]],
          ]);
        }
      }),
    stepsMs,
  );

const line = (page: Page, after: string) => page.locator("thead th", { hasText: after }).locator(".k2-cgrip");
const drag = async (page: Page, after: string, by: number) => {
  const box = (await line(page, after).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by / 2, y, { steps: 3 });
  await page.mouse.move(x + by, y, { steps: 3 });
  await settled(page);
};
const columnWidths = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll("thead th")].map((head) => Math.round(head.getBoundingClientRect().width)));

for (const [name, options] of [
  ["a table that keeps no widths", {}],
  ["columns that share the room", { shares: true }],
  ["personal columns in a long list", { personal: true, virtual: true, rows: 300 }],
] as [string, SumsOptions][])
  test(
    `${name}: the sums follow a line while it moves, after it, and back with Escape`,
    () =>
      withPage(options, async (page) => {
        await pane(page, 1300.5);
        const before = await columnWidths(page);
        for (const [after, by] of [
          ["We receive", 45],
          ["We receive", -60],
          // the line before the first sum: the name of the group gets the room, or gives it
          ["Due", 50],
          ["Due", -70],
          ["Number", 40],
        ] as const) {
          const start = await columnWidths(page);
          await drag(page, after, by);
          await inPlace(page, `${after} ${by}, held`);
          expect(await columnWidths(page)).not.toEqual(start);
          await page.mouse.up();
          await settled(page);
          await inPlace(page, `${after} ${by}, let go`);
        }
        const kept = await columnWidths(page);
        expect(kept).not.toEqual(before);
        await drag(page, "We pay", -40);
        if (options.virtual) {
          // new heads come into the window while the line is held
          await page.locator(".k2-table-scroll").evaluate((area) => {
            area.scrollTop = 3000;
          });
          await settled(page);
          await inPlace(page, "scrolled while held");
        }
        await page.keyboard.press("Escape");
        await page.mouse.up();
        await settled(page);
        await inPlace(page, "Escape");
        expect(await columnWidths(page)).toEqual(kept);
        await line(page, "We receive").focus();
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        await settled(page);
        await inPlace(page, "arrow keys");
        expect(await columnWidths(page)).not.toEqual(kept);
      }),
    stepsMs,
  );

test(
  "the sums go with their columns into another order, and the column that opens the row holds the name alone",
  () =>
    withPage({}, async (page) => {
      const order = async (...ids: string[]) => {
        await page.evaluate((ids) => window.__sums!.order(ids), ids);
        await settled(page);
        return titles(await inPlace(page, ids)).slice(0, 3);
      };
      expect(await order("number", "pay", "partner", "receive", "due")).toEqual([
        ["We pay", "We receive"],
        ["We pay", "We receive"],
        ["We receive"],
      ]);
      // two of them stand first and last
      expect(await order("receive", "partner", "pay")).toEqual([["We pay"], ["We pay"], ["meta"]]);
      // a column that is not there takes its sum along, and the one text is back where no sum shows
      expect(await order("number", "partner", "pay")).toEqual([["We pay"], ["We pay"], ["meta"]]);
      expect(await order("number", "partner", "due", "tax")).toEqual([["meta"], ["meta"], ["meta"]]);
      expect(await order("number", "partner", "tax", "receive", "pay")).toEqual([
        ["We receive", "We pay"],
        ["We receive", "We pay"],
        ["We receive"],
      ]);
    }),
  stepsMs,
);

test(
  "a person who hides columns in the menu hides their sums, and the one text comes back with the last of them",
  () =>
    withPage({ personal: true }, async (page) => {
      await pane(page, 1200);
      await page.getByRole("button", { name: "Columns" }).click();
      await page.getByRole("checkbox", { name: "We receive" }).uncheck();
      await settled(page);
      expect(titles(await inPlace(page, "one hidden"))).toEqual([["We pay"], ["We pay"], ["meta"]]);
      await page.getByRole("checkbox", { name: "We pay" }).uncheck();
      await settled(page);
      expect(titles(await inPlace(page, "both hidden"))).toEqual([["meta"], ["meta"], ["meta"]]);
      await page.getByRole("checkbox", { name: "Amount" }).check();
      await settled(page);
      expect(titles(await inPlace(page, "the other form"))).toEqual([["Amount"], ["Amount"], ["Amount"]]);
    }),
  stepsMs,
);

for (const [name, options, px] of [
  ["a small table", {}, 420],
  ["a table that holds its first column", { sticky: true, select: true }, 420],
  ["personal columns in a long list", { personal: true, virtual: true, rows: 300 }, 280],
] as [string, SumsOptions, number][])
  test(
    `${name}: the sums stay below their columns while it scrolls sideways`,
    () =>
      withPage(options, async (page) => {
        await pane(page, px);
        const moved = await page.evaluate(() => {
          const table = document.querySelector("table.k2-table")!;
          const before = table.getBoundingClientRect().left;
          for (let at = table.parentElement; at; at = at.parentElement) at.scrollLeft = 140;
          return before - table.getBoundingClientRect().left;
        });
        await settled(page);
        expect(moved).toBeGreaterThan(40);
        const { off, heads } = await read(page);
        expect([off <= 0.1, titles(heads)[0]]).toEqual([true, ["Amount"]]);
        if (!options.sticky) return;
        // the name stays beside the column that stays
        const over = await page.evaluate(() => {
          const row = document.querySelector("tr[data-group] .k2-group-row")!;
          const box = row.querySelector(".k2-group-label")!.getBoundingClientRect();
          return [
            Math.round(row.getBoundingClientRect().left - row.closest(".k2-pane")!.getBoundingClientRect().left),
            row.contains(document.elementFromPoint(box.left + 4, box.top + box.height / 2)),
          ];
        });
        expect(over).toEqual([0, true]);
      }),
    stepsMs,
  );

/** The points on the words of sums where the figure below shows and the sum does not, and how many points showed both. */
const covered = (page: Page) =>
  page.evaluate(() => {
    const table = document.querySelector("table.k2-table")!;
    const columns = [...table.querySelectorAll<HTMLTableCellElement>("thead th")];
    const at = (x: number, element: Element) => {
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint(x, box.top + box.height / 2);
      return hit !== null && element.contains(hit);
    };
    const hidden: string[] = [];
    let both = 0;
    for (const head of table.querySelectorAll("tbody > tr[data-group]"))
      for (const sum of head.querySelectorAll(".k2-group-sum")) {
        if (!sum.getClientRects().length) continue;
        const title = sum.querySelector(".k2-hidden-text")!.textContent!.replace(/: $/, "");
        const cell = (head.nextElementSibling as HTMLTableRowElement).cells[columns.findIndex((column) => column.textContent === title)]!;
        const box = sum.getBoundingClientRect();
        for (let x = Math.ceil(box.left) + 1; x < box.right - 1; x += 3) {
          if (!at(x, cell)) continue;
          if (at(x, sum)) both++;
          else hidden.push(`${title} at ${Math.round(x)}`);
        }
      }
    return { hidden, both };
  });

for (const [name, options] of [
  ["check boxes", { select: true }],
  ["a first column that stays", { sticky: true }],
  ["check boxes and a first column that stays", { sticky: true, select: true }],
  ["check boxes, without the one text", { select: true, meta: false }],
  ["personal columns with check boxes", { personal: true, select: true, sticky: true }],
] as [string, SumsOptions][])
  test(
    `${name}: no name covers a sum while the figures below it show, however far it is scrolled sideways`,
    () =>
      withPage({ ...options, every: true }, async (page) => {
        for (const px of [480, 560]) {
          await pane(page, px);
          for (const left of [0, 60, 120, 160, 220, 300, 400, 2000]) {
            const moved = await page.evaluate((left) => {
              const table = document.querySelector("table.k2-table")!;
              for (let at = table.parentElement; at; at = at.parentElement) at.scrollLeft = left;
              return table.getBoundingClientRect().left < 0;
            }, left);
            expect({ px, left, moved }).toEqual({ px, left, moved: left > 0 });
            await settled(page);
            const { hidden, both } = await covered(page);
            expect({ px, left, hidden }).toEqual({ px, left, hidden: [] });
            if (left >= 300) expect(both).toBeGreaterThan(0);
          }
        }
        // the keyboard is never on something that lies under a sum: the arrow, then the action
        const first = page.locator(".k2-group-row").first();
        await first.locator(".k2-group-toggle").focus();
        await page.keyboard.press("Shift+Tab");
        for (const control of [first.locator(".k2-group-toggle"), first.getByRole("button", { name: "Remind all" })]) {
          await page.keyboard.press("Tab");
          await settled(page);
          expect(
            await control.evaluate((element) => {
              const box = element.getBoundingClientRect();
              return [
                element === document.activeElement,
                element.contains(document.elementFromPoint(box.left + 8, box.top + box.height / 2)),
              ];
            }),
          ).toEqual([true, true]);
        }
      }),
    stepsMs,
  );

/** Scrolls sideways over the whole way, by a few pixels at a time, and compares what lies on top with what belongs there. */
const sweep = (page: Page, { sticky = false, select = false }: SumsOptions) =>
  page.evaluate(
    async ({ sticky, stays }) => {
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      const table = document.querySelector("table.k2-table")!;
      const frameOf = table.closest(".k2-pane")!;
      const columns = [...table.querySelectorAll<HTMLTableCellElement>("thead th")];
      const first = columns.find((column) => column.textContent === "Number")!;
      const scroll = (left: number) => {
        for (let at = table.parentElement; at; at = at.parentElement) at.scrollLeft = left;
      };
      // words that load take no presses, which says nothing about what a person sees
      const inert = [...table.querySelectorAll<HTMLElement>("[inert]")];
      for (const element of inert) element.inert = false;
      const wrong: string[] = [];
      const seen = { steps: 0, heads: 0, sum: 0, under: 0, name: 0, action: 0, back: 0 };
      let last = Number.POSITIVE_INFINITY;
      for (let left = 0; ; left += 20) {
        scroll(left);
        await frame();
        await frame();
        const at = table.getBoundingClientRect().left;
        if (at === last) break;
        last = at;
        seen.steps++;
        const pane = frameOf.getBoundingClientRect();
        // from here on the columns show: after the one that stays
        const from = Math.max(pane.left, sticky ? first.getBoundingClientRect().right : pane.left) + 1;
        for (const head of table.querySelectorAll<HTMLElement>("tbody > tr[data-group]")) {
          const box = head.firstElementChild!.getBoundingClientRect();
          const y = box.top + box.height / 2;
          const top = (x: number) => document.elementFromPoint(x, y);
          // not one that is scrolled away or lies under another
          if (top(pane.left + 30)?.closest("tr") !== head) continue;
          seen.heads++;
          const sums = [...head.querySelectorAll<HTMLElement>(".k2-group-sum")].flatMap((sum) => {
            if (!sum.getClientRects().length) return [];
            const title = sum.querySelector(".k2-hidden-text")!.textContent!.replace(/: $/, "");
            const place = columns.find((column) => column.textContent === title)!.getBoundingClientRect();
            return [{ title, cell: sum.parentElement!, left: place.left, right: place.right }];
          });
          for (const { title, cell, left: start, right } of sums)
            for (let x = Math.max(start + 1, from); x < Math.min(right, pane.right) - 1; x += 4) {
              if (cell.contains(top(x))) seen.sum++;
              else wrong.push(`${left}: ${title} is covered at ${Math.round(x - pane.left)}`);
            }
          const parts = head.querySelectorAll<HTMLElement>(
            ".k2-group-row:not([data-held]) > :is(.k2-group-toggle, .k2-group-label, .k2-group-row-count, .k2-btn), .k2-group-row[data-held] > .k2-skel",
          );
          for (const part of parts) {
            const { left: start, right } = part.getBoundingClientRect();
            for (let point = 0; point <= 8; point++) {
              const x = start + 1.5 + ((right - start - 3) * point) / 8;
              if (x > pane.right - 1 || (!stays && x < pane.left + 1)) continue;
              if (sums.some((sum) => x > Math.max(sum.left - 1, sticky ? from - 2 : sum.left - 1) && x < sum.right + 1)) {
                seen.under++;
                continue;
              }
              if (!part.contains(top(x))) wrong.push(`${left}: ${part.className} does not show at ${Math.round(x - pane.left)}`);
              seen[part.matches(".k2-btn") ? "action" : "name"]++;
              if (sums.some((sum) => sum.right < from)) seen.back++;
            }
          }
        }
      }
      for (const element of inert) element.inert = true;
      return { wrong: [wrong.length, ...wrong.slice(0, 12)], seen };
    },
    { sticky, stays: sticky || select },
  );

// one sum near the front and one that is far enough back for the name to go under it beside a column that stays
const front = ["number", "receive", "partner", "due", "amount", "pay", "tax"];
const second = ["number", "partner", "receive", "due", "amount", "pay", "tax"];
const sums = ["receive"];
const apart = ["receive", "tax"];
const passing: [string, SumsOptions, before?: (page: Page) => Promise<void>][] = [
  ["a sum near the front, check boxes", { select: true, order: front, sums }],
  ["a sum near the front, a first column that stays", { sticky: true, order: second, sums }],
  ["a sum near the front, both", { select: true, sticky: true, order: second, sums }],
  ["a sum near the front, without the one text", { select: true, meta: false, order: front, sums }],
  ["a sum near the front, neither check boxes nor a column that stays", { order: front, sums }],
  ["a sum at the end alone", { select: true, sums: ["tax"] }],
  ["two sums with columns between them", { select: true, order: front, sums: apart }],
  ["two sums with columns between them, a first column that stays", { select: true, sticky: true, order: second, sums: apart }],
  ["sums side by side", { select: true }],
  ["sums side by side near the front", { select: true, order: ["number", "receive", "pay", "partner", "due", "amount", "tax"] }],
  ["a name that is an element", { select: true, element: true, order: second, sums }],
  ["a column with a sum that is not there", { select: true, order: front.slice(0, 5), sums: apart }],
  ["another order", { select: true, sums: apart }, (page) => page.evaluate((ids) => window.__sums!.order(ids), front)],
  ["personal columns", { personal: true, select: true, order: front, sums }],
  ["personal columns, a first column that stays", { personal: true, select: true, sticky: true, order: second, sums: apart }],
  [
    "personal columns of which one with a sum is hidden",
    { personal: true, select: true, order: ["number", "amount", "receive", "partner", "due", "pay", "tax"], sums: ["amount", "receive"] },
    async (page) => {
      await page.getByRole("button", { name: "Columns" }).click();
      await page.getByRole("checkbox", { name: "Amount" }).uncheck();
      await page.keyboard.press("Escape");
      // one column less is less way to scroll
      await pane(page, 250);
    },
  ],
  [
    "a column with a sum that was dragged wider",
    { select: true, order: front, sums },
    async (page) => {
      // a narrower pane has no lines to drag
      await pane(page, 900);
      const before = await columnWidths(page);
      await drag(page, "We receive", 60);
      await page.mouse.up();
      await settled(page);
      expect(await columnWidths(page)).not.toEqual(before);
      await pane(page, 380);
    },
  ],
  [
    "a long list in its middle",
    { select: true, virtual: true, rows: 300, order: front, sums },
    (page) =>
      page.locator(".k2-table-scroll").evaluate((area) => {
        area.scrollTop = 3000;
      }),
  ],
  [
    "a folded group",
    { select: true, order: front, sums },
    (page) =>
      page
        .locator(".k2-group-toggle")
        .first()
        .click({ position: { x: 8, y: 8 } }),
  ],
  ["rows that load again", { select: true, order: front, sums: apart }, (page) => page.evaluate(() => window.__sums!.load(true))],
  [
    "the keyboard on the arrow",
    { select: true, order: front, sums },
    async (page) => {
      await page.locator(".k2-group-toggle").first().focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
    },
  ],
];
for (const [name, options, before] of passing)
  test(
    `${name}: on the whole way sideways a head shows its sums whole, and its name and action wherever no sum stands`,
    () =>
      withPage({ ...options, every: true }, async (page) => {
        await pane(page, 380);
        await before?.(page);
        await settled(page);
        const { wrong, seen } = await sweep(page, options);
        expect({ wrong }).toEqual({ wrong: [0] });
        // the way was long enough to see each of it; without a part that stays, the name goes with its columns
        expect(seen.steps).toBeGreaterThan(8);
        const { heads, sum, name: words, action, under, back } = seen;
        const stays = options.select || options.sticky;
        for (const count of [heads, sum, words, ...(stays ? [under] : [])]) expect(count).toBeGreaterThan(10);
        if (!name.includes("load")) expect(action).toBeGreaterThan(10);
        if (stays && !name.includes("at the end")) expect(back).toBeGreaterThan(5);
      }),
    stepsMs,
  );

test(
  "a name folds its group again once a sum has passed it, not where a sum stands, and Tab brings a covered control back",
  () =>
    withPage({ select: true, every: true, order: front, sums }, async (page) => {
      await pane(page, 380);
      const area = page.locator(".k2-table-scroll");
      const toggle = page.locator(".k2-group-toggle").first();
      const to = async (left: number) => {
        await page.evaluate((left) => {
          for (let at = document.querySelector("table.k2-table")!.parentElement; at; at = at.parentElement) at.scrollLeft = left;
        }, left);
        await settled(page);
      };
      const press = async () => {
        const box = (await toggle.boundingBox())!;
        await page.mouse.click(box.x + 8, box.y + box.height / 2);
        await settled(page);
        return toggle.getAttribute("aria-expanded");
      };
      const way = await page.evaluate(() => {
        const column = [...document.querySelectorAll("thead th")]
          .find((column) => column.textContent === "We receive")!
          .getBoundingClientRect();
        const left = document.querySelector("table.k2-table")!.getBoundingClientRect().left;
        return { start: column.left - left, end: column.right - left };
      });
      await to(way.start + 1);
      expect(await press()).toBe("true");
      await to(way.end + 1);
      expect(await press()).toBe("false");
      expect(await press()).toBe("true");
      // the sum stands over the arrow: the keyboard takes the columns back to where none does
      await to(way.start + 1);
      await page.getByRole("checkbox", { name: "All documents" }).evaluate((box: HTMLElement) => box.focus({ preventScroll: true }));
      for (let step = 0; step < 12 && !(await toggle.evaluate((element) => element === document.activeElement)); step++)
        await page.keyboard.press("Tab");
      await settled(page);
      expect(
        await toggle.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return [element === document.activeElement, element.contains(document.elementFromPoint(box.left + 8, box.top + box.height / 2))];
        }),
      ).toEqual([true, true]);
      expect(await area.evaluate((element) => element.scrollLeft)).toBe(0);
    }),
  stepsMs,
);

for (const [name, options, px] of [
  ["headings that stick in the column", { rows: 120 }, 1200],
  ["headings of a long list", { rows: 300, virtual: true }, 1200],
  ["headings of a table that scrolls sideways", { rows: 120, select: true }, 420],
] as [string, SumsOptions, number][])
  test(
    `${name}: the sums stay at the top with their name, and the next head pushes both out together`,
    () =>
      withPage(options, async (page) => {
        await pane(page, px);
        for (const top of [0, 300, 319, 331, 343, 355, 700]) {
          await page.locator(".k2-pane > .k2-scroll").evaluate((area, top) => {
            for (const each of [area, ...area.querySelectorAll(".k2-table-scroll")]) each.scrollTop = top;
          }, top);
          await settled(page);
          const { off } = await read(page);
          const apart = await page.evaluate(() =>
            [...document.querySelectorAll("tr[data-group]")].map((head) => {
              const middle = (element: Element) => {
                const box = element.getBoundingClientRect();
                return box.top + box.height / 2;
              };
              const sum = [...head.querySelectorAll(".k2-group-sum")].find((sum) => sum.getClientRects().length)!;
              return Math.abs(middle(head.querySelector(".k2-group-label")!) - middle(sum));
            }),
          );
          expect({ top, off: off <= 0.1, apart: Math.max(...apart) <= 1 }).toEqual({ top, off: true, apart: true });
        }
      }),
    stepsMs,
  );

for (const kind of ["plain", "linked", "drawn"] as const)
  test(
    `a ${kind} name that is too long ends before the first sum, and a hint shows it in full, also with the keyboard`,
    () =>
      withPage({ linked: kind === "linked", element: kind === "drawn" }, async (page) => {
        const linked = kind === "linked";
        const full = "Due this week, with every partner who asked for more time in writing and has not sent an answer since then";
        await pane(page, 920);
        const head = page.locator("tr[data-group]").nth(1);
        const label = head.locator(".k2-group-label");
        expect(await label.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
        await inPlace(page, "cut");
        const tip = page.locator(".k2-tip");
        const hinted = kind === "plain" ? head.locator(".k2-group-toggle") : label;
        await hoverInPlace(hinted);
        await tip.waitFor({ state: "visible" });
        expect(await tip.innerText()).toBe(full);
        await page.mouse.move(5, 5);
        await tip.waitFor({ state: "hidden" });
        const control = linked ? head.getByRole("link", { name: full }) : head.getByRole("button", { name: full });
        await page
          .locator("tr[data-group]")
          .first()
          .locator(linked ? "a" : ".k2-group-toggle")
          .focus();
        for (let step = 0; step < 12 && !(await control.evaluate((element) => element === document.activeElement)); step++)
          await page.keyboard.press("Tab");
        await tip.waitFor({ state: "visible" });
        expect(await tip.innerText()).toBe(full);
        // the whole name folds the group, as in a head without sums
        if (kind === "plain") {
          await settled(page);
          const box = (await label.boundingBox())!;
          await page.mouse.click(box.x + box.width - 3, box.y + box.height / 2);
          await settled(page);
          expect(await control.getAttribute("aria-expanded")).toBe("false");
          expect(titles(await inPlace(page, "folded"))[1]).toEqual(["We receive", "We pay"]);
        }
        // a name that fits says nothing twice
        await pane(page, 1500);
        await page.mouse.move(5, 5);
        await hoverInPlace(hinted);
        await page.waitForTimeout(700); // test-waits: nothing may open, so there is nothing to wait for
        await tip.waitFor({ state: "hidden" });
      }),
    stepsMs,
  );

test(
  "the action stands after the name and the count, before the sums and before the one text",
  () =>
    withPage({}, async (page) => {
      const parts = () =>
        page
          .locator("tr[data-group]")
          .first()
          .evaluate((head) => {
            const left = (selector: string) =>
              [...head.querySelectorAll(selector)]
                .filter((part) => part.getClientRects().length)
                .map((part) => part.getBoundingClientRect().left)[0];
            return [".k2-group-label", ".k2-group-row-count", ".k2-btn", ".k2-group-sum, .k2-group-row-meta"].map(left);
          });
      for (const px of [1200, 800]) {
        await pane(page, px);
        const found = await parts();
        expect([px, ...found]).toEqual([px, ...found.toSorted((a, b) => a! - b!)]);
      }
    }),
  stepsMs,
);

test(
  "assistive technology hears the name of the column with each sum, and the same amount once",
  () =>
    withPage({}, async (page) => {
      const head = page.locator("tr[data-group]").first().getByRole("cell");
      expect(await head.count()).toBe(1);
      await pane(page, 1200);
      expect((await head.innerText()).replace(/\s+/g, " ")).toMatch(/^Overdue 3 Remind all We receive: ?474.00 € We pay: ?237.00 € ?$/);
      await pane(page, 800);
      expect((await head.innerText()).replace(/\s+/g, " ")).toMatch(/^Overdue 3 Remind all Amount: ?237.00 € ?$/);
      // no amount of a column that does not show
      expect(await page.getByText("We receive:").filter({ visible: true }).count()).toBe(0);
    }),
  stepsMs,
);

test(
  "while the rows load again the sums keep their place under a bar, and new rows bring new elements nowhere else",
  () =>
    withPage({ virtual: true }, async (page) => {
      await pane(page, 1200);
      const places = () =>
        page.evaluate(() =>
          [...document.querySelectorAll(".k2-group-sum")].map((sum) => {
            const box = sum.getBoundingClientRect();
            return [box.left, box.top, box.right];
          }),
        );
      const before = await places();
      await page.evaluate(() => window.__sums!.load(true));
      await settled(page);
      expect(await places()).toEqual(before);
      const held = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-group-sum")]
          .filter((sum) => sum.getClientRects().length)
          .map((sum) => [getComputedStyle(sum).visibility, getComputedStyle(sum.querySelector(".k2-skel")!).visibility]),
      );
      expect(held).toEqual(held.map(() => ["hidden", "visible"]));
      expect(held.length).toBeGreaterThan(0);
      await page.evaluate(() => window.__sums!.load(false));
      await page.evaluate(() => window.__sums!.refresh());
      await settled(page);
      await inPlace(page, "loaded");
    }),
  stepsMs,
);

for (const [name, options] of [
  ["a plain table", {}],
  ["check boxes", { select: true }],
  ["a first column that stays", { sticky: true }],
  ["personal columns in a long list", { personal: true, virtual: true }],
] as [string, SumsOptions][])
  test(
    `${name}: the bars of a head that loads stand on the edges of its words and of the bars in the rows`,
    () =>
      withPage(options, async (page) => {
        // with sums up to the end of the table, and with the one text
        for (const ids of [
          ["number", "partner", "receive", "pay"],
          ["number", "partner", "due", "tax"],
        ]) {
          if (!options.personal) await page.evaluate((ids) => window.__sums!.order(ids), ids);
          await pane(page, 1200);
          const words = await page.evaluate(() => {
            const head = document.querySelector("tr[data-group]")!;
            const last = [...head.querySelectorAll(".k2-group-sum, .k2-group-row-meta")]
              .filter((part) => part.getClientRects().length)
              .at(-1)!;
            const range = document.createRange();
            range.selectNodeContents(last);
            return [head.querySelector(".k2-group-toggle")!.getBoundingClientRect().left, range.getBoundingClientRect().right];
          });
          await page.evaluate(() => window.__sums!.load(true));
          await settled(page);
          const bars = await page.evaluate(() => {
            const head = document.querySelector("tr[data-group]")!;
            const shown = [...head.querySelectorAll(".k2-skel")].filter((bar) => bar.getClientRects().length);
            return [shown[0]!.getBoundingClientRect().left, shown.at(-1)!.getBoundingClientRect().right];
          });
          expect(bars.map((edge, index) => Math.abs(edge - words[index]!) <= 1 || [edge, words[index]])).toEqual([true, true]);
          await page.evaluate(() => window.__sums!.load(false));
          await settled(page);
        }
      }),
    stepsMs,
  );

test(
  "the phone form shows the one text at the end and no sum",
  () =>
    withPage(
      { phone: true },
      async (page) => {
        const heads = page.locator(".k2-table-phone .k2-bar[data-group]");
        expect(await heads.count()).toBe(3);
        expect(await heads.first().innerText()).toContain("237.00 € together");
        expect(await page.locator(".k2-group-sum:visible").count()).toBe(0);
      },
      390,
    ),
  stepsMs,
);

if (shots)
  test(
    "picture of a table scrolled sideways, and of one that loads",
    () =>
      withPage({ select: true, every: true }, async (page) => {
        mkdirSync(shots, { recursive: true });
        const clip = { x: 0, y: 0, width: 560, height: 420 };
        await pane(page, 560);
        await page.evaluate(() => {
          for (const at of document.querySelectorAll(".k2-pane > .k2-scroll, .k2-table-scroll")) at.scrollLeft = 220;
        });
        await settled(page);
        await page.screenshot({ path: join(shots, "sums-scrolled.png"), clip });
        await pane(page, 1440);
        await page.evaluate(() => window.__sums!.load(true));
        await settled(page);
        await page.screenshot({ path: join(shots, "sums-loading.png"), clip: { ...clip, width: 1440 } });
      }),
    stepsMs,
  );
if (shots)
  test(
    "picture of a sum near the front that passes the name of its group, and has passed it",
    () =>
      withPage({ select: true, every: true, order: front, sums }, async (page) => {
        mkdirSync(shots, { recursive: true });
        await pane(page, 560);
        for (const left of [130, 300]) {
          await page.evaluate((left) => {
            for (const at of document.querySelectorAll(".k2-pane > .k2-scroll, .k2-table-scroll")) at.scrollLeft = left;
          }, left);
          await settled(page);
          await page.screenshot({ path: join(shots, `sums-passing-${left}.png`), clip: { x: 0, y: 0, width: 560, height: 420 } });
        }
      }),
    stepsMs,
  );
if (shots)
  for (const dark of [false, true])
    for (const width of [1920, 1440, 390])
      test(
        `picture ${width}, ${dark ? "dark" : "light"}`,
        () =>
          withPage(
            { phone: true },
            async (page) => {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(shots, `sums-${width}-${dark ? "dark" : "light"}.png`),
                clip: { x: 0, y: 0, width, height: 560 },
              });
            },
            width,
            dark,
          ),
        stepsMs,
      );
