import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-nav-states.demo";
import { measureV2Layout } from "./testing";

// A sidebar whose places are what a person picks from (test/v2-nav-states.demo.tsx): an entry says what is special about
// it with a sign, a group without entries says so or shows bars of the same height, a notice in the list's place stays
// whole, and on the phone the entries are the page (`phone: "groups"`).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [bundle, markup, browser] = await Promise.all([demoBundle("../v2-nav-states"), serverMarkup("../v2-nav-states"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const box = (page: Page, selector: string, index = 0) =>
  page
    .locator(selector)
    .nth(index)
    .evaluate((element) => {
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    });
const change = async (page: Page, part: Parameters<NonNullable<Window["__navStates"]>>[0]) => {
  await page.evaluate((next) => window.__navStates?.(next), part);
  await settled(page);
};
const problems = async (page: Page) => (await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems;

test("the server draws the signs and the quiet line of an empty group", () => {
  expect(markup).toContain('aria-label="Read only"');
  expect(markup).toContain("None yet");
  expect(markup).toContain('data-phone="groups"');
});

test("a sign stands before the count, every count ends on one edge, and a sign has a name", async () => {
  await withPage(1440, async (page) => {
    const entries = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".k2-ws-side .k2-nav-groups .k2-ni")].map((entry) => {
        const right = (part: string) => entry.querySelector(part)?.getBoundingClientRect().right;
        const left = (part: string) => entry.querySelector(part)?.getBoundingClientRect().left;
        return {
          name: entry.querySelector(".k2-ni-name")?.textContent,
          height: entry.getBoundingClientRect().height,
          right: entry.getBoundingClientRect().right,
          sign: entry.querySelector(".k2-ni-sign")?.getAttribute("aria-label"),
          signRight: right(".k2-ni-sign"),
          countLeft: left(".k2-ni-count"),
          countRight: right(".k2-ni-count"),
        };
      }),
    );
    expect(entries.map(({ name, sign }) => [name, sign])).toEqual([
      ["Anna", undefined],
      ["Handbook", "Chats stay private"],
      ["Archive", "Read only"],
      ["Support", "Chats stay private"],
    ]);
    const [anna, handbook, archive, support] = entries;
    expect([anna!.height, handbook!.height, archive!.height]).toEqual([32, 32, 32]);
    for (const entry of [anna!, handbook!, support!]) expect(entry.right - entry.countRight!).toBe(10);
    expect(archive!.right - archive!.signRight!).toBe(10);
    for (const entry of [handbook!, support!]) expect(entry.countLeft! - entry.signRight!).toBe(10);
    // heard once: the entry's own name where it has one, otherwise its words with the sign
    expect(await page.getByRole("button", { name: "Handbook, chats stay private", exact: true }).count()).toBe(1);
    expect(await page.getByRole("link", { name: "Archive Read only" }).count()).toBe(1);
    expect(await problems(page)).toEqual([]);
  });
}, 20_000);

test("the sign says its words in a tip, and gives way to the menu of its entry", async () => {
  await withPage(1440, async (page) => {
    await hoverInPlace(page.locator(".k2-ni", { hasText: "Archive" }).locator(".k2-ni-sign"));
    await page
      .getByRole("tooltip", { name: "Read only" })
      .or(page.locator('[role="tooltip"]', { hasText: "Read only" }))
      .first()
      .waitFor();
    const support = page.locator(".k2-ni-row", { hasText: "Support" });
    const sign = support.locator(".k2-ni-sign");
    expect(await sign.isVisible()).toBe(true);
    await hoverInPlace(support.locator(".k2-ni-name"));
    await sign.waitFor({ state: "hidden" });
  });
}, 20_000);

