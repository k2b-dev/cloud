import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { TableSelectFixtureProps } from "../../test/v2-table-select.fixture";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const fonts = ["onest.css", "tabler.css"]
  .map((name) =>
    readFileSync(resolve(import.meta.dir, "../../dist", name), "utf8").replace(
      /url\((["']?)(\.\/[^"')]+)\1\)/g,
      (_, _quote: string, file: string) =>
        `url(data:font/woff2;base64,${readFileSync(resolve(import.meta.dir, "../../dist", file)).toString("base64")})`,
    ),
  )
  .join("\n");
let browser: Browser;
let bundle: string;
let server: (props?: TableSelectFixtureProps) => { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "ui-table-select-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-table-select.server.tsx", "ssr"));
  ({ render: server } = await import(serverFile));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-select.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`${width} ${dark ? "dark" : "light"}: row presses select while links, controls, unavailable rows and text selection stay independent`, async () => {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        hasTouch: width === 390,
        colorScheme: dark ? "dark" : "light",
      });
      page.setDefaultTimeout(3000);
      const errors = pageErrors(page);
      try {
        const { html, script } = server();
        await page.route("http://ui.test/", (route) =>
          route.fulfill({
            contentType: "text/html; charset=utf-8",
            body: `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
          }),
        );
        await page.goto("http://ui.test/");
        await settled(page);
        const row = width === 390 ? page.locator(".k2-table-phone .k2-row").first() : page.locator(".k2-table tbody tr").first();
        const before = await row.boundingBox();
        await page.addScriptTag({ content: bundle });
        await settled(page);
        expect(await row.boundingBox()).toEqual(before);
        if (width === 390) {
          const opening = row.locator(".k2-row-open");
          await opening.focus();
          await page.evaluate(() => window.__tableRefresh?.());
          await settled(page);
          expect(await opening.evaluate((element) => element === document.activeElement)).toBe(true);
          await opening.press("Enter");
          expect(await page.evaluate(() => window.__tableOpened)).toBe(1);
          await page.evaluate(() => {
            window.__tableOpened = 0;
          });
        }
        const check = row.getByRole("checkbox");
        const background = width === 390 ? row.locator(".k2-row-l2") : row.locator("td").nth(2);
        const picked = () => page.evaluate(() => window.__tablePicked);
        if (width === 390) {
          expect(await row.locator(".k2-row-states").innerText()).toContain("Ready for review");
          expect((await row.boundingBox())!.height).toBeGreaterThan(52);
        }
        if (!dark && process.env.UI_FEATURE_SHOTS) {
          mkdirSync(process.env.UI_FEATURE_SHOTS, { recursive: true });
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `table-select-ready-light-${width}.png`) });
        }
        await background.click();
        expect(await picked()).toEqual(["aurora"]);
        expect(await check.isChecked()).toBe(true);
        expect(await page.evaluate(() => window.__tableOpened)).toBe(0);
        await settled(page);
        expect(await row.locator(".ti-check").evaluate((el) => [...getComputedStyle(el, "::before").content.slice(1, -1)].length)).toBe(1);
        if (!dark && process.env.UI_FEATURE_SHOTS)
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `table-select-picked-light-${width}.png`) });
        await check.press("Space");
        expect(await picked()).toEqual([]);
        await row.getByRole("link", { name: width === 390 ? "Aurora workshop revised" : "Aurora workshop", exact: true }).click();
        expect(await page.evaluate(() => window.__tableOpened)).toBe(1);
        expect(await picked()).toEqual([]);
        if (width === 1440) {
          await row.getByRole("button", { name: "Preview" }).click();
          expect(await page.evaluate(() => window.__tableAction)).toBe(1);
          expect(await picked()).toEqual([]);
        }
        const locked = width === 390 ? page.locator(".k2-table-phone .k2-row").nth(1) : page.locator(".k2-table tbody tr").nth(1);
        await (width === 390 ? locked.locator(".k2-row-l2") : locked.locator("td").nth(2)).click();
        expect(await picked()).toEqual([]);
        await background.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const selection = getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
          selection?.removeAllRanges();
        });
        expect(await picked()).toEqual([]);
        await page.evaluate(() => window.__tableByRow?.(false));
        await settled(page);
        await row.click({ position: { x: 120, y: 35 } });
        expect(await picked()).toEqual([]);
        expect(await page.evaluate(() => window.__tableOpened)).toBe(2);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30000);

test("phone states keep their height during loading and in a bounded virtual window", async () => {
  let page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  let errors = pageErrors(page);
  try {
    const heights: number[][] = [];
    for (const loading of [false, true]) {
      await page.close();
      page = await browser.newPage({ viewport: { width: 390, height: 900 } });
      errors = pageErrors(page);
      const { html, script } = server({ loading });
      await page.setContent(
        `<!doctype html><head>${script}<style>${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root"${loading ? " data-loading" : ""}>${html}</div></body>`,
      );
      await page.addScriptTag({ content: bundle });
      await settled(page);
      const row = page.locator(".k2-table-phone .k2-row").first();
      heights.push(
        await page.locator(".k2-table-phone .k2-row").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height)),
      );
      expect(await row.locator(".k2-row-states").count()).toBe(1);
      expect(errors).toEqual([]);
    }
    expect(heights[0]).toEqual(heights[1]);
    await page.close();
    page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    errors = pageErrors(page);
    const { html, script } = server({ virtual: true });
    await page.setContent(
      `<!doctype html><head>${script}<style>${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root" data-virtual>${html}</div></body>`,
    );
    await page.addScriptTag({ content: bundle });
    await settled(page);
    const slots = page.locator(".k2-table-phone .k2-virtual-item");
    expect(await slots.count()).toBeLessThan(100);
    const boxes = await slots.evaluateAll((elements) =>
      elements.slice(0, 4).map((element) => ({
        top: element.getBoundingClientRect().top,
        bottom: element.getBoundingClientRect().bottom,
        height: element.getBoundingClientRect().height,
        row: element.querySelector(".k2-row")!.getBoundingClientRect().height,
      })),
    );
    expect(boxes.length).toBe(4);
    for (const box of boxes) {
      expect(box.height).toBeGreaterThan(56);
      expect(box.height).toBe(box.row);
    }
    for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.top).toBe(boxes[i - 1]!.bottom);
    await slots.first().locator(".k2-row-l2").click();
    expect(await page.evaluate(() => window.__tablePicked)).toEqual(["project-0"]);
    const scroller = page.locator(".k2-table-phone").locator("xpath=ancestor::div[contains(@class,'k2-scroll')]").first();
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await settled(page);
    await page.waitForFunction(() => {
      const el = document.querySelector(".k2-table-phone")?.closest(".k2-scroll");
      return el && el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
    });
    expect(await slots.last().getAttribute("data-last")).toBe("");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

test("phone title links and buttons hydrate as independent siblings of the opening control", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  const errors = pageErrors(page);
  try {
    const { html, script } = server({ titles: true });
    await page.setContent(
      `<!doctype html><head>${script}<style>${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root" data-titles>${html}</div></body>`,
    );
    expect(await page.locator("a a, a button, button a, button button").count()).toBe(0);
    await page.addScriptTag({ content: bundle });
    await settled(page);
    expect(await page.locator("a a, a button, button a, button button").count()).toBe(0);
    const phone = page.locator(".k2-table-phone");
    await phone.locator('a[href="#independent"]').first().click();
    expect(await page.evaluate(() => window.__tableOpened)).toBe(0);
    await phone.getByRole("button", { name: "Maple books", exact: true }).click();
    expect(await page.evaluate(() => window.__tableAction)).toBe(1);
    expect(await page.evaluate(() => window.__tableOpened)).toBe(0);
    expect(await page.evaluate(() => window.__tablePicked)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

for (const group of [false, true])
  test(`desktop two-line ${group ? "grouped" : "plain"} rows retain their height through refresh loading`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = pageErrors(page);
    try {
      const { html, script } = server({ paired: true, group });
      await page.setContent(
        `<!doctype html><head>${script}<style>${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root" data-paired${group ? " data-grouped" : ""}>${html}</div></body>`,
      );
      await page.addScriptTag({ content: bundle });
      await settled(page);
      const sizes = () => page.locator(".k2-table tbody tr").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
      const before = await sizes();
      expect(before).toContain(52);
      await page.evaluate(() => window.__tableLoading?.(true));
      await settled(page);
      expect(await sizes()).toEqual(before);
      await page.evaluate(() => window.__tableLoading?.(false));
      await settled(page);
      expect(await sizes()).toEqual(before);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);
