import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { browserName, hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { inlineIconSheet } from "../../test/icon-font";
import { sentVsLive } from "../../test/sent-vs-live";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-link-line.client";

// A link shows its line at rest only where nothing else says that it is one: inside a sentence (#7550). Every place of
// test/v2-link-line.fixture.tsx at rest, under the pointer, with the keyboard, on a touch screen and with forced colours,
// as the server sent it and alive. `LINK_LINE_SHOTS=<dir>` keeps a picture of each place.

// one page holds every place, and a test walks over all of them
setDefaultTimeout(30_000);

const css = shippedV2Sheet(join(import.meta.dir, "../.."));
const shots = process.env.LINK_LINE_SHOTS;
const root = mkdtempSync(join(tmpdir(), "link-line-"));
let browser: Browser;
let client: string;
let render: typeof import("../../test/v2-link-line.server").render;
let cases: typeof import("../../test/v2-link-line.server").cases;
let late: typeof import("../../test/v2-link-line.server").late;
beforeAll(async () => {
  const file = join(root, "render.js");
  await Bun.write(file, await bundleV2Entry("v2-link-line.server.tsx", "ssr"));
  ({ render, cases, late } = await import(file));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-link-line.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

const mouse: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const phone: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

const withPage = async (options: BrowserContextOptions, run: (page: Page) => Promise<void>, live = true, on = browser) => {
  const context = await on.newContext(options);
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    const errors = pageErrors(page);
    const sent = render();
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width">${sent.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sent.html}</div></body></html>`,
    );
    await page.evaluate(() => Reflect.set(window, "__k2Sent", document.getElementById("root")?.cloneNode(true)));
    if (live) {
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__linkLineReady === true);
    }
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** The line of every link of every case, in order: `id: underline` or `id: none`. */
const lines = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll<HTMLElement>('[id^="case-"]')].map((place) => [
        place.id.slice(5),
        [...place.querySelectorAll<HTMLElement>("a.k2-link, .k2-prose a")].map((link) => getComputedStyle(link).textDecorationLine),
      ]),
    ),
  );
/** What `lines` reads when a link alone shows `alone` and a link in a sentence its line. */
const expected = (read: Record<string, string[]>, alone: string) =>
  Object.fromEntries(
    cases.map(({ id, line }) => [id, (read[id]?.length ? read[id] : ["no link"]).map(() => (line === "alone" ? alone : "underline"))]),
  );

const rowNames = ["Order in a list", "Pressed in a list", "Folder in a tree", "Folder below it", "Task on a board", "Name in a table"];
/** The line of what opens a row, by its words. */
const rowLines = (page: Page, names: string[]) =>
  page.evaluate(
    (names) =>
      names.map((name) => {
        const shown = [...document.querySelectorAll<HTMLElement>(".k2-row-title, .k2-cell-line > .k2-row-open")].find(
          (title) => title.textContent === name && title.getClientRects().length > 0,
        );
        return `${name}: ${shown ? getComputedStyle(shown).textDecorationLine : "not shown"}`;
      }),
    names,
  );
const all = (line: string) => rowNames.map((name) => `${name}: ${line}`);

test("the first picture of the server is the browser's: the same links stand alone", async () => {
  let sent: Record<string, string[]> = {};
  await withPage(
    mouse,
    async (page) => {
      sent = await lines(page);
    },
    false,
  );
  await withPage(mouse, async (page) => {
    // what a head and a board measure once they are alive is not about links
    const differs = (await page.evaluate(sentVsLive)).filter((place) => !/\[(style|data-k2-fitted|data-k2-beside)\]/.test(place));
    expect(differs).toEqual([]);
    expect(await lines(page)).toEqual(sent);
  });
});

test("at rest under a mouse a link alone has no line, a link in a sentence keeps it, and no row has one", async () => {
  await withPage(mouse, async (page) => {
    const read = await lines(page);
    expect(read).toEqual(expected(read, "none"));
    expect(await rowLines(page, rowNames)).toEqual(all("none"));
  });
});

