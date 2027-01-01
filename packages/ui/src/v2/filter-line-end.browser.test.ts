import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-filter-line-end.client";

// The end of a FilterBar's search line (test/v2-filter-line-end.client.tsx): with nothing in it, what stands last in a
// full line ends on the edge of the table below, as in a bar without an end. "Nothing" is also `end={rows && <Text/>}`,
// a `ListOrder` with nothing to choose, and a `Tools` or an `Inline` that holds nothing. What comes into the end later ends on that edge too, and the search field
// keeps its start and the focus while it does.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-filter-line-end.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 1200 } });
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
    await page.close();
  }
};

/** A case's line: how far what stands last ends before the line's edge, and where its search field stands. */
const line = (page: Page, name: string) =>
  page.locator(`[data-case="${name}"]`).evaluate((each) => {
    const line = each.querySelector<HTMLElement>(".k2-fbar-line") ?? each.querySelector<HTMLElement>(".k2-fbar")!;
    const edge = line.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(line).paddingRight);
    const seen = [...line.querySelectorAll<HTMLElement>(".k2-input, button, .k2-text")]
      .map((part) => part.getBoundingClientRect())
      .filter((box) => box.width > 0);
    const search = line.querySelector(".k2-fbar-search")!.getBoundingClientRect();
    return {
      short: Math.round(edge - Math.max(...seen.map((box) => box.right))),
      height: Math.round(line.getBoundingClientRect().height),
      search: { left: Math.round(search.left), width: Math.round(search.width) },
    };
  });

for (const width of [900, 800])
  test(`${width} px: an empty end takes no room in a full search line`, async () => {
    await withPage(width, async (page) => {
      const without = await line(page, "below-none");
      expect(without.short).toBe(0);
      for (const name of ["false", "show", "order", "tools", "inline", "nested", "later"])
        expect([name, await line(page, `below-${name}`)]).toEqual([name, without]);
      // what stands in the end keeps its place at the edge
      expect((await line(page, "below-count")).short).toBe(0);
    });
  }, 20_000);

test("what comes into the end while someone types ends on the edge, and the field keeps its start, its words and the focus", async () => {
  await withPage(800, async (page) => {
    const field = page.locator('[data-case="below-later"] input[type="search"]');
    const empty = await line(page, "below-later");
    await field.click();
    await page.keyboard.type("La");
    await page.evaluate(() => window.__k2End!(true));
    await page.locator('[data-case="below-later"] .k2-fbar-tail .k2-text').waitFor();
    await settled(page);
    const full = await line(page, "below-later");
    expect(full).toEqual(await line(page, "below-count"));
    expect([full.short, full.search.left]).toEqual([0, empty.search.left]);
    await page.keyboard.type("ger");
    await page.evaluate(() => window.__k2End!(false));
    await page.locator('[data-case="below-later"] .k2-fbar-tail .k2-text').waitFor({ state: "detached" });
    await settled(page);
    expect(await line(page, "below-later")).toEqual(empty);
    expect(await field.inputValue()).toBe("Lager");
    expect(await field.evaluate((input) => input === document.activeElement)).toBe(true);
  });
}, 20_000);
