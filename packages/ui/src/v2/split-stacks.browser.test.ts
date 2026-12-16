import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-split-stacks.client";

// A split of ordinary columns inside a column stands beside each other while it holds every column at its minimum (a
// column without a width at 400 px) with the lines between them; below that, also in a desktop window, its columns
// stand one under the other at the full width, and the split scrolls in one piece (#6118: two columns of about 380 px
// stood beside each other in a workspace of 768 px). The split asks its own width, not the window's: the page stands
// beside a shell of 66 px, as Cloud's, and in a desktop window of 1024 px a column beside the workspace (the panel)
// leaves it narrower. On the phone (a window below 1024 px) the columns always stand one under the other. The fixture
// is test/v2-split-stacks.client.tsx.

type Kind = "two" | "sized";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 var(--beside, 0px) 0 66px; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-split-stacks.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** A window of `width` px whose workspace, with the shell before it, is `host` px wide: a column beside it takes the rest. */
const withPage = async (kind: Kind, width: number, run: (page: Page) => Promise<void>, host = width) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui" style="--beside: ${width - host}px"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: `window.__k2StackCase = ${JSON.stringify(kind)};` });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The split's width and its two columns: the first, and the one after it, each as x, y, width. */
const columns = (page: Page) =>
  page.evaluate(() => {
    const split = document.querySelector<HTMLElement>(".k2-split");
    const panes = [...(split?.querySelectorAll<HTMLElement>(":scope > .k2-pane") ?? [])].map((pane) => {
      const box = pane.getBoundingClientRect();
      return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width) };
    });
    return { split: Math.round(split?.getBoundingClientRect().width ?? 0), panes };
  });

const past = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-k2-workspace] *")]
      .filter((element) => element.getClientRects().length > 0 && element.getBoundingClientRect().right > innerWidth + 0.5)
      .map(
        (element) => `${element.tagName.toLowerCase()}.${element.className} ends at ${Math.round(element.getBoundingClientRect().right)}`,
      )
      .slice(0, 5),
  );

// the window, the room of the shell and the workspace in it, and whether the columns stand one under the other: the
// split is 66 px (the shell) and 2 px narrower than that room
for (const [kind, width, host, stacked] of [
  ["two", 1024, 768, true],
  ["two", 1024, 820, true],
  ["two", 1024, 1024, false],
  ["sized", 1024, 768, true],
  ["sized", 1024, 820, false],
  ["sized", 1024, 1024, false],
  // the phone: the sized columns would fit beside each other, the phone stacks them all the same
  ["sized", 820, 820, true],
  // The 66 px shell leaves 309 px for the split, below the first pane’s desktop minimum of 320 px.
  ["sized", 375, 375, true],
] as const)
  test(`${kind} in ${host} px of a window of ${width} px: the columns stand ${stacked ? "one under the other at the full width" : "beside each other"}, and nothing runs past the window`, async () => {
    await withPage(
      kind,
      width,
      async (page) => {
        const { split, panes } = await columns(page);
        const [first, second] = panes;
        const where = `${kind} ${host}/${width} px`;
        expect([where, panes.length]).toEqual([where, 2]);
        if (stacked) {
          expect([where, first?.width, second?.width, second?.x]).toEqual([where, split, split, first?.x]);
          expect([where, (second?.y ?? 0) > (first?.y ?? 0)]).toEqual([where, true]);
        } else {
          expect([where, second?.y, (second?.x ?? 0) > (first?.x ?? 0)]).toEqual([where, first?.y, true]);
        }
        expect([where, await past(page)]).toEqual([where, []]);
      },
      host,
    );
  }, 30_000);

test("768 px of a desktop window: the stacked split scrolls in one piece, down to the end of its last column", async () => {
  await withPage(
    "two",
    1024,
    async (page) => {
      const end = await page.evaluate(() => {
        const split = document.querySelector<HTMLElement>(".k2-split");
        if (!split) return undefined;
        split.scrollTop = split.scrollHeight;
        const last = [...split.querySelectorAll<HTMLElement>(".k2-row")].at(-1);
        return {
          scrolls: split.scrollHeight > split.clientHeight + 1 && split.scrollTop > 0,
          last: last?.textContent?.includes("Rechnungsposten 16"),
          seen: (last?.getBoundingClientRect().bottom ?? Infinity) <= split.getBoundingClientRect().bottom + 0.5,
        };
      });
      expect(end).toEqual({ scrolls: true, last: true, seen: true });
    },
    768,
  );
}, 30_000);