test("words that come while the page is open bring the line back, hydrated and drawn in the browser alone", async () => {
  await withPage(mouse, async (page) => {
    const read = () =>
      page.evaluate(() =>
        Object.fromEntries(
          [...document.querySelectorAll<HTMLElement>('[id^="late-"]')].map((place) => [
            place.id,
            [...place.querySelectorAll("a.k2-link")].map((link) => getComputedStyle(link).textDecorationLine).join(),
          ]),
        ),
      );
    const links = (id: string) => (id.startsWith("late-in-beside") ? 2 : 1);
    const all = (line: (first: string) => string) =>
      Object.fromEntries(late.map(({ id, first }) => [id, Array(links(id)).fill(line(first)).join()]));
    const atFirst = (first: string) => (first === "nothing" ? "" : first);
    for (const drawn of ["by the server", "in the browser"]) {
      if (drawn === "in the browser") await page.evaluate(() => window.__linkLineDraw?.());
      await settled(page);
      expect({ drawn, lines: await read() }).toEqual({ drawn, lines: all(atFirst) });
      await page.evaluate(() => window.__linkLineLoad?.());
      await settled(page);
      expect({ drawn, lines: await read() }).toEqual({ drawn, lines: all(() => "underline") });
    }
  });
});

if (shots)
  test("a picture of each place", async () => {
    mkdirSync(shots, { recursive: true });
    await withPage({ viewport: { width: 560, height: 900 }, deviceScaleFactor: 2 }, async (page) => {
      await page.addStyleTag({ content: inlineIconSheet() });
      await settled(page);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      for (const { id } of cases.filter(({ id }) => !id.startsWith("filter")))
        await page.locator(`#case-${id}`).screenshot({ path: join(shots, `place-${id}.png`) });
      // a narrow window hides the shortcut of a filter bar
      await page.setViewportSize({ width: 1000, height: 900 });
      await settled(page);
      for (const id of ["filter", "filter-words"]) await page.locator(`#case-${id}`).screenshot({ path: join(shots, `place-${id}.png`) });
    });
  });

/** Where everything in a place stands: the boxes of its elements and of every line of its words. */
const boxes = (page: Page, id: string) =>
  page
    .locator(`#case-${id}`)
    .evaluate((place) =>
      [place, ...place.querySelectorAll("*")].flatMap((element) =>
        [...element.getClientRects()].map((box) => [box.x, box.y, box.width, box.height].map((side) => side.toFixed(2)).join(" ")),
      ),
    );

test("the pointer brings the line of a link alone, with its colour, and nothing moves", async () => {
  await withPage(mouse, async (page) => {
    for (const { id } of cases.filter(({ line }) => line === "alone")) {
      const link = page.locator(`#case-${id} a.k2-link:visible`).first();
      await link.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settled(page);
      const look = () => link.evaluate((node) => ({ line: getComputedStyle(node).textDecorationLine, ink: getComputedStyle(node).color }));
      const [rest, still] = [await look(), await boxes(page, id)];
      await hoverInPlace(link);
      await settled(page);
      const over = await look();
      // the foot of a board is quiet at rest and has the ink of links under the pointer
      expect({ id, ...over }).toEqual({ id, line: "underline", ink: id === "foot" ? over.ink : rest.ink });
      expect({ id, boxes: await boxes(page, id) }).toEqual({ id, boxes: still });
    }
  });
});

test("the keyboard's focus shows the ring and the line of a link", async () => {
  await withPage(mouse, async (page) => {
    // a focus after a key counts as the keyboard's
    await page.keyboard.press("Tab");
    for (const { id } of cases) {
      const link = page.locator(`#case-${id} a.k2-link:visible`).first();
      // Markdown has its own links
      if (id === "markdown") continue;
      await link.focus();
      await settled(page);
      const look = await link.evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          focus: node.matches(":focus-visible"),
          line: style.textDecorationLine,
          ring: `${style.outlineStyle} ${style.outlineWidth}`,
        };
      });
      expect({ id, ...look }).toEqual({ id, focus: true, line: "underline", ring: "solid 2px" });
    }
  });
});

