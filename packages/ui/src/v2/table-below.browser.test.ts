import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-below.client";
import type { BelowScene } from "../../test/v2-table-below.fixture";

// `Column.below`, the counterpart of `from` (#7572): at every width of the pane one of the two forms shows, already in
// the server's picture.

const css = readFileSync(join(import.meta.dir, "v2.css"), "utf8");
const root = mkdtempSync(join(tmpdir(), "table-below-"));
let browser: Browser;
let client: string;
let render: typeof import("../../test/v2-table-below.server").render;
beforeAll(async () => {
  const file = join(root, "render.js");
  await Bun.write(file, await bundleV2Entry("v2-table-below.server.tsx", "ssr"));
  ({ render } = await import(file));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-below.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

/** The width of the pane itself, to half a pixel. */
const pane = async (page: Page, px: number) => {
  await page.evaluate((width) => {
    const element = document.querySelector<HTMLElement>(".k2-pane");
    element!.style.cssText = `flex:none;width:${width}px`;
  }, px);
  await settled(page);
};

/** Per table: the heads that show, and every way the table does not fit its own columns. */
const tables = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll<HTMLTableElement>("table.k2-table")].map((table) => {
        const shows = (element: Element) => element.getClientRects().length > 0;
        const heads = [...table.querySelectorAll<HTMLElement>("thead th")].filter(shows);
        const titles = heads.map((head) => head.textContent?.trim() ?? "");
        const label = table.getAttribute("aria-label")!;
        // the phone form stands in place of the table
        if (!heads.length) return [label, { titles, broken: [] }];
        const right = heads.at(-1)!.getBoundingClientRect().right;
        const broken: string[] = [];
        for (const row of table.querySelectorAll<HTMLTableRowElement>("tbody > tr:not(.k2-virtual-gap)")) {
          const cells = [...row.cells].filter(shows);
          const end = cells.at(-1)!.getBoundingClientRect().right;
          // a group, a detail and "more" span the table; every other row has a cell below each head
          const spans = cells.length === 1;
          if (!spans && cells.length !== heads.length) broken.push(`${cells.length} cells: ${row.textContent}`);
          if (Math.abs(end - right) > 0.6) broken.push(`ends at ${end}, heads at ${right}: ${row.textContent}`);
        }
        if (Math.abs(table.getBoundingClientRect().right - right) > 0.6) broken.push("heads end before the table");
        return [label, { titles, broken }];
      }),
    ),
  );

const withPage = async (scene: BelowScene, options: { width?: number; stored?: unknown }, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: options.width ?? 1600, height: 900 } });
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    if (options.stored)
      await page
        .context()
        .addCookies([
          { name: "k2_table_layouts", value: encodeURIComponent(JSON.stringify({ documents: options.stored })), url: "http://below.test" },
        ]);
    await page.route("http://below.test/**", async (route) => {
      // cookie-store: WebKit leaves the header out of an intercepted request, so the browser's jar supplies it.
      const cookie = (await page.context().cookies(route.request().url())).map(({ name, value }) => `${name}=${value}`).join("; ");
      const sent = render(scene, cookie);
      await route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8">${sent.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex;flex-direction:column}#root>.k2-ws{flex:1;min-height:0}</style></head><body class="k2-ui"><div id="root">${sent.html}</div><script>window.__belowSnapshot=${JSON.stringify(sent.snapshot)}</script></body></html>`,
      });
    });
    await page.goto("http://below.test/");
    await settled(page);
    const before = await tables(page);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__belowReady === true);
    await settled(page);
    // nothing jumps when the script arrives
    expect(await tables(page)).toEqual(before);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

// Each test steps through several widths, which takes longer than the 5 s of a plain test on a busy machine.
const stepsMs = 30_000;

const one = ["Number", "Partner", "Amount"];
const two = ["Number", "Partner", "We receive", "We pay"];
const shown = (titles: string[]) => ({ titles, broken: [] });

test(
  "at every width around the number one of the two forms shows, also in groups, trees, long lists and loading rows",
  () =>
    withPage("tables", {}, async (page) => {
      for (const [width, form] of [
        [899, one],
        [899.5, one],
        [900, two],
        [900.5, two],
        [1440, two],
        [400, one],
      ] as const) {
        await pane(page, width);
        const found = await tables(page);
        for (const name of ["Grouped", "Tree", "Long", "Loading"]) expect([width, name, found[name]]).toEqual([width, name, shown(form)]);
        // no pane holds this one: it counts as wide at every width
        expect(found.Paneless).toEqual(shown(two));
      }
    }),
  stepsMs,
);

test(
  "a column with both numbers shows between them, one whose numbers leave no width never, and `drop` still drops",
  () =>
    withPage("tables", {}, async (page) => {
      for (const [width, between, short] of [
        [479.5, false, false],
        [480, false, true],
        [699.5, false, true],
        [700, true, true],
        [899.5, true, true],
        [900, true, false],
        [999.5, true, false],
        [1000, false, false],
      ] as const) {
        await pane(page, width);
        const found = await tables(page);
        const base = ["Number", "Partner"];
        expect([width, found.Between]).toEqual([width, shown(between ? [...base, "Between"] : base)]);
        expect([width, found.Never]).toEqual([width, shown(base)]);
        expect([width, found.Dropped]).toEqual([width, shown(short ? [...base, "Short"] : base)]);
      }
    }),
  stepsMs,
);

