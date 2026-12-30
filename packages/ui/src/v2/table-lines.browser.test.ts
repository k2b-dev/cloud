import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled, storedCookie } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-lines.client";
import type { LinesScene } from "../../test/v2-table-lines.fixture";
import { readTableLayout } from "./table-layout";

// The line between two headings moves the two columns beside it and no other, and the column that opens the row takes the
// free width (#7370). The server's picture is compared with the live one, as an island and as markup that
// `attachWorkspaces` brings alive.

const css = readFileSync(join(import.meta.dir, "v2.css"), "utf8");
const root = mkdtempSync(join(tmpdir(), "table-lines-"));
let browser: Browser;
let client: string;
let render: typeof import("../../test/v2-table-lines.server").render;
beforeAll(async () => {
  const file = join(root, "render.js");
  await Bun.write(file, await bundleV2Entry("v2-table-lines.server.tsx", "ssr"));
  ({ render } = await import(file));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-lines.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

type Options = { attach?: boolean; width?: number; dir?: "rtl"; lang?: string; stored?: unknown; context?: BrowserContextOptions };

/** Every column head that shows, per table: its title and its width. */
const tables = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll("table.k2-table")].map((table) => [
        table.getAttribute("aria-label"),
        [...table.querySelectorAll("thead th")]
          .filter((head) => head.getClientRects().length)
          .map((head) => Math.round(head.getBoundingClientRect().width * 100) / 100),
      ]),
    ),
  );
const widths = async (page: Page) => (await tables(page)).Orders!;

