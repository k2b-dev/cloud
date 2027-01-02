import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-deed.client";

// A row with an amount and a deed beside its two lines left 53 px for its name in a column of 379 px, and grew to 192 px.
// Where less than 160 px would stay for the name, the deed goes below the text (row-deed.ts).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; } #root { width: var(--column, 379px); height: 1400px; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-deed.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (options: { hasTouch?: boolean }, run: (page: Page) => Promise<void>) => {
  // a wide window: only the column is narrow
  const context = await browser.newContext({ viewport: { width: 1440, height: 1400 }, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const column = async (page: Page, width: number) => {
  await page.evaluate((width) => document.getElementById("root")!.style.setProperty("--column", `${width}px`), width);
  // the rows place their deeds a frame after their new width, and a virtual list measures them in the next ones
  await page.evaluate(async () => {
    for (let frame = 0; frame < 8; frame++) await new Promise((done) => requestAnimationFrame(done));
  });
  await settled(page);
};

const rows = (page: Page) =>
  page.locator(".k2-row[data-action]").evaluateAll((all) =>
    all.map((row) => {
      const box = (selector: string) => row.querySelector(selector)?.getBoundingClientRect();
      const [outer, name, second, button, amount] = [
        row.getBoundingClientRect(),
        box(":scope > .k2-row-l1")!,
        box(":scope > .k2-row-l2")!,
        box(".k2-btn")!,
        box(":scope > .k2-row-time"),
      ];
      const below = row.hasAttribute("data-deed-below");
      // what the name would have beside the deed
      row.removeAttribute("data-deed-below");
      const beside = row.querySelector(":scope > .k2-row-l1")!.getBoundingClientRect().width;
      row.toggleAttribute("data-deed-below", below);
      return {
        below,
        beside,
        name: name.width,
        height: outer.height,
        under: button.top >= second.bottom,
        amountBeside: !amount || (amount.left >= name.right && amount.top < name.bottom),
        inside: button.right <= outer.right + 0.5 && button.bottom <= outer.bottom + 0.5,
      };
    }),
  );

test("the deed goes below the text where less than 160 px would stay for the name", async () => {
  await withPage({}, async (page) => {
    const seen = new Set<boolean>();
    for (let width = 280; width <= 480; width += 10) {
      await column(page, width);
      for (const [index, row] of (await rows(page)).entries()) {
        const at = `column ${width} px, row ${index}`;
        seen.add(row.below);
        expect({ at, below: row.below, under: row.under, inside: row.inside, amountBeside: row.amountBeside }).toEqual({
          at,
          below: row.beside < 160,
          under: row.beside < 160,
          inside: true,
          amountBeside: true,
        });
      }
    }
    expect(seen.size).toBe(2);
    // the numbers of the report: the name keeps its room, and the row no longer towers
    await column(page, 379);
    const first = (await rows(page))[0]!;
    expect(first.name).toBeGreaterThanOrEqual(160);
    expect(first.height).toBeLessThan(120);
  });
}, 30_000);

test("a row at the border stays where it is, and a changed amount places its deed anew", async () => {
  await withPage({}, async (page) => {
    const first = () => page.locator(".k2-row").first();
    // the widest column in which the first row's deed goes below, to the pixel
    let width = 280;
    let beside = 600;
    while (beside - width > 1) {
      const half = Math.floor((width + beside) / 2);
      await column(page, half);
      if ((await first().getAttribute("data-deed-below")) === null) beside = half;
      else width = half;
    }
    for (const at of [width, width + 1, width]) {
      await column(page, at);
      const turns = await first().evaluate(async (row) => {
        let turns = 0;
        let below = row.hasAttribute("data-deed-below");
        // a measurement takes the mark off and puts it back at once; only what stays counts
        const watch = new MutationObserver(() => {
          if (below !== row.hasAttribute("data-deed-below")) turns++;
          below = row.hasAttribute("data-deed-below");
        });
        watch.observe(row, { attributeFilter: ["data-deed-below"] });
        for (let frame = 0; frame < 10; frame++) await new Promise((done) => requestAnimationFrame(done));
        watch.disconnect();
        return turns;
      });
      expect(turns).toBe(0);
      expect((await first().getAttribute("data-deed-below")) !== null).toBe(at === width);
    }
    await page.evaluate(() => window.__k2RowAmount?.("7 €"));
    await column(page, width);
    expect(await first().getAttribute("data-deed-below")).toBeNull();
  });
}, 30_000);

test("a row with room keeps its two lines, and a virtual list makes room for a taller row", async () => {
  await withPage({}, async (page) => {
    await column(page, 900);
    for (const row of await rows(page)) expect(row.below).toBe(false);
    expect((await rows(page))[0]!.height).toBe(53);
    await column(page, 330);
    const slots = await page.locator(".k2-virtual-item").evaluateAll((all) =>
      all.map((slot) => {
        const box = slot.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, row: slot.firstElementChild!.getBoundingClientRect().height };
      }),
    );
    for (const [index, slot] of slots.entries()) {
      expect(slot.bottom - slot.top).toBeGreaterThanOrEqual(slot.row);
      if (index) expect(slot.top).toBeGreaterThanOrEqual(slots[index - 1]!.bottom - 0.5);
    }
  });
});

test("a changed amount makes room in a virtual list too, at the same width", async () => {
  await withPage({}, async (page) => {
    await column(page, 420);
    const first = page.locator(".k2-virtual-item .k2-row").first();
    for (const [amount, below] of [
      ["7 €", false],
      ["1.234.567.890,00 €", true],
    ] as const) {
      await page.evaluate((amount) => window.__k2RowAmount?.(amount), amount);
      await column(page, 420);
      expect((await first.getAttribute("data-deed-below")) !== null).toBe(below);
      const [one, two] = await page
        .locator(".k2-virtual-item")
        .evaluateAll((all) => all.slice(0, 2).map((slot) => slot.getBoundingClientRect().toJSON()));
      const row = (await first.boundingBox())!;
      expect(one!.height).toBeGreaterThanOrEqual(row.height - 0.5);
      expect(two!.top).toBeGreaterThanOrEqual(one!.bottom - 0.5);
    }
  });
});

test("on a touch screen the deed below the text takes a finger's 44 px", async () => {
  await withPage({ hasTouch: true }, async (page) => {
    await column(page, 330);
    const hit = await page
      .locator(".k2-row[data-deed-below] .k2-btn")
      .first()
      .evaluate((button) => {
        const box = button.getBoundingClientRect();
        const [x, middle] = [box.left + box.width / 2, box.top + box.height / 2];
        const at = (y: number) => document.elementFromPoint(x, y)?.closest(".k2-btn") === button;
        return { above: at(middle - 21), below: at(middle + 21) };
      });
    expect(hit).toEqual({ above: true, below: true });
  });
});

const below = (page: Page, list: string) =>
  page.getByRole("list", { name: list }).locator(".k2-row").first().getAttribute("data-deed-below");

test("a shorter end or a lead beside it places a deed anew at the same width", async () => {
  await withPage({}, async (page) => {
    await column(page, 400);
    expect(await below(page, "Mit Ende")).not.toBeNull();
    await page.evaluate(() => window.__k2RowEnd?.("x"));
    await column(page, 400);
    expect(await below(page, "Mit Ende")).toBeNull();
    // the widest column in which the deed of the row without a lead goes below, and one pixel more
    let narrow = 280;
    let wide = 600;
    while (wide - narrow > 1) {
      const half = Math.floor((narrow + wide) / 2);
      await column(page, half);
      if ((await below(page, "Mit Zeichen")) === null) wide = half;
      else narrow = half;
    }
    await column(page, wide);
    expect(await below(page, "Mit Zeichen")).toBeNull();
    // the room for another row's lead takes it from the name, while the row keeps its size
    await page.evaluate(() => window.__k2RowLead?.());
    await column(page, wide);
    expect(await below(page, "Mit Zeichen")).not.toBeNull();
  });
}, 30_000);

test("the rows are measured together, not one after the other", async () => {
  await withPage({}, async (page) => {
    await column(page, 900);
    // how many deeds still stand below at each read of a name's width: none, when all marks come off before any read
    await page.evaluate(() => {
      const seen: number[] = [];
      const read = window.getComputedStyle.bind(window);
      window.getComputedStyle = (element, pseudo) => {
        // all-forms: every mark counts, drawn or not, since each one is a layout the measurement did not batch
        if (element.classList.contains("k2-row-l1")) seen.push(document.querySelectorAll(".k2-row[data-deed-below]").length);
        return read(element, pseudo);
      };
      Object.assign(window, { __k2Reads: seen });
    });
    for (const width of [330, 331]) await column(page, width);
    const reads = await page.evaluate(() => (window as Window & { __k2Reads?: number[] }).__k2Reads ?? []);
    expect(reads.length).toBeGreaterThan(10);
    expect(Math.max(...reads)).toBe(0);
  });
}, 30_000);
