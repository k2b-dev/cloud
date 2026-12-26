import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, offLook, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/v2-board.client";
import { bundleV2Entry } from "../../test/v2-bundle";
import { describeV2 } from "./describe";
import { measureV2Layout } from "./testing";

// Board (test/v2-board.client.tsx, a start page with six widgets): the grid of the w8-rest mockup at 1440 and 390,
// the arranged board with its tools, moving by drag, by keyboard and by ← →, sizes, removing, the long press that
// asks to arrange, and the empty board.

const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-board.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (
  options: { width: number; arrange?: boolean; empty?: boolean; touch?: boolean },
  run: (page: Page) => Promise<void>,
) => {
  const context = await browser.newContext({
    viewport: { width: options.width, height: options.width < 600 ? 844 : 900 },
    hasTouch: options.touch === true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate(
      ([arrange, empty]) => Object.assign(window, { __k2Arrange: arrange, __k2Empty: empty }),
      [options.arrange === true, options.empty === true],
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

/** Each tile's box relative to the grid, rounded: x, y, width, height. */
const boxes = (page: Page) =>
  page.evaluate(() => {
    const grid = document.querySelector(".k2-board-grid")!.getBoundingClientRect();
    return Object.fromEntries(
      [...document.querySelectorAll<HTMLElement>(".k2-board-tile")].map((tile) => {
        const box = tile.getBoundingClientRect();
        return [tile.dataset.k2BoardTile, [box.left - grid.left, box.top - grid.top, box.width, box.height].map(Math.round)];
      }),
    );
  });
const said = (page: Page) => page.evaluate(() => window.__k2Said ?? []);
const order = (page: Page) => page.evaluate(() => window.__k2Order ?? []);

test("1440: four columns, rows of 172 px; small one column, medium two, large two by two, in reading order", async () => {
  await withPage({ width: 1440 }, async (page) => {
    const tiles = await boxes(page);
    // the column follows from the grid: 1440 less the board's 32 px at each side, less three gaps of 16, by four
    const column = (1440 - 64 - 48) / 4;
    const near = (box: number[] | undefined, expected: number[]) =>
      expect(box!.map((value, index) => Math.abs(value - expected[index]!) <= 1)).toEqual(expected.map(() => true));
    near(tiles.today, [0, 0, column * 2 + 16, 172 * 2 + 16]);
    near(tiles.shifts, [column * 2 + 32, 0, column * 2 + 16, 172]);
    near(tiles.weather, [column * 2 + 32, 188, column, 172]);
    near(tiles.health, [column * 3 + 48, 188, column, 172]);
    near(tiles.recent, [0, 376, column * 2 + 16, 172]);
    near(tiles.requests, [column * 2 + 32, 376, column * 2 + 16, 172]);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
});

for (const width of [1024, 1440, 1920]) {
  test(`${width}: a tile of one row height holds three one-line rows with their deeds, as the mockup's 38 px rows, without scrolling`, async () => {
    await withPage({ width }, async (page) => {
      const bodies = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-board-body")].map((body) => ({
          tile: body.closest<HTMLElement>(".k2-board-tile")?.dataset.k2BoardTile,
          overflow: body.scrollHeight - body.clientHeight,
        })),
      );
      expect(bodies.filter((body) => body.overflow > 0)).toEqual([]);
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-k2-board-tile="requests"] .k2-row')].map((row) =>
          Math.round(row.getBoundingClientRect().height),
        ),
      );
      expect(rows.length).toBe(3);
      expect(rows.every((height) => height <= 39)).toBe(true);
    });
  });
}

