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

const withPage = async (kind: "own" | "editor", run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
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
    await settled(page);
    await run(page);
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
