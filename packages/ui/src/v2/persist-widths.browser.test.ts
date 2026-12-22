import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled, storedCookie } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-persist-widths.client";
import type { WidthsSnapshot } from "../../test/v2-persist-widths.fixture";
import { readTableLayout } from "./table-layout";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
let client: string;
let render: (cookie: string, virtual?: boolean) => { html: string; script: string; snapshot: WidthsSnapshot };
beforeAll(async () => {
  const server = resolve(mkdtempSync(resolve(tmpdir(), "k2-widths-")), "_ssr/server.js");
  await Bun.write(server, await bundleV2Entry("v2-persist-widths.server.tsx", "ssr"));
  ({ render } = await import(server));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-persist-widths.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const geometry = (page: Page) =>
  page.evaluate(() => [
    document.querySelector('.k2-pane[aria-label="Orders"]')!.getBoundingClientRect().width,
    document.querySelector("tbody tr:not(.k2-virtual-gap) td")!.getBoundingClientRect().width,
  ]);

const open = async (attached: boolean, virtual = false) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  const errors = pageErrors(page);
  await page.route("http://widths.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
    // WebKit's intercepted request omits Cookie. Use the actual browser jar to supply the server loader's header.
    // cookie-store: This is the server request header; client writes have been awaited with storedCookie before reload.
    const cookie = (await page.context().cookies(route.request().url())).map(({ name, value }) => `${name}=${value}`).join("; ");
    const sent = render(cookie, virtual);
    await route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><head>${sent.script}<link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sent.html}</div><script>window.__widthsSnapshot=${JSON.stringify(sent.snapshot)}</script></body></html>`,
    });
  });
  const load = async () => {
    await page.goto(`http://widths.test/${attached ? "?attach" : ""}`);
    // settled: the server's first frame before hydration is the subject of this comparison.
    const before = await geometry(page);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__widthsReady === true);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await settled(page);
    expect(await geometry(page)).toEqual(before);
    return before;
  };
  await load();
  return { page, errors, load };
};

