import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-name-focus.client";

// #4547: once a detail opens, an app moves the focus to its name, so a screen reader says what opened. The name takes
// focus from a script and never from the Tab key, in every form of the head, and draws no ring: neither after a press
// of a key nor after a click.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-name-focus.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Whether the name has the focus, and what a person sees around it. */
const nameState = (page: Page) =>
  page.locator('.k2-pane h1:text-is("Sankt Johann")').evaluate((name: HTMLElement) => {
    const { outlineStyle, boxShadow } = getComputedStyle(name);
    return { focused: document.activeElement === name, outlineStyle, boxShadow };
  });

for (const head of ["block", "bar", "bar-meta"] as const)
  for (const width of [1440, 390])
    for (const by of ["click", "Enter"] as const)
      test(`${head}, ${width} px: a detail opened by ${by} gives its name the focus, without a ring`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 800 } });
        page.setDefaultTimeout(2000);
        const errors = pageErrors(page);
        try {
          await page.setContent(
            `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
          );
          await page.addScriptTag({ content: `window.__nameHead = "${head}";` });
          await page.addScriptTag({ content: client });
          await page.waitForFunction(() => window.__k2Mounted === true);
          await settled(page);
          const row = page.getByRole("button", { name: "Sankt Johann" });
          if (by === "click") await row.click();
          else {
            await row.focus();
            await page.keyboard.press("Enter");
          }
          await settled(page);
          expect(await nameState(page)).toEqual({ focused: true, outlineStyle: "none", boxShadow: "none" });
          // the Tab key goes on to what can be pressed, and does not stop at the name on its way back
          await page.keyboard.press("Tab");
          await settled(page);
          expect((await nameState(page)).focused).toBe(false);
          await page.keyboard.press("Shift+Tab");
          await settled(page);
          expect((await nameState(page)).focused).toBe(false);
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      });
