import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-actions.client";

// A table as an app sets one up (test/v2-table-actions.client.tsx). Three faults of one table (22.12.): its column menu,
// at the end of the filter line in the line of the tabs, opened 36 px high and showed its title only; "open" and
// "delete" stood in two columns, one always in sight, and each drew a box of its own in the tint of the row; an editable
// cell lost its tint to its row's.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-table-actions.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>, touch = false, search = "") => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    // an address of its own: the kept columns are a cookie
    await page.route("http://parts.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      }),
    );
    await page.goto(`http://parts.test/${search}`);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const style = (target: Locator, name: string) => target.evaluate((element, key) => getComputedStyle(element).getPropertyValue(key), name);
/** The colour a token paints, as the browser writes it. */
const token = (page: Page, name: string, place = "table") =>
  page.evaluate(
    ([key, at]) => {
      const probe = document.createElement("i");
      probe.style.color = `var(${key})`;
      document.querySelector(at!)!.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    },
    [name, place],
  );
const row = (page: Page, name: string) => page.locator("tbody tr").filter({ hasText: name });

// without a search the filter line stands in the tabs' own line, which sized everything in it as a control
for (const search of ["", "?plain"])
  test(`the column menu${search ? " in the line of the tabs" : " under the tabs"} shows its columns, and a check there hides one`, async () => {
    await withPage(
      1200,
      async (page) => {
        await page.getByRole("button", { name: "Spalten" }).click();
        const menu = page.locator(".k2-column-menu");
        await menu.waitFor();
        await settled(page);
        const inside = await menu.evaluate((element) => {
          const surface = element.closest("[popover]")!.getBoundingClientRect();
          return {
            cut: Math.max(0, Math.round(element.getBoundingClientRect().bottom - surface.bottom)),
            height: Math.round(surface.height),
          };
        });
        expect(inside.cut).toBe(0);
        expect(inside.height).toBeGreaterThan(150);
        const stock = menu.getByRole("checkbox", { name: "Bestand" });
        expect(await stock.isChecked()).toBe(true);
        await stock.click();
        await settled(page);
        expect(await stock.isChecked()).toBe(false);
        expect(await page.getByRole("columnheader", { name: "Bestand" }).count()).toBe(0);
      },
      false,
      search,
    );
  });

test("open and delete stand side by side in one cell and show while the row is in hand", async () => {
  await withPage(1200, async (page) => {
    const first = row(page, "Scharnier");
    const cell = first.locator("[data-row-action]");
    expect(await cell.count()).toBe(1);
    const open = cell.getByRole("link", { name: "Öffnen: Scharnier 90°" });
    const bin = cell.getByRole("button", { name: "Löschen: Scharnier 90°" });
    await page.mouse.move(2, 2);
    await settled(page);
    expect([await style(open, "opacity"), await style(bin, "opacity")]).toEqual(["0", "0"]);
    await hoverInPlace(first, { x: 300, y: 12 });
    await settled(page);
    expect([await style(open, "opacity"), await style(bin, "opacity")]).toEqual(["1", "1"]);
    const [left, right, table] = [await open.boundingBox(), await bin.boundingBox(), await page.locator("table").boundingBox()];
    // 28 px each without a gap, both inside their cell, and the bin's symbol of 16 px ends on the table's edge of 20 px
    expect([left!.width, right!.width]).toEqual([28, 28]);
    expect(right!.x - (left!.x + left!.width)).toBeCloseTo(0, 0);
    expect(left!.x).toBeGreaterThanOrEqual((await cell.boundingBox())!.x);
    const end = await bin.locator(".k2-icon").boundingBox();
    expect(Math.abs(table!.x + table!.width - 20 - (end!.x + end!.width))).toBeLessThanOrEqual(2);
    expect([await style(open, "color"), await style(bin, "color")]).toEqual([
      await token(page, "--k2-blue-ink"),
      await token(page, "--k2-button-danger"),
    ]);
    // the pointer on one of them draws no box in the tint of the row
    for (const action of [open, bin]) {
      await hoverInPlace(action);
      await settled(page);
      expect(await style(action, "background-color")).toBe("rgba(0, 0, 0, 0)");
      expect(await style(action, "border-top-color")).toBe("rgba(0, 0, 0, 0)");
    }
    await bin.click();
    expect(await page.evaluate(() => window.__deeds)).toEqual(["delete:scharnier"]);
    // a row without one of them keeps the other in its place
    const final = row(page, "Griffleiste");
    await hoverInPlace(final, { x: 300, y: 12 });
    await settled(page);
    expect(await final.locator("[data-row-action] :is(a, button)").count()).toBe(1);
    expect((await final.locator("[data-row-action] a").boundingBox())!.x).toBe(left!.x);
    // a click in a row leaves its focus there, but the symbols go with the pointer
    await first.getByRole("checkbox").click();
    await hoverInPlace(final, { x: 300, y: 12 });
    await settled(page);
    expect([await style(open, "opacity"), await style(bin, "opacity")]).toEqual(["0", "0"]);
  });
});

