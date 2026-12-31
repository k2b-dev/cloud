import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-layout.client";
import { readTableLayout, type TableLayoutValue } from "./table-layout";

const css = readFileSync(join(import.meta.dir, "v2.css"), "utf8");
const root = mkdtempSync(join(tmpdir(), "table-columns-"));
let browser: Browser;
let bundle: string;
let render: typeof import("../../test/v2-table-layout.server").render;
beforeAll(async () => {
  const file = join(root, "render.js");
  await Bun.write(file, await bundleV2Entry("v2-table-layout.server.tsx", "ssr"));
  ({ render } = await import(file));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-layout.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

const measure = (page: Page) =>
  page.evaluate(() => {
    const table = document.querySelector("table")!;
    const place = table.parentElement!;
    const cells = [...table.querySelectorAll("thead th")].filter((cell) => cell.getClientRects().length);
    return {
      titles: cells.map((cell) => cell.textContent),
      widths: cells.map((cell) => Math.round(cell.getBoundingClientRect().width)),
      grips: cells.filter((cell) => cell.querySelector(".k2-cgrip")?.getClientRects().length).map((cell) => cell.textContent),
      space: place.clientWidth,
      width: table.offsetWidth,
      phone: document.querySelector(".k2-table-phone")!.getClientRects().length > 0,
      overflow: Math.max(document.documentElement.scrollWidth - innerWidth, place.scrollWidth - place.clientWidth),
    };
  });
const stored = async (page: Page) => readTableLayout(await page.evaluate(() => document.cookie), "stock");
const fixture = async (width: number, run: (page: Page) => Promise<void>, initial?: TableLayoutValue, touch = false) => {
  const page = await browser.newPage({ viewport: { width, height: 760 }, hasTouch: touch, reducedMotion: "reduce" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    if (initial)
      await page.context().addCookies([
        {
          name: "k2_table_layouts",
          value: encodeURIComponent(JSON.stringify({ stock: initial })),
          url: "http://layout.test",
        },
      ]);
    await page.route("http://layout.test/**", async (route) => {
      // WebKit omits the Cookie header from intercepted requests.
      // cookie-store: the browser jar supplies the request header for this SSR fixture.
      const header = (await page.context().cookies(route.request().url())).map(({ name, value }) => `${name}=${value}`).join("; ");
      const server = render(header);
      await route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head>${server.script}<style>${css}
          html,body { margin:0;height:100% } #root { position:fixed;inset:0;display:flex }
          </style></head><body class="k2-ui"><div id="root">${server.html}</div>
          <script>window.__layoutInitial=${JSON.stringify(server.initial)}</script></body></html>`,
      });
    });
    await page.goto("http://layout.test/");
    await settled(page);
    const before = await measure(page);
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    expect(await measure(page)).toEqual(before);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const motion of ["no-preference", "reduce"] as const)
  test(`only the requested arrow signals a slow sort after 200 ms, motion ${motion}`, () =>
    fixture(1440, async (page) => {
      await page.emulateMedia({ reducedMotion: motion });
      const sort = page.getByRole("button", { name: "Location", exact: true });
      await sort.focus();
      await settled(page);
      const first = await measure(page);
      const read = () =>
        sort.evaluate((button) => {
          const icon = button.querySelector(".k2-icon")!;
          return {
            focused: button === document.activeElement,
            busy: button.getAttribute("aria-busy"),
            sorted: button.closest("th")!.getAttribute("aria-sort"),
            arrow: icon.getAttribute("data-name"),
            motion: getComputedStyle(icon).animationName,
            progress: button.hasAttribute("data-sorting"),
          };
        });
      const original = await read();
      expect(original).toMatchObject({ focused: true, arrow: "arrow-up", progress: false, motion: "none", busy: null });
      await page.clock.install({ time: new Date("2026-03-02T09:00:00Z") });
      await page.clock.pauseAt(new Date("2026-03-02T09:01:00Z"));
      await page.keyboard.press("Enter");
      await page.clock.runFor(170);
      await page.keyboard.press("Enter");
      await page.clock.runFor(170);
      await page.keyboard.press("Enter");
      await page.clock.runFor(199);
      // settled: inspect the last millisecond before the delayed arrow, with the clock paused.
      expect(await read()).toEqual({ ...original, busy: "true" });
      await page.clock.runFor(1);
      // settled: the first frame at exactly 200 ms must change only the arrow.
      expect(await read()).toEqual({
        ...original,
        busy: "true",
        progress: true,
        motion: motion === "reduce" ? "none" : "k2-sort-pulse",
        arrow: "arrow-down",
      });
      // settled: check for a layout shift on that same frame.
      expect(await measure(page)).toEqual(first);
      await page.clock.runFor(300);
      await page.clock.resume();
      await settled(page);
      expect(await read()).toEqual({ ...original, arrow: "arrow-down", sorted: "descending" });
      expect(await measure(page)).toEqual(first);
    }));

test("a saved width yields only after automatic widths, comes back with room and never limits the table", () =>
  fixture(
    1024,
    async (page) => {
      const wide = await measure(page);
      expect(wide.width).toBe(wide.space);
      expect(wide.widths).toEqual([44, 180, wide.space - 638, 140, 110, 120, 44]);
      expect(wide.overflow).toBe(0);
      await page.setViewportSize({ width: 1440, height: 760 });
      await settled(page);
      const larger = await measure(page);
      expect(larger.widths.slice(2)).toEqual([410, 160, 150, 150, 44]);
      expect(larger.width).toBe(larger.space);
      await page.setViewportSize({ width: 760, height: 760 });
      await settled(page);
      const narrow = await measure(page);
      expect(narrow.widths).toEqual([44, narrow.space - 398, 160, 150, 44]);
      expect(narrow.grips).toEqual(["Product", "Location"]);
      expect(narrow.overflow).toBe(0);
      expect(await stored(page)).toEqual({ widths: { owner: 410 } });
    },
    { widths: { owner: 410 } },
  ));

for (const { width, move, initial } of [
  // The compressed first column reaches its declared 300 px, which still needs priority over automatic widths.
  { width: 1024, move: 120, initial: { widths: { owner: 410 } } },
  // Product shares spare space with Note, which has no declared width.
  { width: 1640, move: 32, initial: undefined },
])
  test(`releasing a pair and reloading preserve the preview and every other column at ${width} px`, () =>
    fixture(
      width,
      async (page) => {
        const before = await measure(page);
        const expected = [...before.widths];
        expected[1] = before.widths[1]! + move;
        expected[2] = before.widths[2]! - move;
        const grip = page.getByRole("separator", { name: "Product" });
        const box = (await grip.boundingBox())!;
        const start = box.x + box.width / 2;
        await page.mouse.move(start, box.y + 10);
        await page.mouse.down();
        await page.mouse.move(start + move, box.y + 10);
        await settled(page);
        expect((await measure(page)).widths).toEqual(expected);
        expect(await stored(page)).toEqual(initial);
        await page.mouse.up();
        await settled(page);
        expect((await measure(page)).widths).toEqual(expected);
        expect(await stored(page)).toEqual({ widths: { product: expected[1], owner: expected[2] } });
        await page.reload();
        await settled(page);
        expect((await measure(page)).widths).toEqual(expected);
        await page.addScriptTag({ content: bundle });
        await page.waitForFunction(() => window.__k2Mounted === true);
        await settled(page);
        expect((await measure(page)).widths).toEqual(expected);
        await grip.press("Enter");
        await settled(page);
        expect(await stored(page)).toBeUndefined();
      },
      initial,
    ));

test("an edge moves only its neighbours, stops at both minima and saves on release, never on Escape", () =>
  fixture(1440, async (page) => {
    const grip = page.getByRole("separator", { name: "Owner" });
    const before = await measure(page);
    const box = (await grip.boundingBox())!;
    const start = box.x + box.width / 2;
    await page.mouse.move(start, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(start + 130, box.y + 10);
    await settled(page);
    expect((await measure(page)).widths).toEqual([44, before.widths[1]!, 240, 140, 150, 150, 44]);
    expect(await stored(page)).toBeUndefined();
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await settled(page);
    expect(await measure(page)).toEqual(before);
    expect(await stored(page)).toBeUndefined();
    await page.mouse.move(start, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(start - 40, box.y + 5);
    await settled(page);
    await page.mouse.up();
    await settled(page);
    expect(await stored(page)).toEqual({ widths: { owner: 180, location: 200 } });
    await grip.press("Home");
    await grip.press("ArrowLeft");
    await settled(page);
    expect((await measure(page)).widths).toEqual([44, before.widths[1]!, 120, 260, 150, 150, 44]);
    expect(await grip.getAttribute("aria-valuemax")).toBe("240");
    await grip.press("End");
    await grip.press("ArrowRight");
    await settled(page);
    expect(await measure(page)).toMatchObject({ widths: [44, before.widths[1]!, 240, 140, 150, 150, 44], overflow: 0 });
    await grip.press("Enter");
    await settled(page);
    expect(await stored(page)).toBeUndefined();
    expect(await measure(page)).toEqual(before);
    await grip.press("ArrowRight");
    expect(await stored(page)).toEqual({ widths: { owner: 228, location: 152 } });
    await grip.dblclick();
    expect(await stored(page)).toBeUndefined();
    expect(await page.getByText("Sorts 0").count()).toBe(1);
  }));

test("touch reaches both sides without a preliminary tap and skips a responsive middle column", () =>
  fixture(
    760,
    async (page) => {
      const grip = page.getByRole("separator", { name: "Product" });
      const box = (await grip.boundingBox())!;
      expect([box.width, box.height]).toEqual([42, 46]);
      expect(
        await grip.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return [rect.left + 1, rect.right - 1].every((x) => document.elementFromPoint(x, rect.top + 8) === el);
        }),
      ).toBe(true);
      const before = await measure(page);
      await grip.press("ArrowLeft");
      await settled(page);
      expect(await measure(page)).toMatchObject({ widths: [44, before.widths[1]! - 8, 168, 150, 44], overflow: 0 });
      await page.getByRole("button", { name: "Location" }).tap();
      expect(await page.getByText("Sorts 1").count()).toBe(1);
    },
    undefined,
    true,
  ));

test("column checks, a hidden sort, reset and the server cookie describe the same layout", () =>
  fixture(1440, async (page) => {
    const open = page.getByRole("button", { name: "Columns", exact: true });
    await open.click();
    expect(await page.getByRole("checkbox", { name: "Product" }).isDisabled()).toBe(true);
    await page.getByRole("checkbox", { name: "Location" }).uncheck();
    await page.getByRole("button", { name: "Done" }).click();
    expect(await stored(page)).toEqual({ hidden: ["location"] });
    expect(await page.getByRole("columnheader", { name: "Location" }).count()).toBe(0);
    await page.getByRole("button", { name: /Show sorted column Location/ }).click();
    expect(await stored(page)).toBeUndefined();
    expect(await page.locator("th[aria-sort]").textContent()).toBe("Location");
    await open.click();
    await page.getByRole("checkbox", { name: "Owner" }).uncheck();
    await page.getByRole("button", { name: "Restore defaults" }).click();
    await page.keyboard.press("Escape");
    expect(await stored(page)).toBeUndefined();
    expect(await open.evaluate((el) => document.activeElement === el)).toBe(true);
  }));

test("explicit columns survive a narrow first paint, the phone rows take over below 660 px", () =>
  fixture(
    760,
    async (page) => {
      const table = await measure(page);
      expect(table.widths.length).toBe(6);
      expect(table.overflow).toBe(0);
      await page.setViewportSize({ width: 390, height: 780 });
      await settled(page);
      expect(await measure(page)).toMatchObject({ phone: true, overflow: 0 });
      expect(await page.locator(".k2-table-phone .k2-row:visible").count()).toBe(2);
    },
    { shown: ["owner"] },
  ));

test("a failed cookie write leaves a working layout, a notice and a retry", () =>
  fixture(1440, async (page) => {
    await page.evaluate(() => {
      Object.defineProperty(document, "cookie", { configurable: true, get: () => "", set: () => {} });
    });
    await page.getByRole("separator", { name: "Owner" }).press("ArrowLeft");
    await settled(page);
    expect((await measure(page)).widths.slice(2, 4)).toEqual([212, 168]);
    expect(await stored(page)).toBeUndefined();
    const retry = page.getByRole("button", { name: "Retry" });
    await retry.waitFor();
    expect(await page.getByText("Column changes not saved.").count()).toBe(1);
    await page.evaluate(() => Reflect.deleteProperty(document, "cookie"));
    await retry.click();
    expect(await stored(page)).toEqual({ widths: { owner: 212, location: 168 } });
    expect(await retry.count()).toBe(0);
  }));

test("an explicitly shown column without a width keeps 52 px for its heading even at the limit", () =>
  fixture(
    700,
    async (page) => {
      const { widths, overflow } = await measure(page);
      expect(widths).toEqual([44, 180, 120, 140, 110, 120, 52, 44]);
      expect(overflow).toBeGreaterThan(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(700);
    },
    { shown: ["owner", "amount", "note"] },
  ));

test("mandatory columns keep their minima, only the table scrolls when explicitly requested columns need more room", () =>
  fixture(
    700,
    async (page) => {
      const { widths, width, overflow, phone } = await measure(page);
      expect(widths).toEqual([44, 180, 120, 140, 110, 120, 44]);
      expect(width).toBe(758);
      expect(overflow).toBeGreaterThan(0);
      expect(phone).toBe(false);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(700);
    },
    { shown: ["owner", "amount"] },
  ));
