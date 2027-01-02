import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { selectionFourActions, unsavedFailed } from "../../test/bars-0.102.0-fixture";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";

// An application that still uses Cloud 0.102.0 draws its bars with that release's markup, while its stylesheet comes
// from the newer Core (test/bars-0.102.0-fixture.ts). What a person does there still works: every word of a failed
// save's reason can be read and both buttons pressed, and each of four actions of a selection can be pressed on the phone
// as on the desktop. The 0.102.0 SelectionBar folds its actions by `--k2-selbar-button`, which this checks too.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, markup: string, run: (page: Page) => Promise<void>) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 760 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** The words of the reason that something else covers, or that stand outside the room it has. */
const unreadable = (page: Page) =>
  page.evaluate(() => {
    const reason = document.querySelector(".k2-unsaved-why")!;
    const room = reason.getBoundingClientRect();
    const words: string[] = [];
    const walker = document.createTreeWalker(reason, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      for (const match of node.textContent!.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        for (const box of range.getClientRects()) {
          const x = box.left + box.width / 2;
          const y = box.top + box.height / 2;
          const painted = document.elementFromPoint(x, y);
          const inside = x >= room.left && x <= room.right && y >= room.top && y <= room.bottom;
          if (!inside || !painted || !reason.contains(painted)) words.push(match[0]);
        }
      }
    return words;
  });

for (const width of [1440, 390]) {
  test(`${width} px: every word of a failed save's reason can be read, and both buttons can be pressed`, async () => {
    await withPage(width, unsavedFailed, async (page) => {
      expect(await unreadable(page)).toEqual([]);
      for (const name of ["Discard", "Try again"]) await page.getByRole("button", { name, exact: true }).click({ trial: true });
    });
  }, 20_000);

  test(`${width} px: each of four actions of a selection and the way out can be pressed`, async () => {
    await withPage(width, selectionFourActions, async (page) => {
      const names = ["Move", "Print labels", "Export", "Change price", "Clear selection"];
      for (const name of names) await page.getByRole("button", { name, exact: true }).click({ trial: true });
      // the 0.102.0 script measures with this, to fold what has no room into its menu
      await settled(page);
      const measured = await page.locator(".k2-selbar").evaluate((bar) => getComputedStyle(bar).getPropertyValue("--k2-selbar-button"));
      const button = await page.getByRole("button", { name: "Export" }).boundingBox();
      expect(Number.parseFloat(measured)).toBe(button!.width);
    });
  }, 20_000);
}