const withPage = async (scene: LinesScene, options: Options, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: options.width ?? 1112, height: 700 }, ...options.context });
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    if (options.stored)
      await page
        .context()
        .addCookies([
          { name: "k2_table_layouts", value: encodeURIComponent(JSON.stringify({ lines: options.stored })), url: "http://lines.test" },
        ]);
    await page.route("http://lines.test/**", async (route) => {
      // cookie-store: WebKit leaves the header out of an intercepted request, so the browser's jar supplies it.
      const cookie = (await page.context().cookies(route.request().url())).map(({ name, value }) => `${name}=${value}`).join("; ");
      const sent = render(scene, cookie);
      await route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="${options.lang ?? "en"}" dir="${options.dir ?? "ltr"}"><head>${sent.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sent.html}</div><script>window.__linesSnapshot=${JSON.stringify(sent.snapshot)}</script></body></html>`,
      });
    });
    await page.goto(`http://lines.test/${options.attach ? "?attach" : ""}`);
    await settled(page);
    const before = await tables(page);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__linesReady === true);
    await settled(page);
    expect(await tables(page)).toEqual(before);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const line = (page: Page, name: string) => page.locator(`.k2-cgrip[aria-label="${name}"]`);
/** Where the line behind this heading stands: the end of its cell. */
const at = async (page: Page, name: string) => {
  const box = await line(page, name).boundingBox();
  if (!box) throw new Error(`no line behind ${name}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const press = async (page: Page, name: string, by: number) => {
  const { x, y } = await at(page, name);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by, y, { steps: 5 });
  await settled(page);
};
const sorted = (page: Page) => page.getByText(/^Sorted: /).textContent();
const near = (found: readonly number[], wanted: readonly number[]) => {
  expect(found.length).toBe(wanted.length);
  found.forEach((px, index) => expect(Math.abs(px - wanted[index]!)).toBeLessThanOrEqual(0.51));
};

for (const width of [1352, 1112, 960, 700, 480, 390])
  test(`${width} px: one column takes the free width, by the same rule on the server and live`, () =>
    withPage("rules", { width }, async (page) => {
      const place = await page
        .locator(".k2-table-scroll")
        .first()
        .evaluate((element) => element.clientWidth);
      const wide = place >= 800;
      const free = (others: number, least: number) => Math.max(place - others, least);
      const equal = Math.max(52, Math.min(160, place / 4));
      const found = await tables(page);
      const wanted: Record<string, number[]> = {
        "names none": [free(290, 120), 200, 90],
        "names one": [120, free(210, 200), 90],
        // a wrapping column that declares no width counts with 52 px where the table has too little room
        wraps: [120, free(210, 52), 90],
        "first is fixed": [120, free(210, 200), 90],
        "all are fixed": [free(290, 120), 200, 90],
        "first leaves": wide ? [free(290, 120), 200, 90] : [free(90, 200), 90],
        "named one leaves": wide ? [120, free(210, 200), 90] : [free(90, 120), 90],
        "declares nothing": [place - 3 * equal, equal, equal, equal],
        "small last": [free(252, 120), 200, 52],
        "last leaves": wide ? [free(120, 120), 30, 90] : [free(52, 120), 52],
      };
      expect(Object.keys(found).sort()).toEqual(Object.keys(wanted).sort());
      for (const [label, list] of Object.entries(wanted)) near(found[label]!, list);
      // a place narrower than the declared widths scrolls the table, never the page
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    }));

for (const attach of [false, true]) {
  const way = attach ? "attached markup" : "island";

  test(`${way}: 13 px around the line react and turn it blue; a click there does not sort, one beside it does`, () =>
    withPage("plain", { attach }, async (page) => {
      const { x, y } = await at(page, "Customer");
      const hit = (by: number) =>
        page.evaluate(([px, py]) => document.elementFromPoint(px!, py!)?.closest(".k2-cgrip, th")?.matches(".k2-cgrip"), [x + by, y]);
      expect([await hit(-6), await hit(0), await hit(6)]).toEqual([true, true, true]);
      expect([await hit(-8), await hit(8)]).toEqual([false, false]);
      const ink = () =>
        page.locator(".k2-cgrip").evaluateAll((grips) => grips.map((grip) => getComputedStyle(grip, "::before").backgroundColor));
      const none = "rgba(0, 0, 0, 0)";
      expect(await ink()).toEqual([none, none, none, none]);
      await page.mouse.move(x, y);
      await settled(page);
      expect(await ink()).toEqual([none, "rgb(37, 99, 235)", none, none]);
      expect(await line(page, "Customer").evaluate((grip) => getComputedStyle(grip).cursor)).toBe("col-resize");
      // the two lines beside a column of 52 px keep areas of their own
      const next = await at(page, "No");
      expect(next.x - x).toBe(52);
      expect(await hit(26)).toBe(false);
      const before = await widths(page);
      await page.mouse.click(x, y);
      await page.mouse.click(x + 5, y);
      await settled(page);
      expect(await widths(page)).toEqual(before);
      if (attach) return;
      expect(await sorted(page)).toBe("Sorted: never");
      await page.mouse.click(x + 26, y);
      await page.getByRole("button", { name: "Customer" }).click();
      expect(await sorted(page)).toBe("Sorted: No, Customer");
    }));

  for (const scale of [1, 1.1])
    test(`${way}: a drag at ${Math.round(scale * 100)} % follows the pointer to the pixel and moves two columns, with a line down the table`, () =>
      withPage("plain", { attach, context: { deviceScaleFactor: scale } }, async (page) => {
        const before = await widths(page);
        const [first, second, ...others] = before;
        await press(page, "Order", 37);
        near(await widths(page), [first! + 37, second! - 37, ...others]);
        expect(
          await line(page, "Order").evaluate((grip) => {
            const table = grip.closest("table")!.getBoundingClientRect();
            return Math.abs(
              Number.parseFloat(getComputedStyle(grip, "::before").height) - (table.bottom - grip.getBoundingClientRect().top),
            );
          }),
        ).toBeLessThan(1);
        // the drag ends over the next heading, which must not sort
        const { y } = await at(page, "Order");
        await page.mouse.move(before[0]! + 90, y, { steps: 3 });
        await settled(page);
        const last = await widths(page);
        await page.mouse.up();
        await settled(page);
        near(await widths(page), last);
        expect(last.slice(2)).toEqual(others);
        if (!attach) expect(await sorted(page)).toBe("Sorted: never");
        // down to the least of the neighbour, and of the column itself
        await press(page, "Order", 900);
        near(await widths(page), [first! + second! - 80, 80, ...others]);
        await page.mouse.up();
        await settled(page);
        await press(page, "Order", -1000);
        near(await widths(page), [120, first! + second! - 120, ...others]);
        await page.mouse.up();
        await line(page, "Order").dblclick();
        await settled(page);
        expect(await widths(page)).toEqual(before);
      }));

  test(`${way}: whatever ends a drag early leaves both columns as they were`, () =>
    withPage("plain", { attach }, async (page) => {
      const before = await widths(page);
      const ends: Record<string, () => Promise<unknown>> = {
        Escape: () => page.keyboard.press("Escape"),
        "the window loses the focus": () => page.evaluate(() => window.dispatchEvent(new Event("blur"))),
        "the pointer is cancelled": () =>
          line(page, "Order").evaluate((grip) =>
            grip.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: Number(Reflect.get(window, "__pointer")) })),
          ),
        "the pointer capture is lost": () =>
          line(page, "Order").evaluate((grip) => {
            grip.releasePointerCapture(Number(Reflect.get(window, "__pointer")));
          }),
      };
      await page.evaluate(() =>
        document.addEventListener("pointerdown", (event) => Reflect.set(window, "__pointer", event.pointerId), true),
      );
      for (const [name, end] of Object.entries(ends)) {
        await press(page, "Order", 40);
        expect(await page.locator("[data-dragging]").count()).toBe(1);
        await end();
        const { x, y } = await at(page, "Order");
        await page.mouse.move(x + 30, y + 40, { steps: 2 });
        await page.waitForFunction(() => !document.querySelector("[data-dragging]"));
        await page.mouse.up();
        await settled(page);
        expect({ name, widths: await widths(page) }).toEqual({ name, widths: before });
      }
    }));

  test(`${way}: a window that changes during a drag leaves two columns to move and one width to keep`, () =>
    withPage("plain", { attach }, async (page) => {
      const [first, second, ...others] = await widths(page);
      await press(page, "Order", 40);
      await page.setViewportSize({ width: 1212, height: 700 });
      await settled(page);
      await page.mouse.up();
      await settled(page);
      // the free column takes the window's 100 px, the drag its own 40
      near(await widths(page), [first! + 140, second! - 40, ...others]);
      await page.setViewportSize({ width: 1112, height: 700 });
      await settled(page);
      near(await widths(page), [first! + 40, second! - 40, ...others]);
    }));

  test(`${way}: the keys move the line by 8 and 64 px, to its limits and back`, () =>
    withPage("plain", { attach, lang: "de" }, async (page) => {
      const grip = line(page, "Customer");
      const before = await widths(page);
      const [first, , , ...others] = before;
      await grip.focus();
      const says = () =>
        grip.evaluate((element) =>
          ["role", "aria-orientation", "aria-valuemin", "aria-valuenow", "aria-valuemax", "aria-valuetext"].map((name) =>
            element.getAttribute(name),
          ),
        );
      for (const [key, left] of [
        ["ArrowLeft", 192],
        ["Shift+ArrowLeft", 128],
        ["ArrowRight", 136],
        ["Home", 80],
        ["Shift+ArrowRight", 144],
        ["End", 200],
        ["ArrowRight", 200],
        ["Home", 80],
      ] as const) {
        await page.keyboard.press(key);
        await settled(page);
        near(await widths(page), [first!, left, 252 - left, ...others]);
        expect(await says()).toEqual(["separator", "vertical", "80", String(left), "200", `${left} px`]);
      }
      await page.keyboard.press("Enter");
      await settled(page);
      expect(await widths(page)).toEqual(before);
    }));

  for (const scene of ["plain", "personal"] as const)
    test(`${way}, ${scene}: the Tab key goes through the head from its start to its end`, () =>
      withPage(scene, { attach }, async (page) => {
        const stops = await page.locator("thead :is(button, .k2-cgrip)").count();
        await page.locator("thead :is(button, .k2-cgrip)").first().focus();
        const found: { stop: string; x: number }[] = [];
        for (let i = 0; i < stops; i += 1) {
          if (i > 0) await page.keyboard.press("Tab");
          await settled(page);
          found.push(
            await page.evaluate(() => {
              const stop = document.activeElement!;
              const box = stop.getBoundingClientRect();
              const name = stop.getAttribute("aria-label") ?? stop.textContent;
              return { stop: stop.matches(".k2-cgrip") ? `line ${name}` : `sort ${name}`, x: box.x + box.width / 2 };
            }),
          );
        }
        expect(found.map(({ stop }) => stop)).toEqual(
          scene === "plain"
            ? ["Order", "Customer", "No", "Place"].flatMap((name) => [`sort ${name}`, `line ${name}`]).concat("sort Amount")
            : ["line Order", "sort Customer", "line Customer", "line Place"],
        );
        expect(found.map(({ x }) => x)).toEqual(found.map(({ x }) => x).toSorted((a, b) => a - b));
      }));

  test(`${way}: right to left, the line stands at the left of its column and goes with the pointer and the arrows`, () =>
    withPage("plain", { attach, dir: "rtl" }, async (page) => {
      const before = await widths(page);
      const [first, second, ...others] = before;
      const { x } = await at(page, "Order");
      const head = (await page.locator("thead th").first().boundingBox())!;
      expect(Math.abs(x - head.x)).toBeLessThanOrEqual(1);
      await press(page, "Order", -30);
      near(await widths(page), [first! + 30, second! - 30, ...others]);
      await page.mouse.up();
      await page.keyboard.press("ArrowRight");
      await settled(page);
      near(await widths(page), [first! + 22, second! - 22, ...others]);
    }));

  test(`${way}: a personal layout saves both widths once, on release, and keeps old widths that no longer fit`, () =>
    withPage("personal", { attach, stored: { widths: { order: 900, customer: 700, gone: 400, amount: 60 } } }, async (page) => {
      const start = await widths(page);
      expect(start.at(-1)).toBeGreaterThanOrEqual(52);
      expect(await page.locator(".k2-table-scroll").evaluate((place) => place.scrollWidth - place.clientWidth)).toBeLessThanOrEqual(1);
      const cookie = async () =>
        readTableLayout(`k2_table_layouts=${(await storedCookie(page, "k2_table_layouts"))?.value}`, "lines")?.widths;
      const saved = await cookie();
      await press(page, "Order", -50);
      near(await widths(page), [start[0]! - 50, start[1]! + 50, ...start.slice(2)]);
      expect(await cookie()).toEqual(saved);
      await page.mouse.up();
      await settled(page);
      near(await widths(page), [start[0]! - 50, start[1]! + 50, ...start.slice(2)]);
      const now = await cookie();
      expect([now?.order, now?.customer]).toEqual([Math.round(start[0]! - 50), Math.round(start[1]! + 50)]);
    }));
}

test("rows and columns that change during a drag leave no half state", () =>
  withPage("plain", {}, async (page) => {
    const [first, second, ...others] = await widths(page);
    await press(page, "Order", 40);
    await page.evaluate(() => window.__lines.rows(60));
    await settled(page);
    near(await widths(page), [first! + 40, second! - 40, ...others]);
    await page.mouse.up();
    await settled(page);
    near(await widths(page), [first! + 40, second! - 40, ...others]);
    // the neighbour itself goes away while its line is dragged
    await press(page, "Order", 20);
    await page.evaluate(() => window.__lines.without("Customer"));
    await settled(page);
    await page.mouse.up();
    await settled(page);
    expect(await page.locator("[data-dragging]").count()).toBe(0);
    expect(
      await page
        .locator("colgroup > col")
        .evaluateAll((cols) => cols.filter((col) => col.getAttribute("style")?.includes("preview:")).length),
    ).toBe(0);
    const left = await widths(page);
    expect(left.length).toBe(4);
    expect(left.at(-1)).toBeGreaterThanOrEqual(52);
  }));

/** How many pixels of a column of the picture are not the line's blue. */
const notBlue = async (page: Page, x: number, top: number, bottom: number) => {
  const shot = await page.screenshot({ clip: { x: Math.floor(x), y: Math.ceil(top), width: 1, height: Math.floor(bottom - top) } });
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data: bytes } = context.getImageData(0, 0, image.width, image.height);
    let other = 0;
    for (let i = 0; i < bytes.length; i += 4) if (Math.abs(bytes[i]! - 37) > 12 || Math.abs(bytes[i + 2]! - 235) > 12) other += 1;
    return other;
  }, shot.toString("base64"));
};

for (const scene of ["plain", "long"] as const)
  test(`the dragged line lies over ${scene === "plain" ? "the group heads" : "a held head and a long list, whose last row still shows"}`, () =>
    withPage(scene, {}, async (page) => {
      if (scene === "long") {
        await page.locator(".k2-table-scroll").evaluate((place) => place.scrollTo({ top: 4000 }));
        await settled(page);
      }
      await press(page, "Order", 40);
      const { x } = await at(page, "Order");
      const view = await page.evaluate(() => {
        const table = document.querySelector("table")!.getBoundingClientRect();
        const place = document.querySelector(".k2-table-scroll")!.getBoundingClientRect();
        return {
          top: document.querySelector("thead")!.getBoundingClientRect().top,
          bottom: Math.min(table.bottom, place.bottom, innerHeight),
        };
      });
      // the bar with the count floats over the lower end of the pane
      expect(await notBlue(page, x, view.top + 1, view.bottom - 60)).toBe(0);
      await page.mouse.up();
      if (scene === "plain") return;
      await page.locator("tbody a, tbody tr[tabindex]").first().focus();
      await page.keyboard.press("End");
      await page.waitForFunction(() => document.querySelector("tbody")!.textContent!.includes("A-2099"));
    }));

test("a wide table scrolls sideways: the line follows the pointer at the edge of what shows and never lies over the head", () =>
  withPage("wide", { width: 560 }, async (page) => {
    const place = page.locator(".k2-table-scroll");
    expect(await place.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeGreaterThan(100);
    await place.evaluate((element) => element.scrollTo({ left: element.scrollWidth }));
    await settled(page);
    const before = await widths(page);
    const scrolled = await place.evaluate((element) => element.scrollLeft);
    await press(page, "Place", 30);
    near(await widths(page), [...before.slice(0, 3), before[3]! + 30, before[4]! - 30]);
    expect(await place.evaluate((element) => element.scrollLeft)).toBe(scrolled);
    await page.mouse.up();
    await settled(page);
    near(await widths(page), [...before.slice(0, 3), before[3]! + 30, before[4]! - 30]);
    // the last column keeps the room of a button
    await line(page, "Place").press("End");
    await settled(page);
    expect((await widths(page)).at(-1)).toBe(52);
  }));

const touch = { hasTouch: true };
for (const attach of [false, true])
  test(`${attach ? "attached markup" : "island"}, touch: a short line shows where to drag, also after a tap, and a tap beside it sorts`, () =>
    withPage("plain", { attach, context: touch }, async (page) => {
      const box = (await line(page, "Customer").boundingBox())!;
      expect([box.width, box.height]).toEqual([42, 46]);
      const looks = () =>
        line(page, "Customer").evaluate((grip) => {
          const { backgroundColor, height } = getComputedStyle(grip, "::before");
          return [backgroundColor, height];
        });
      expect(await looks()).toEqual(["rgb(217, 220, 225)", "20px"]);
      const { x, y } = await at(page, "Customer");
      const before = await widths(page);
      await page.touchscreen.tap(x + 2, y);
      await settled(page);
      expect((await looks())[0]).toBe("rgb(217, 220, 225)");
      expect(await widths(page)).toEqual(before);
      if (attach) return;
      expect(await sorted(page)).toBe("Sorted: never");
      // "No" is 52 px wide, so the two targets beside it cover most of its heading: the heading sorts all the same
      const words = (await page.getByRole("button", { name: "No", exact: true }).boundingBox())!;
      expect(words.x + 1).toBeLessThan(box.x + box.width);
      for (const px of [words.x + 1, words.x + words.width / 2, words.x + words.width - 1]) await page.touchscreen.tap(px, y);
      expect(await sorted(page)).toBe("Sorted: No, No, No");
      await settled(page);
      expect(await widths(page)).toEqual(before);
    }));

// Playwright sends touch drags only over Chromium's own protocol.
test.skipIf(browserName === "webkit")(
  "touch: a finger moves the line sideways, scrolls the page downwards, and a second finger changes nothing [skipped in WebKit: no touch drag]",
  () =>
    withPage("plain", { context: touch }, async (page) => {
      const cdp = await page.context().newCDPSession(page);
      const send = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: { x: number; y: number; id?: number }[]) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
      const [first, second, ...others] = await widths(page);
      const { x, y } = await at(page, "Order");
      await send("touchStart", [{ x, y }]);
      for (let step = 1; step <= 5; step++) await send("touchMove", [{ x: x - step * 10, y }]);
      await settled(page);
      near(await widths(page), [first! - 50, second! + 50, ...others]);
      await send("touchStart", [
        { x: x - 50, y, id: 0 },
        { x: x + 200, y: y + 200, id: 1 },
      ]);
      await send("touchMove", [
        { x: x - 50, y, id: 0 },
        { x: x + 100, y: y + 200, id: 1 },
      ]);
      await settled(page);
      near(await widths(page), [first! - 50, second! + 50, ...others]);
      await send("touchEnd", []);
      await settled(page);
      near(await widths(page), [first! - 50, second! + 50, ...others]);
      const kept = await widths(page);
      const scroller = () => page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].map((element) => element.scrollTop)));
      expect(await scroller()).toBe(0);
      const from = await at(page, "Order");
      await send("touchStart", [from]);
      for (let step = 1; step <= 8; step++) await send("touchMove", [{ x: from.x + step, y: from.y - step * 5 }]);
      await send("touchEnd", []);
      await page.waitForFunction(() => [...document.querySelectorAll("*")].some((element) => element.scrollTop > 0));
      await settled(page);
      expect(await widths(page)).toEqual(kept);
      expect(await page.locator("[data-dragging]").count()).toBe(0);
    }),
);
