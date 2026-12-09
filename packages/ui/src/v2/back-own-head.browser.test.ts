import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/v2-back-own-head.client";
import { bundleV2Entry } from "../../test/v2-bundle";
import { measureV2Layout } from "./testing";

// The way back of a pane whose content brings its own identity head (Pane ownHead, test/v2-back-own-head.client.tsx, a
// Spaces item on the phone): it carries the way back alone, without the name again, and the way back keeps the room;
// a pane without a head of its own and without `ownHead` (an editor) still names itself after it.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-back-own-head.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Boxes = Record<string, { x: number; y: number; width: number; height: number } | null>;

/** Where the way back, its deeds and the content's first words stand, and whether each is shown. */
const boxes = (page: Page) =>
  page.evaluate((): Boxes => {
    const box = (element: Element | null) => {
      if (!element || !(element as HTMLElement).checkVisibility()) return null;
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    const back = document.querySelector('[data-k2-part="Back"]');
    return {
      row: box(back),
      way: box(back?.querySelector(":scope > .k2-btn") ?? null),
      edit: box(back?.querySelector('.k2-pane-back-end [data-k2-part="Button"]:first-child') ?? null),
      more: box(back?.querySelector('.k2-pane-back-end [aria-label="More for workshop"]') ?? null),
      close: box(back?.querySelector(".k2-pane-back-end [data-closes]") ?? null),
      words: box([...document.querySelectorAll(".k2-text")].find((text) => text.textContent === "Count stock on shelf B") ?? null),
    };
  });

const withPage = async (kind: "own" | "editor" | "deeds" | "deeds-wide", run: (page: Page, first: Boxes) => Promise<void>, width = 390) => {
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((value) => {
      (window as unknown as { __k2Kind: string }).__k2Kind = value;
    }, kind);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    // the first picture, before anything settles: what comes later must not move it
    const first = await boxes(page);
    await settled(page);
    await run(page, first);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const backRow = (page: Page) =>
  page.evaluate(() => {
    const row = document.querySelector<HTMLElement>('[data-k2-part="Back"]')!;
    return {
      shown: row.getBoundingClientRect().height,
      words: row.textContent,
      headings: row.querySelectorAll('[role="heading"]').length,
      button: Math.round(row.querySelector<HTMLElement>(".k2-btn")!.getBoundingClientRect().width),
    };
  });

test("390: a pane whose content brings its own identity head has the way back alone, without the name again", async () => {
  await withPage("own", async (page) => {
    const row = await backRow(page);
    expect(row.shown).toBe(44);
    expect(row.words).toBe("Planning");
    expect(row.headings).toBe(0);
    // the item's name stands once on the page
    expect(await page.getByText("Count stock on shelf B", { exact: true }).count()).toBe(1);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
});

test("390: a pane without a head of its own and without ownHead still names itself after the way back", async () => {
  await withPage("editor", async (page) => {
    const row = await backRow(page);
    expect(row.words).toBe("PlanningCount stock on shelf B");
    expect(row.headings).toBe(1);
  });
});

/** The accessible names the Tab key reaches, in order, from the page's start. */
const tabOrder = async (page: Page, steps: number) => {
  const names: string[] = [];
  for (let step = 0; step < steps; step += 1) {
    await page.keyboard.press("Tab");
    names.push(
      await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return active?.getAttribute("aria-label") ?? active?.textContent?.trim() ?? "";
      }),
    );
  }
  return names;
};

test("390: the deeds of a pane's own head stand at the way back's end, where they first stood, and the Tab key reaches them after it", async () => {
  await withPage("deeds", async (page, first) => {
    const now = await boxes(page);
    // the first picture already has them in place: nothing moves when the page settles
    expect(now).toEqual(first);
    const { row, way, edit, more, close, words } = now;
    if (!row || !way || !edit || !more || !words) throw new Error(`deeds missing: ${JSON.stringify(now)}`);
    // the way back keeps its 44 px row; the deeds stand in it, as symbols, after its name
    expect(row.height).toBe(44);
    for (const deed of [edit, more]) {
      expect(deed.y).toBeGreaterThanOrEqual(row.y);
      expect(deed.y + deed.height).toBeLessThanOrEqual(row.y + row.height);
      expect(deed.width).toBe(deed.height);
    }
    expect(way.x + way.width).toBeLessThanOrEqual(edit.x);
    expect(edit.x).toBeLessThan(more.x);
    // the last ends on the text edge, as a RecordHead's deeds do there
    expect(Math.round(row.x + row.width - (more.x + more.width))).toBe(16);
    // one way back: the close × gives way to it
    expect(close).toBeNull();
    // the content starts under the row, where it starts without deeds
    expect(words.y).toBeGreaterThanOrEqual(row.y + row.height);
    expect(await tabOrder(page, 4)).toEqual(["Planning", "Edit", "More for workshop", "After the head"]);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
});

test("390: deeds at the way back's end do not move the content against a pane without them", async () => {
  let without: Boxes = {};
  await withPage("own", async (page) => {
    without = await boxes(page);
  });
  await withPage("deeds", async (page) => {
    const now = await boxes(page);
    expect(now.row).toEqual(without.row);
    expect(now.way).toEqual(without.way);
    expect(now.words).toEqual(without.words);
  });
});

test("1440: a wide screen shows no deeds at the way back, also where the way back stays (wideBack)", async () => {
  await withPage(
    "deeds",
    async (page, first) => {
      const now = await boxes(page);
      expect(now).toEqual(first);
      expect(now.row).toBeNull();
      expect(now.edit).toBeNull();
      expect(now.more).toBeNull();
      expect(await tabOrder(page, 1)).toEqual(["After the head"]);
    },
    1440,
  );
  await withPage(
    "deeds-wide",
    async (page, first) => {
      const now = await boxes(page);
      expect(now).toEqual(first);
      expect(now.row?.height).toBe(44);
      expect(now.edit).toBeNull();
      expect(now.more).toBeNull();
      expect(await tabOrder(page, 2)).toEqual(["Planning", "After the head"]);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    },
    1440,
  );
});