for (const width of [1440, 390])
  test(`${width} px: a group without entries says so or shows bars, and its entries then stand where the bars stood`, async () => {
    await withPage(width, async (page) => {
      const height = width === 390 ? 48 : 32;
      const empty = await box(page, ".k2-nav-empty");
      expect(empty.height).toBe(height);
      expect(await page.locator(".k2-nav-empty").innerText()).toBe("None yet");
      await change(page, { loading: true });
      expect(await page.locator(".k2-nav-empty").count()).toBe(0);
      expect(await page.locator(".k2-nav-loading").getByRole("status").textContent()).toBe("Loading agents");
      const bars = [0, 1, 2, 3].map((index) => box(page, ".k2-nav-loading > .k2-skel", index));
      const [first, second] = await Promise.all(bars);
      expect([first!.top, first!.height]).toEqual([empty.top, height]);
      expect(await problems(page)).toEqual([]);
      // entries that are there stay while the group loads again
      await change(page, { shared: ["Invoices", "Stock"] });
      expect(await page.locator(".k2-nav-loading").count()).toBe(0);
      const rows = [await box(page, ".k2-nav-groups > .k2-ni", 3), await box(page, ".k2-nav-groups > .k2-ni", 4)];
      expect(rows.map(({ top }) => top)).toEqual([first!.top, second!.top]);
      expect(await problems(page)).toEqual([]);
    });
  }, 20_000);

for (const width of [1440, 390])
  test(`${width} px: a notice in the place of the list stays whole below many entries, which scroll`, async () => {
    await withPage(width, async (page) => {
      await change(page, { notice: true });
      const few = await box(page, ".k2-nav-list");
      expect(few.top - (await box(page, ".k2-nav-groups")).bottom).toBeLessThanOrEqual(4);
      await change(page, { shared: Array.from({ length: 80 }, (_, index) => `Agent ${index + 1}`) });
      const [side, notice] = [await box(page, ".k2-ws-side"), await box(page, ".k2-nav-list > .k2-notice")];
      expect(notice.height).toBe(few.height);
      expect(notice.bottom).toBeLessThanOrEqual(side.bottom);
      const groups = page.locator(".k2-nav-groups");
      expect(await groups.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
      await page.locator(".k2-ni", { hasText: "Agent 80" }).scrollIntoViewIfNeeded();
      expect((await box(page, ".k2-nav-groups > .k2-ni", 82)).bottom).toBeLessThanOrEqual(notice.top + 1);
      await page.getByRole("button", { name: "Try again" }).click();
    });
  }, 20_000);

test("390 px: the entries are the page, 48 px high with faces of 30 px; an open pane is the page in their place", async () => {
  await withPage(390, async (page) => {
    await change(page, { shared: ["Invoices"] });
    const side = await box(page, ".k2-ws-side");
    expect([side.left, side.right]).toEqual([0, 390]);
    expect(await page.locator(".k2-ws-side .k2-nav-title").isVisible()).toBe(false);
    expect(await page.locator(".k2-ws-side .k2-nav-foot").isVisible()).toBe(false);
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".k2-ws-side .k2-nav-groups > .k2-ni")].map((entry) => {
        const row = entry.getBoundingClientRect();
        const picture = entry.firstElementChild!.getBoundingClientRect();
        const name = entry.querySelector(".k2-ni-name")!.getBoundingClientRect();
        return { left: row.left, right: row.right, height: row.height, centre: picture.left + picture.width / 2, name: name.left };
      }),
    );
    expect(rows.length).toBe(4);
    for (const row of rows) expect(row).toEqual({ left: 8, right: 382, height: 48, centre: 33, name: 56 });
    expect(await page.locator(".k2-ni > .k2-av").first().boundingBox()).toMatchObject({ width: 30, height: 30 });
    expect(await page.locator(".k2-ni > .k2-mk").first().boundingBox()).toMatchObject({ width: 30, height: 30 });
    expect(await problems(page)).toEqual([]);
    await page.getByRole("button", { name: "Anna" }).click();
    await settled(page);
    expect(await page.locator(".k2-ws-side").isVisible()).toBe(false);
    await page.evaluate(() => window.__navStatesOpen?.(false));
    await settled(page);
    expect(await page.locator(".k2-ws-side").isVisible()).toBe(true);
  });
}, 20_000);
