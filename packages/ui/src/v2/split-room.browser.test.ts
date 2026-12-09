import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-split-room.client";

// #6177: a context column (`Pane side={{ from: 1340 }}`) beside its main column in a workspace beside a host's rail
// (56 px collapsed, 208 px open). The split asks its own width: at 1920 px it holds both beside each other, at 1680 px
// with the open rail it stacks them, and a windowed main list keeps a full view while the whole context column follows
// it. Written without a `Pane.Split`, the context column stood under a sliver of the list at every width, silently:
// development now says so.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-split-room.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const sideAlone = "Pane: `side` works inside a `Pane.Split` only.";

const withPage = async (
  kind: "loose" | "split" | "virtual",
  width: number,
  rail: number,
  run: (page: Page) => Promise<void>,
  warnings: string[] = [],
) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  page.on("console", (message) => {
    if (message.type() === "warning") warnings.push(message.text());
  });
  // the host's rail stands left of the page's root
  const testCss = `html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 0 0 ${rail}px; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }`;
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: `window.__k2SplitCase = ${JSON.stringify(kind)};` });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

type Box = { x: number; y: number; width: number; height: number };
const boxes = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element | null): Box => {
      if (!element) throw new Error("split-room: an element is missing");
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    // without a split (`loose`) the workspace's main column stands in its place
    return {
      split: box(document.querySelector(".k2-split") ?? document.querySelector(".k2-ws-main")),
      main: box(document.querySelector(".k2-pane[aria-label='Haupt']")),
      context: box(document.querySelector(".k2-pane[aria-label='Kontext']")),
    };
  });

test("1920 px beside a collapsed rail: the split is wider than its `from` and holds the context column beside", async () => {
  await withPage("split", 1920, 56, async (page) => {
    const { split, main, context } = await boxes(page);
    expect(split.width).toBeGreaterThan(1340);
    expect(context.y).toBe(main.y);
    expect(context.x).toBeGreaterThanOrEqual(main.x + main.width);
    // the context column keeps its default (the line before it included), the main column takes the rest
    expect(Math.round(context.width)).toBe(359);
    expect(Math.round(main.width + 1 + context.width)).toBe(Math.round(split.width));
  });
});

test("1680 px beside an open rail: the split is narrower than its `from` and stacks the context column at its width", async () => {
  await withPage("split", 1680, 208, async (page) => {
    const { split, main, context } = await boxes(page);
    expect(split.width).toBeLessThan(1340);
    expect(context.y).toBeGreaterThanOrEqual(main.y + main.height);
    expect(context.x).toBe(main.x);
    expect(context.width).toBe(split.width);
    expect(main.width).toBe(split.width);
  });
});

test("1440 px stacked: a windowed main list fills the view, and the whole context column follows it", async () => {
  await withPage("virtual", 1440, 56, async (page) => {
    const view = await page.evaluate(() => {
      const split = document.querySelector<HTMLElement>(".k2-split");
      if (!split) throw new Error("split-room: no split");
      const port = split.getBoundingClientRect();
      const rows = [...document.querySelectorAll(".k2-pane[aria-label='Haupt'] .k2-row")].filter((row) => {
        const box = row.getBoundingClientRect();
        return box.height > 0 && box.top >= port.top && box.bottom <= port.bottom;
      }).length;
      const row = document.querySelector(".k2-pane[aria-label='Haupt'] .k2-row")?.getBoundingClientRect().height ?? 0;
      return { rows, row, port: port.height, scrolls: split.scrollHeight > split.clientHeight };
    });
    // the list is no sliver: its rows fill the split's view, and the split scrolls in one piece
    expect(view.row).toBeGreaterThan(0);
    expect(view.rows).toBeGreaterThanOrEqual(Math.floor(view.port / view.row) - 1);
    expect(view.scrolls).toBe(true);
    // at the end of the list the context column stands whole, with its last row
    await page.evaluate(() => {
      const split = document.querySelector<HTMLElement>(".k2-split");
      if (split) split.scrollTop = split.scrollHeight;
    });
    await settled(page);
    const end = await page.evaluate(() => {
      const split = document.querySelector<HTMLElement>(".k2-split");
      const context = document.querySelector<HTMLElement>(".k2-pane[aria-label='Kontext']");
      const scroller = context?.querySelector<HTMLElement>(":scope > .k2-scroll");
      const last = [...(context?.querySelectorAll<HTMLElement>(".k2-row") ?? [])].at(-1);
      if (!split || !context || !scroller || !last) throw new Error("split-room: the context column is missing");
      const port = split.getBoundingClientRect();
      const lastBox = last.getBoundingClientRect();
      return {
        cut: scroller.scrollHeight - scroller.clientHeight,
        lastInView: lastBox.top >= port.top && lastBox.bottom <= port.bottom + 1,
        text: last.textContent ?? "",
      };
    });
    expect(end.cut).toBe(0);
    expect(end.lastInView).toBe(true);
    expect(end.text).toContain("Änderung 12");
  });
});

test("a context column outside a Pane.Split says once in development that it needs one", async () => {
  const loose: string[] = [];
  await withPage(
    "loose",
    1920,
    56,
    async (page) => {
      // what it guards: without the split the context column stands under a sliver of the list, also at 1920 px
      const { main, context } = await boxes(page);
      expect(context.y).toBeGreaterThanOrEqual(main.y + main.height);
      expect(main.height).toBeLessThan(100);
    },
    loose,
  );
  expect(loose.filter((text) => text.startsWith(sideAlone))).toHaveLength(1);
  const inSplit: string[] = [];
  await withPage("split", 1920, 56, async () => {}, inSplit);
  expect(inSplit.filter((text) => text.startsWith(sideAlone))).toHaveLength(0);
});
