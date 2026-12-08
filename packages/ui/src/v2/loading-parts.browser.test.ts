import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// `Loading.Text` and `Loading.Lead` in an own drawing (a port's row of a shared inbox: a 32 px sign, a name, a quiet
// line in 12 px): the loading row is exactly as high as the loaded one, each bar as high as a line of the text of its
// place, the lead in its size and corners. Hidden from assistive technology, out of the focus order, said once.

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { Loading } = await import("./index");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");

const port = `
  .inbox { list-style: none; margin: 0; padding: 0; width: 520px; max-width: 100%; }
  .inbox li { display: grid; grid-template-columns: auto minmax(0, 1fr) 64px; align-items: center; column-gap: 12px;
    min-height: 56px; padding: 8px 16px; box-sizing: border-box; }
  .inbox .sign { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 8px; background: #eee; }
  .inbox .words { display: flex; flex-direction: column; min-width: 0; }
  .inbox .name { font-weight: 500; white-space: nowrap; }
  .inbox .from, .inbox .size { font-size: 12px; white-space: nowrap; }
  .inbox .note { font-size: 13px; line-height: 18px; }
  .inbox .size { display: flex; justify-content: flex-end; }
  .inbox .small { display: block; width: 24px; height: 24px; border-radius: 6px; }
`;

const text = (props: Parameters<typeof Loading.Text>[0] = {}) => renderToString(() => createComponent(Loading.Text, props));
const lead = (props: Parameters<typeof Loading.Lead>[0] = {}) => renderToString(() => createComponent(Loading.Lead, props));

// loaded: a sign and words; loading: the same places with their placeholders (the first bar says "loading")
const rows = `<ul class="inbox">
  <li id="loaded"><span class="sign">P</span><span class="words"><span class="name">Lieferschein 2611-0042.pdf</span><span class="from">Lena Hoffmann · heute, 11:53</span></span><span class="size">214 KB</span></li>
  <li id="loading"><span class="sign">${lead()}</span><span class="words">${text({ said: true })}<span class="from">${text({ width: "45%" })}</span></span><span class="size">${text({ width: 40 })}</span></li>
  <li id="wrapped"><span class="sign">P</span><span class="words"><span class="note">Zwei Zeilen<br>einer Notiz</span></span><span class="size"></span></li>
  <li id="wrapped-loading"><span class="sign">${lead({ shape: "round" })}</span><span class="words"><span class="note">${text({ lines: 2 })}</span></span><span class="size"></span></li>
  <li id="plain"><span class="small">${lead()}</span><span class="words">${text()}</span><span class="size"></span></li>
</ul>`;

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (page: Page) => {
  await page.route("http://k2-loading-parts.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><style>${css}</style><style>${port}</style></head><body class="k2-ui">${rows}</body></html>`,
    });
  });
  await page.goto("http://k2-loading-parts.test/");
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
};

/** A box's size and corners, and its parent's width. */
const box = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      width: Math.round(rect.width * 10) / 10,
      height: Math.round(rect.height * 10) / 10,
      radius: style.borderTopLeftRadius,
      parent: Math.round(element.parentElement!.getBoundingClientRect().width * 10) / 10,
    };
  });

for (const width of [1440, 390])
  test(`${width}: a loading row of an own drawing is as high as its loaded row, each bar as high as its text`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 700 } });
    page.setDefaultTimeout(3000);
    try {
      await open(page);
      const height = (id: string) => page.locator(`#${id}`).evaluate((row) => row.getBoundingClientRect().height);
      expect(await height("loading")).toBe(await height("loaded"));
      expect(await height("wrapped-loading")).toBe(await height("wrapped"));
      // each bar takes a line of the text where it stands: the name's line, the quiet 12 px line, a note's two lines
      const line = (selector: string) => page.locator(selector).evaluate((element) => element.getBoundingClientRect().height);
      expect((await box(page, "#loading > .words > [data-k2-part='Loading.Text']")).height).toBe(await line("#loaded .name"));
      expect((await box(page, "#loading .from > [data-k2-part='Loading.Text']")).height).toBe(await line("#loaded .from"));
      expect((await box(page, "#wrapped-loading [data-k2-part='Loading.Text']")).height).toBe(await line("#wrapped .note"));
      // widths: 60 % of its box when not set, a share, pixels
      const name = await box(page, "#loading > .words > [data-k2-part='Loading.Text']");
      expect(name.width).toBeCloseTo(name.parent * 0.6, 0);
      const from = await box(page, "#loading .from > [data-k2-part='Loading.Text']");
      expect(from.width).toBeCloseTo(from.parent * 0.45, 0);
      expect((await box(page, "#loading .size > [data-k2-part='Loading.Text']")).width).toBe(40);
      // a lead fills the box of its place: its size and corners, or round
      expect(await box(page, "#loading .sign > [data-k2-part='Loading.Lead']")).toMatchObject({ width: 32, height: 32, radius: "8px" });
      expect(await box(page, "#wrapped-loading .sign > [data-k2-part='Loading.Lead']")).toMatchObject({
        width: 32,
        height: 32,
        radius: "50%",
      });
      expect(await box(page, "#plain .small > [data-k2-part='Loading.Lead']")).toMatchObject({ width: 24, height: 24, radius: "6px" });
    } finally {
      await page.close();
    }
  });

test("the parts are hidden from assistive technology, take no focus and say loading once", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 700 } });
  page.setDefaultTimeout(3000);
  try {
    await open(page);
    const parts = page.locator("[data-k2-part='Loading.Text'], [data-k2-part='Loading.Lead']");
    expect(await parts.count()).toBe(8);
    expect(await parts.evaluateAll((all) => all.every((part) => part.getAttribute("aria-hidden") === "true"))).toBe(true);
    expect(await page.getByRole("status").count()).toBe(1);
    expect((await page.getByRole("status").textContent())?.trim()).toBeTruthy();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  } finally {
    await page.close();
  }
});