test(
  "a press on one head keeps its order in the other form, and the hidden head takes no Tab stop",
  () =>
    withPage("tables", {}, async (page) => {
      const grouped = page.getByRole("table", { name: "Grouped" });
      const sorted = () =>
        grouped.evaluate((table) =>
          [...table.querySelectorAll("th[aria-sort]")]
            .filter((head) => head.getClientRects().length)
            .map((head) => `${head.textContent?.trim()} ${head.getAttribute("aria-sort")}`),
        );
      await pane(page, 800);
      await grouped.getByRole("button", { name: "Amount" }).click();
      await settled(page);
      expect(await sorted()).toEqual(["Amount descending"]);
      await pane(page, 1200);
      expect(await sorted()).toEqual(["We receive descending", "We pay descending"]);
      expect(await grouped.getByRole("button", { name: "Amount" }).count()).toBe(0);
    }),
  stepsMs,
);

test(
  "personal columns follow the same numbers, and the menu keeps a chosen form at every width",
  () =>
    withPage("personal", {}, async (page) => {
      for (const [width, form] of [
        [899.5, one],
        [900, two],
        [800, one],
      ] as const) {
        await pane(page, width);
        expect([width, (await tables(page)).Personal]).toEqual([width, shown(form)]);
      }
      await pane(page, 1200);
      await page.getByRole("button", { name: "Columns" }).click();
      const amount = page.getByRole("checkbox", { name: "Amount" });
      expect(await amount.isChecked()).toBe(false);
      expect(await page.locator(".k2-column-menu").innerText()).toContain("When space is tight");
      await amount.check();
      await settled(page);
      expect((await tables(page)).Personal).toEqual(shown([...one, "We receive", "We pay"]));
      await pane(page, 800);
      expect((await tables(page)).Personal).toEqual(shown(one));
    }),
  stepsMs,
);

test(
  "a phone form counts the width of one form only, and the phone shows the one amount",
  async () => {
    await withPage("phone", {}, async (page) => {
      // Number 110, Partner 200 and Amount 120 make 430 px; with both forms it would be 670
      await pane(page, 600);
      expect((await tables(page)).Phone).toEqual(shown(one));
    });
    await withPage("phone", { width: 390 }, async (page) => {
      expect(await page.locator(".k2-table-phone .k2-row").first().innerText()).toContain("120 €");
      expect(await page.getByRole("table", { name: "Phone" }).count()).toBe(0);
    });
  },
  stepsMs,
);

test(
  "a column that `below` hides adds nothing to the width at which a phone table becomes the list",
  () =>
    withPage("fit", {}, async (page) => {
      const two = shown(["Partner", "Number"]);
      const three = shown(["Partner", "Number", "Amount"]);
      const list = shown([]);
      for (const [width, below500, below750, below900] of [
        [699.5, list, list, list],
        [700, two, list, list],
        [749.5, two, list, list],
        [750, two, two, list],
        [819.5, two, two, list],
        [820, two, two, three],
        [900, two, two, two],
      ] as const) {
        await pane(page, width);
        const found = await tables(page);
        expect([width, found["Below 500"], found["Below 750"], found["Below 900"]]).toEqual([width, below500, below750, below900]);
        // the pair from 500 px on and the one amount below it make the rows at the same width as the pair alone
        expect([width, found.Pair]).toEqual([width, width < 700 ? list : shown(["Partner", "Number", "We receive", "We pay"])]);
      }
    }),
  stepsMs,
);

test(
  "two texts stand beside each other by the columns of the form that shows, with a column of actions and headings in view",
  () =>
    withPage("together", {}, async (page) => {
      const beside = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('table[aria-label^="Amount "]')].map(
            (table) => getComputedStyle(table).getPropertyValue("--k2-pair-on").trim() === "1",
          ),
        );
      // the columns that show plus 80 px: 599 and 719 px with an Amount of 120 px, 879 and 719 px with one of 400 px
      for (const [width, narrow, wideAmount] of [
        [598.5, false, false],
        [599, true, false],
        [719, true, false],
        [878.5, true, false],
        [879, true, true],
        [899.5, true, true],
        [900, true, true],
      ] as const) {
        await pane(page, width);
        expect([width, ...(await beside())]).toEqual([width, narrow, wideAmount]);
      }
      for (const [width, form] of [
        [899.5, ["Number", "Partner", "Amount", "Actions"]],
        [900, ["Number", "Partner", "We receive", "We pay", "Actions"]],
      ] as const) {
        await pane(page, width);
        await page.locator(".k2-pane > .k2-scroll").evaluate((area) => area.scrollTo(0, 600));
        await settled(page);
        expect((await tables(page))["Amount 120"]).toEqual(shown([...form]));
        const [area, head] = await page.evaluate(() => [
          document.querySelector(".k2-pane > .k2-scroll")!.getBoundingClientRect().top,
          document.querySelector("table.k2-table thead th")!.getBoundingClientRect().top,
        ]);
        expect(Math.abs(head! - area!)).toBeLessThanOrEqual(1);
      }
    }),
  stepsMs,
);