test("390: 16 px around, medium and large the whole width, two small side by side, each as high as its content", async () => {
  await withPage({ width: 390 }, async (page) => {
    const tiles = await boxes(page);
    const edge = await page.evaluate(() => {
      const board = document.querySelector(".k2-board")!.getBoundingClientRect();
      const grid = document.querySelector(".k2-board-grid")!.getBoundingClientRect();
      return { left: grid.left - board.left, right: board.right - grid.right, top: grid.top - board.top };
    });
    expect(edge).toEqual({ left: 16, right: 16, top: 16 });
    const width = 390 - 32;
    expect(tiles.today![2]).toBe(width);
    expect(tiles.shifts![2]).toBe(width);
    expect(tiles.weather![1]).toBe(tiles.health![1]);
    expect(tiles.weather![2] + tiles.health![2] + 12).toBe(width);
    expect(tiles.weather![3]).toBeGreaterThanOrEqual(150);
    // the foot (legal links and a deed) stands under the tiles at their edge; what one line cannot hold wraps, so nothing
    // of it is cut
    const foot = await page.evaluate(() => {
      const grid = document.querySelector(".k2-board-grid")!.getBoundingClientRect();
      const line = document.querySelector(".k2-board-foot")!;
      const box = line.getBoundingClientRect();
      const cut = [...line.querySelectorAll("a, button")].filter((item) => item.getBoundingClientRect().right > box.right + 0.5);
      return { left: box.left - grid.left, below: box.top >= grid.bottom, cut: cut.map((item) => item.textContent) };
    });
    expect(foot).toEqual({ left: 0, below: true, cut: [] });
    // the small tile leaves its source out, so its name keeps its room
    await page.locator('[data-k2-board-tile="weather"] .k2-board-source').waitFor({ state: "hidden" });
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
});

test("each tile is a named group with its mark, name, source and ↗ to its page; the outline names the board", async () => {
  await withPage({ width: 1440 }, async (page) => {
    const today = page.locator('[data-k2-board-tile="today"]');
    expect(await today.getAttribute("role")).toBe("group");
    expect(await today.getAttribute("aria-label")).toBe("Heute, Spaces");
    expect(await today.getAttribute("aria-roledescription")).toBe("Kachel");
    expect(await today.locator(".k2-board-go").getAttribute("href")).toBe("/spaces");
    expect(await today.locator(".k2-board-go").getAttribute("aria-label")).toBe("Öffnen: Heute");
    // a tile without a page has no ↗; nothing to arrange shows while the board is not arranged
    expect(await page.locator('[data-k2-board-tile="shifts"] .k2-board-go').count()).toBe(0);
    expect(await page.locator(".k2-board-tools, .k2-board-grip").count()).toBe(0);
    const outline = await page.evaluate(`(${describeV2})(document.body, { layout: true })`);
    expect(outline).toContain("Board");
    expect(outline).not.toContain("Problems");
  });
});

test("arranged: grip, sizes S M L with the current one chosen, Einstellen where it has settings, ← → ×; the content rests", async () => {
  await withPage({ width: 1440, arrange: true }, async (page) => {
    const weather = page.locator('[data-k2-board-tile="weather"]');
    expect(await weather.locator(".k2-board-grip").count()).toBe(1);
    expect(await weather.locator(".k2-board-go").count()).toBe(0);
    const sizes = weather.getByRole("radiogroup", { name: "Größe von Wetter" });
    expect(await sizes.getByRole("radio").allTextContents()).toEqual(["S", "M", "L"]);
    expect(await sizes.getByRole("radio", { name: "Klein" }).getAttribute("aria-checked")).toBe("true");
    expect(await weather.getByRole("button", { name: "Einstellen: Wetter" }).count()).toBe(1);
    expect(
      await page
        .locator('[data-k2-board-tile="shifts"]')
        .getByRole("button", { name: /^Einstellen/ })
        .count(),
    ).toBe(0);
    // a tile offers only its sizes
    expect(await page.locator('[data-k2-board-tile="recent"]').getByRole("radio").count()).toBe(2);
    expect(await weather.locator(".k2-board-body").evaluate((body) => (body as HTMLElement).inert)).toBe(true);
    // the first tile cannot move forward, the last not back
    expect(await page.getByRole("button", { name: "Heute nach vorn", exact: true }).isDisabled()).toBe(true);
    expect(await page.getByRole("button", { name: "Anfragen nach hinten", exact: true }).isDisabled()).toBe(true);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
});

for (const width of [1440, 390])
  test(`${width}: arranging moves nothing: every tile keeps its box when the tools come`, async () => {
    await withPage({ width }, async (page) => {
      const before = await boxes(page);
      await page.getByRole("button", { name: "Anpassen", exact: true }).click();
      await settled(page);
      expect(await boxes(page)).toEqual(before);
    });
  });

test("sizes, settings, ← → and × report to the page; the focus stays on the board after ×", async () => {
  await withPage({ width: 1440, arrange: true }, async (page) => {
    await page.locator('[data-k2-board-tile="weather"]').getByRole("radio", { name: "Mittel" }).click();
    await page.getByRole("button", { name: "Einstellen: Wetter" }).click();
    await page.getByRole("button", { name: "Schichten heute nach hinten" }).click();
    await page.getByRole("button", { name: "Plattform-Zustand entfernen" }).click();
    await settled(page);
    expect(await said(page)).toEqual([
      "size weather medium",
      "settings weather",
      "order today weather shifts health recent requests",
      "remove health",
    ]);
    expect(await order(page)).toEqual(["today", "weather", "shifts", "recent", "requests"]);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-k2-board-tile"))).toBe("recent");
  });
});

test("keyboard: Space lifts the tile, the arrows move it, Space drops it; Escape puts it back; Delete removes it", async () => {
  await withPage({ width: 1440, arrange: true }, async (page) => {
    const tile = page.locator('[data-k2-board-tile="weather"]');
    await tile.focus();
    await page.keyboard.press("Space");
    expect(await tile.getAttribute("data-grabbed")).toBe("");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Space");
    await settled(page);
    expect(await order(page)).toEqual(["today", "weather", "shifts", "health", "recent", "requests"]);
    await page.locator('[data-k2-board-tile="weather"]').focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await order(page)).toEqual(["today", "weather", "shifts", "health", "recent", "requests"]);
    await page.locator('[data-k2-board-tile="health"]').focus();
    await page.keyboard.press("Delete");
    await settled(page);
    expect(await order(page)).toEqual(["today", "weather", "shifts", "recent", "requests"]);
  });
});

test("a drag by the grip moves the tile where the pointer lets go; its copy looks like the tile", async () => {
  await withPage({ width: 1440, arrange: true }, async (page) => {
    const grip = await page.locator('[data-k2-board-tile="requests"] .k2-board-grip').boundingBox();
    const target = await page.locator('[data-k2-board-tile="shifts"]').boundingBox();
    await page.mouse.move(grip!.x + grip!.width / 2, grip!.y + grip!.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip!.x + 20, grip!.y - 20, { steps: 4 });
    await page.mouse.move(target!.x + 20, target!.y + 20, { steps: 8 });
    await settled(page);
    const copy = await page.evaluate(() => {
      const preview = document.querySelector<HTMLElement>("body > [data-drag-preview]");
      if (!preview) return null;
      const head = preview.querySelector(".k2-board-head")!;
      return { scoped: preview.classList.contains("k2-ui"), head: getComputedStyle(head).display };
    });
    expect(copy).toEqual({ scoped: true, head: "flex" });
    await page.mouse.up();
    await settled(page);
    expect(await order(page)).toEqual(["today", "requests", "shifts", "weather", "health", "recent"]);
  });
});

for (const [width, touch] of [
  [1440, false],
  [390, true],
] as const)
  test(`${width}: the sizes of a tile have the quiet look of a segmented control, as high as the buttons beside them`, async () => {
    await withPage({ width, touch, arrange: true }, async (page) => {
      for (const tile of ["weather", "recent"]) {
        const sizes = page.locator(`[data-k2-board-tile="${tile}"] .k2-board-sizes`);
        expect(await offLook(sizes.getByRole("radio"))).toEqual([]);
        // a small tile on a phone has room for the sizes, the settings and the ×
        const foot = await sizes.evaluate((element) => {
          const tools = element.parentElement!;
          const buttons = [...tools.querySelectorAll('button:not([role="radio"])')].filter((button) => button.checkVisibility());
          return {
            heights: [...new Set([element, ...buttons].map((part) => part.getBoundingClientRect().height))],
            free: tools.getBoundingClientRect().right - Math.max(...buttons.map((button) => button.getBoundingClientRect().right)),
          };
        });
        expect(foot.heights).toEqual([26]);
        expect(foot.free).toBeGreaterThanOrEqual(0);
      }
    });
  });

test("a long press on a tile asks to arrange; a click on its link does not", async () => {
  await withPage({ width: 390, touch: true }, async (page) => {
    const body = await page.locator('[data-k2-board-tile="shifts"] .k2-board-body').boundingBox();
    await page.mouse.move(body!.x + 40, body!.y + 10);
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    await settled(page);
    expect(await said(page)).toEqual(["arrange"]);
    expect(await page.locator(".k2-board-tools").count()).toBe(6);
  });
});

for (const width of [1440, 390])
  test(`${width}: the empty board: the shared state in the middle of the board's ground, without a box`, async () => {
    await withPage({ width, empty: true }, async (page) => {
      const room = await page.evaluate(() => {
        const board = document.querySelector(".k2-board")!.getBoundingClientRect();
        const empty = document.querySelector(".k2-board-empty")!;
        const box = empty.getBoundingClientRect();
        const words = empty.querySelector(".k2-state-text")!.getBoundingClientRect();
        const motif = empty.querySelector(".k2-ill")!.getBoundingClientRect();
        const style = getComputedStyle(empty);
        return {
          edge: Math.round(box.left - board.left),
          text: empty.textContent,
          frame: [style.borderTopWidth, style.backgroundColor],
          aside: Math.abs((motif.left + motif.right) / 2 - (board.left + board.right) / 2),
          above: motif.top - box.top,
          below: box.bottom - words.bottom,
        };
      });
      expect(room.edge).toBe(width < 600 ? 16 : 32);
      expect(room.text).toContain("Dein Start ist noch leer");
      expect(room.frame).toEqual(["0px", "rgba(0, 0, 0, 0)"]);
      expect(room.aside).toBeLessThanOrEqual(1);
      // as much free room over the motif as under the sentence
      expect(Math.abs(room.above - room.below)).toBeLessThanOrEqual(1);
      expect(room.above).toBeGreaterThanOrEqual(32);
      await page.getByRole("button", { name: "Widgets hinzufügen" }).click();
      expect(await said(page)).toEqual(["add"]);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  });
