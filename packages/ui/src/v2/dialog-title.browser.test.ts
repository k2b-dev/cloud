import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-dialog-title.client";

// The title of a dialog and of a question (test/v2-dialog-title.client.tsx). A short one stands in the middle of the
// head's usual height. A long one, also one without a space, wraps: every letter of it shows, inside the dialog and
// beside the close button, which stays where it was.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-dialog-title.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const show = async (page: Page, title: string, kind: "dialog" | "question") => {
  await page.evaluate(([title, kind]) => window.__k2ShowTitle(title, kind), [title, kind] as const);
  await page.locator(".k2-dialog").waitFor();
  await settled(page);
  const measured = await page.evaluate(() => {
    const dialog = document.querySelector<HTMLElement>(".k2-dialog")!;
    const head = dialog.querySelector<HTMLElement>('[data-slot="head"] > .k2-bar')!;
    const text = document.createRange();
    text.selectNodeContents(dialog.querySelector(".k2-dialog-title")!);
    const lines = [...text.getClientRects()];
    const [box, bar, button] = [
      dialog.getBoundingClientRect(),
      head.getBoundingClientRect(),
      head.querySelector("button")?.getBoundingClientRect(),
    ];
    const first = lines[0]!;
    const right = Math.max(...lines.map((line) => line.right));
    return {
      lines: new Set(lines.map((line) => Math.round(line.top))).size,
      head: Math.round(bar.height),
      usual: Number.parseFloat(getComputedStyle(head).getPropertyValue("--k2-h-head")),
      inside: right <= box.right && Math.max(...lines.map((line) => line.bottom)) <= bar.bottom,
      scrolls: dialog.scrollWidth > dialog.clientWidth,
      // how far the first line stands from the middle of the button, or of the head without one
      off: Math.abs((first.top + first.bottom) / 2 - (button ? (button.top + button.bottom) / 2 : (bar.top + bar.bottom) / 2)),
      free: button ? right <= button.left : true,
      button: button && [Math.round(box.right - button.right), Math.round(button.top - box.top)],
    };
  });
  await page.keyboard.press("Escape");
  await page.locator(".k2-dialog").waitFor({ state: "detached" });
  return measured;
};

for (const width of [1440, 390])
  for (const kind of ["dialog", "question"] as const)
    test(`${width}: a ${kind} shows a title of 120 letters without a space beside a free close button`, async () => {
      const phone = width < 1024;
      const context = await browser.newContext({
        viewport: { width, height: 844 },
        isMobile: phone,
        hasTouch: phone,
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      page.setDefaultTimeout(3000);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
        );
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__k2Mounted === true);
        const short = await show(page, "Name und Zeichen", kind);
        expect(short).toMatchObject({ lines: 1, head: short.usual, inside: true, scrolls: false, free: true });
        expect(short.off).toBeLessThanOrEqual(1);
        const long = await show(page, "Ablageordnung".repeat(10).slice(0, 120), kind);
        expect(long).toMatchObject({ inside: true, scrolls: false, free: true, button: short.button });
        expect(long.lines).toBeGreaterThan(1);
        if (kind === "dialog") expect(long.off).toBeLessThanOrEqual(1);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