test("beside a row's menu, in a table without column widths, the shortcut takes its own room only", async () => {
  await withPage(
    1200,
    async (page) => {
      const first = row(page, "Scharnier");
      const width = async (part: string) => (await first.locator(part).boundingBox())!.width;
      expect([await width("[data-row-action]"), await width("[data-row-menu]")]).toEqual([36, 44]);
      // the "…" stands clear beside them and fills its cell with the app's tint under the pointer
      const more = first.locator("[data-row-menu] button");
      expect(await style(more, "background-color")).toBe("rgba(0, 0, 0, 0)");
      await hoverInPlace(more);
      await settled(page);
      expect(await style(more, "background-color")).toEndWith("/ 0.14)");
    },
    false,
    "?menu",
  );
});

test("the keyboard reaches both, and they show with the focus", async () => {
  await withPage(1200, async (page) => {
    await page.mouse.move(2, 2);
    const cell = row(page, "Schubladenschiene").locator("[data-row-action]");
    const open = cell.getByRole("link");
    await open.focus();
    await settled(page);
    expect(await style(open, "opacity")).toBe("1");
    await page.keyboard.press("Tab");
    expect(await cell.getByRole("button").evaluate((button) => button === document.activeElement)).toBe(true);
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.__deeds)).toEqual(["delete:schiene"]);
  });
});

test("an editable cell under the pointer takes the blue tint as a whole, over its row's", async () => {
  await withPage(1200, async (page) => {
    const cell = row(page, "Scharnier").locator("td[data-edit-column]");
    const pencil = cell.locator(".k2-cell-edit > .k2-icon");
    await hoverInPlace(cell);
    await settled(page);
    const tint = await page.evaluate(() => {
      const probe = document.createElement("i");
      probe.style.background = "var(--k2-blue-tint)";
      document.querySelector("table")!.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    expect(await style(cell, "background-color")).toBe(tint);
    // the line between the columns stays as in a row at rest, and nothing frames the cell
    for (const part of ["background-image", "box-shadow"])
      expect(await style(cell, part)).toBe(await style(row(page, "Schubladenschiene").locator("td[data-edit-column]"), part));
    expect(await style(pencil, "color")).toBe(await token(page, "--k2-blue-ink"));
    // the neighbour keeps the row's own tint
    expect(await style(row(page, "Scharnier").locator("td").last(), "background-color")).not.toBe(tint);
    // a chosen row has the tint itself and goes one step under the pointer: the cell still stands out from it
    await row(page, "Scharnier").getByRole("checkbox").click();
    await hoverInPlace(cell);
    await settled(page);
    const chosen = await style(row(page, "Scharnier").locator("td").last(), "background-color");
    expect(chosen).not.toBe(tint);
    expect(await style(cell, "background-color")).not.toBe(tint);
    expect(await style(cell, "background-color")).not.toBe(chosen);
  });
});

test("on a touch screen both stay in reach; the phone's row is the link, so only the bin joins the pencil", async () => {
  await withPage(
    1100,
    async (page) => {
      for (const action of await row(page, "Scharnier").locator("[data-row-action] :is(a, button)").all())
        expect(await style(action, "opacity")).toBe("1");
    },
    true,
  );
  await withPage(
    390,
    async (page) => {
      const line = page.locator(".k2-table-phone .k2-row").filter({ hasText: "Scharnier" });
      await line.waitFor();
      expect(await line.locator(".k2-row-end a").count()).toBe(0);
      expect(await line.locator(".k2-row-end button").count()).toBe(2);
      const bin = line.getByRole("button", { name: "Löschen: Scharnier 90°" });
      expect(await style(bin, "color")).toBe(await token(page, "--k2-button-danger", ".k2-table-phone"));
      // a tap leaves the pointer on the button: neither of them draws a box (the pencil last, it opens the editor)
      const plain = async (action: Locator) => {
        await settled(page);
        expect(await style(action, "background-color")).toBe("rgba(0, 0, 0, 0)");
        expect(await style(action, "border-top-color")).toBe("rgba(0, 0, 0, 0)");
      };
      const pencil = line.locator(".k2-row-edit button");
      for (const action of [pencil, bin]) {
        await hoverInPlace(action);
        await plain(action);
      }
      await bin.tap();
      expect(await page.evaluate(() => window.__deeds)).toEqual(["delete:scharnier"]);
      await plain(bin);
      await pencil.tap();
      await plain(pencil);
    },
    true,
  );
});