for (const virtual of [false, true])
  for (const attached of [false, true])
    test(`${virtual ? "virtual" : "ordinary"} ${attached ? "attached server frame" : "hydrated island"}: dragged pane and column widths survive reload with the server geometry`, async () => {
      const { page, errors, load } = await open(attached, virtual);
      try {
        const before = await geometry(page);
        for (const selector of ['.k2-grip[aria-label="Orders"]', '.k2-cgrip[aria-label="Item"]']) {
          const box = await page.locator(selector).boundingBox();
          if (!box) throw new Error(`Missing grip ${selector}`);
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.down();
          await page.mouse.move(box.x + box.width / 2 + 72, box.y + box.height / 2, { steps: 4 });
          await page.mouse.up();
          await settled(page);
        }
        const dragged = await geometry(page);
        expect(dragged[0]).toBeGreaterThan(before[0]!);
        expect(dragged[1]).toBeGreaterThan(before[1]!);
        const cookies = await Promise.all(["k2_table_layouts", "k2_widths_orders"].map((name) => storedCookie(page, name)));
        expect(cookies.map((cookie) => cookie?.name)).toEqual(["k2_table_layouts", "k2_widths_orders"]);
        expect(await load()).toEqual(dragged);
        if (virtual && !attached) {
          expect(await page.locator("tbody tr[data-virtual-index]").count()).toBeLessThan(100);
          await page.locator(".k2-table-scroll").evaluate((scroller) => {
            scroller.scrollTop = scroller.scrollHeight;
          });
          await page.waitForFunction(() => document.querySelector('tbody tr[data-virtual-index="99"]'));
          expect(await geometry(page)).toEqual(dragged);
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });

for (const attached of [false, true])
  test(`${attached ? "attached server frame" : "hydrated island"}: a double click and Enter put the widths back and forget them, so the next page starts from the defaults`, async () => {
    const { page, errors, load } = await open(attached, false);
    try {
      const defaults = await geometry(page);
      const grips = ['.k2-grip[aria-label="Orders"]', '.k2-cgrip[aria-label="Item"]'];
      for (const selector of grips) {
        const box = await page.locator(selector).boundingBox();
        if (!box) throw new Error(`Missing grip ${selector}`);
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 72, box.y + box.height / 2, { steps: 4 });
        await page.mouse.up();
        await settled(page);
      }
      const dragged = await geometry(page);
      expect(dragged).not.toEqual(defaults);
      // WebKit keeps a cookie a moment after the page wrote it: the store agrees with the page before the reload
      const split = await storedCookie(page, "k2_widths_orders");
      expect(JSON.parse(decodeURIComponent(split?.value ?? "[]"))).toEqual([dragged[0]]);
      const table = await storedCookie(page, "k2_table_layouts");
      expect(readTableLayout(`k2_table_layouts=${table?.value}`, "order-lines")?.widths?.item).toBe(dragged[1]);
      expect(await load()).toEqual(dragged);
      // the pane's grip by a double click, the column's by Enter
      await page.locator(grips[0]!).dblclick();
      await page.locator(grips[1]!).focus();
      await page.keyboard.press("Enter");
      await settled(page);
      expect(await geometry(page)).toEqual(defaults);
      const kept: unknown = JSON.parse(decodeURIComponent((await storedCookie(page, "k2_widths_orders"))?.value ?? "[]"));
      expect(Array.isArray(kept) && kept.every((value) => value === null)).toBe(true);
      expect(await storedCookie(page, "k2_table_layouts")).toBeUndefined();
      expect(await load()).toEqual(defaults);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("the attached frame keeps the chosen pair when a compressed column reaches its declared size", async () => {
  const { page, load, errors } = await open(true);
  try {
    await page.context().addCookies([
      {
        name: "k2_table_layouts",
        value: encodeURIComponent(JSON.stringify({ "order-lines": { widths: { item: 740 } } })),
        url: "http://widths.test",
      },
    ]);
    await load();
    const widths = () => page.locator("thead th").evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
    const [item, state, ...others] = await widths();
    expect(item).toBeGreaterThan(220);
    const grip = page.locator('.k2-cgrip[aria-label="Item"]');
    const box = (await grip.boundingBox())!;
    const start = box.x + box.width / 2;
    await page.mouse.move(start, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(start + 220 - item!, box.y + 10);
    await page.mouse.up();
    await settled(page);
    const expected = [220, state! + item! - 220, ...others];
    expect(await widths()).toEqual(expected);
    const cookie = await storedCookie(page, "k2_table_layouts");
    expect(readTableLayout(`k2_table_layouts=${cookie?.value}`, "order-lines")?.widths?.item).toBe(220);
    await load();
    expect(await widths()).toEqual(expected);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("malformed cookies fall back to both defaults before hydration", async () => {
  const { page, load, errors } = await open(false);
  try {
    const defaults = await geometry(page);
    await page.context().addCookies([
      { name: "k2_widths_orders", value: "%broken", url: "http://widths.test" },
      { name: "k2_table_layouts", value: encodeURIComponent('["wide"]'), url: "http://widths.test" },
    ]);
    expect(await load()).toEqual(defaults);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

for (const attached of [false, true])
  test(`${attached ? "attached server frame" : "hydrated island"}: a grip after the flexible column follows the pointer and keeps the far edge still`, async () => {
    const { page, errors, load } = await open(attached);
    try {
      const edges = () =>
        page.locator("thead th").evaluateAll((heads) => {
          const [item, , code, type, location, open] = heads.map((head) => head.getBoundingClientRect());
          return {
            item: item!.width,
            code: code!.width,
            type: type!.width,
            start: location!.left,
            width: location!.width,
            end: open!.left,
          };
        });
      const before = await edges();
      const grip = page.locator("thead th").nth(3).locator(".k2-cgrip");
      const box = await grip.boundingBox();
      if (!box) throw new Error("Missing grip between Type and Location");
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 48, y, { steps: 4 });
      await page.mouse.up();
      await settled(page);
      const dragged = { ...before, type: before.type - 48, start: before.start - 48, width: before.width + 48 };
      expect(await edges()).toEqual(dragged);
      expect(await grip.getAttribute("aria-label")).toBe("Type");
      expect(await page.locator("thead th").last().locator(".k2-cgrip").count()).toBe(0);
      await storedCookie(page, "k2_table_layouts");
      await load();
      expect(await edges()).toEqual(dragged);
      await grip.press("ArrowRight");
      await settled(page);
      expect(await edges()).toEqual({ ...dragged, type: dragged.type + 8, start: dragged.start + 8, width: dragged.width - 8 });
      await grip.press("Enter");
      await settled(page);
      expect(await edges()).toEqual(before);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

for (const attached of [false, true])
  test(`all head grips show just their dots and stop at the flexible edge (${attached ? "attached" : "island"})`, async () => {
    const { page, errors } = await open(attached);
    try {
      const heads = page.locator("thead th");
      const geometry = () =>
        heads.evaluateAll((cells) =>
          cells.map((c) => {
            const box = c.getBoundingClientRect();
            return [box.left, box.width];
          }),
        );
      const before = await geometry();
      await hoverInPlace(heads.last());
      await settled(page);
      const grips = page.locator(".k2-cgrip");
      expect(await grips.count()).toBeGreaterThan(1);
      expect(
        await grips.evaluateAll((list) =>
          list.every((el) => {
            const dots = getComputedStyle(el, "::before");
            return (
              getComputedStyle(el).opacity === "1" &&
              dots.boxShadow === "none" &&
              dots.backgroundColor === "rgba(0, 0, 0, 0)" &&
              dots.backgroundImage.includes("radial-gradient")
            );
          }),
        ),
      ).toBe(true);
      const grip = grips.first();
      await grip.press("End");
      await settled(page);
      const limit = await geometry();
      expect(limit.slice(2)).toEqual(before.slice(2));
      expect(limit[0]![1]!).toBeGreaterThan(before[0]![1]!);
      await grip.press("Shift+ArrowRight");
      await settled(page);
      expect(await geometry()).toEqual(limit);
      const box = await grip.boundingBox();
      if (!box) throw new Error("Missing drag handle");
      await page.mouse.move(box.x + 4, box.y + 6);
      await page.mouse.down();
      await page.mouse.move(box.x + 320, box.y + 6, { steps: 4 });
      await page.mouse.up();
      await settled(page);
      expect(await geometry()).toEqual(limit);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