test("a row that opens shows its line under the pointer and with the keyboard, in a list, a tree and on a board", async () => {
  await withPage(mouse, async (page) => {
    for (const name of rowNames) {
      const row = page.locator(".k2-row, tbody tr").filter({ hasText: name, visible: true }).last();
      await hoverInPlace(row);
      await settled(page);
      expect(await rowLines(page, [name])).toEqual([`${name}: underline`]);
      await page.mouse.move(0, 0);
    }
    // a table's name shows the ring alone (table-look.browser.test.ts)
    await page.keyboard.press("Tab");
    for (const name of rowNames.filter((name) => name !== "Name in a table")) {
      const row = page.locator(".k2-row").filter({ hasText: name, visible: true }).last();
      // a tree takes the focus on the row itself
      await row.evaluate((node: HTMLElement) =>
        (node.matches("[tabindex]") ? node : node.querySelector<HTMLElement>(".k2-row-open"))?.focus(),
      );
      await settled(page);
      expect(await rowLines(page, [name])).toEqual([`${name}: underline`]);
    }
  });
});

test("a done task stays struck through at rest, under the pointer and with the focus, and says nothing else", async () => {
  await withPage(mouse, async (page) => {
    const row = page.locator(".k2-row").filter({ hasText: "Done task" });
    const strike = () =>
      row.evaluate((node) =>
        [...node.querySelectorAll<HTMLElement>(".k2-row-l1, .k2-row-l1 *")]
          .map((words) => getComputedStyle(words).textDecorationLine)
          .filter((line) => line !== "none"),
      );
    const rest = await strike();
    expect([...new Set(rest)]).toEqual(["line-through"]);
    await hoverInPlace(row);
    await settled(page);
    expect(await strike()).toEqual(rest);
    await page.mouse.move(0, 0);
    await page.keyboard.press("Tab");
    await row.locator(".k2-row-open").focus();
    await settled(page);
    expect(await strike()).toEqual(rest);
  });
});

test("a touch screen keeps the quiet line of a link alone, and a row that opens has none", async () => {
  await withPage(phone, async (page) => {
    // the device decides, not its width
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
    const read = await lines(page);
    expect(read).toEqual(expected(read, "underline"));
    expect(await rowLines(page, rowNames)).toEqual(all("none"));
    await page.setViewportSize({ width: 1440, height: 900 });
    await settled(page);
    expect(await lines(page)).toEqual(read);
  });
});

test("a narrow window with a mouse goes by the pointer, not by its width: no line at rest", async () => {
  await withPage({ viewport: { width: 390, height: 844 } }, async (page) => {
    const read = await lines(page);
    expect(read).toEqual(expected(read, "none"));
    expect(await rowLines(page, rowNames)).toEqual(all("none"));
  });
});

// a page of Playwright that takes touches always says that nothing hovers; only Chromium can be told a laptop's inputs
test.skipIf(browserName === "webkit")("a laptop with a touch screen goes by its mouse: no line at rest", async () => {
  // a mouse first (hovers, fine), a finger beside it (does not hover, coarse)
  const laptop = await launchBrowser({
    args: ["--blink-settings=primaryHoverType=2,availableHoverTypes=3,primaryPointerType=4,availablePointerTypes=6"],
  });
  try {
    await withPage(
      mouse,
      async (page) => {
        expect(await page.evaluate(() => ["(any-pointer: coarse)", "(hover: hover)"].map((query) => matchMedia(query).matches))).toEqual([
          true,
          true,
        ]);
        const read = await lines(page);
        expect(read).toEqual(expected(read, "none"));
      },
      true,
      laptop,
    );
  } finally {
    await laptop.close();
  }
});

test("a link whose page is loading keeps its line while the pointer is elsewhere", async () => {
  await withPage(mouse, async (page) => {
    // set by the navigation of the page (@k2b/ssr/nav)
    await page.locator("#case-fact a").evaluate((link) => link.setAttribute("data-nav-loading", ""));
    expect((await lines(page)).fact).toEqual(["underline"]);
  });
});

// Playwright's WebKit has no forced colours
test.skipIf(browserName === "webkit")("with forced colours every link that stands alone has its line at rest, in tables too", async () => {
  await withPage({ ...mouse, forcedColors: "active" }, async (page) => {
    expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);
    const read = await lines(page);
    expect(read).toEqual(expected(read, "underline"));
    expect(await rowLines(page, rowNames)).toEqual(all("underline"));
  });
});
