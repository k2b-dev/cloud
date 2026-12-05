import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-button-ai.client";
import { describeV2Page } from "./testing";

// `Button variant="ai"` (test/v2-button-ai.client.tsx): the assistant's deed is filled plum with white words in light and
// dark, readable, and it is no primary action, so it stands beside the page's one primary without a finding.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-button-ai.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 390])
    test(`${theme} at ${width} px: the assistant's deed is plum and readable, and no second primary action`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      page.setDefaultTimeout(2000);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="de"${theme === "dark" ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
        );
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__k2Mounted === true);
        await settled(page);
        const ai = page.getByRole("button", { name: "Mit Gustav klären", exact: true });
        expect(await ai.getAttribute("data-variant")).toBe("ai");
        const look = await ai.evaluate((button) => {
          const style = getComputedStyle(button);
          const luminance = (color: string) => {
            const [r, g, b] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map((value) => {
              const c = Number(value) / 255;
              return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
          };
          const [a, b] = [luminance(style.backgroundColor), luminance(style.color)];
          return {
            fill: style.backgroundColor,
            edge: style.borderTopColor,
            words: style.color,
            sign: getComputedStyle(button.querySelector(".k2-icon")!).color,
            contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
          };
        });
        expect(look).toEqual({
          fill: "rgb(142, 27, 111)",
          edge: "rgb(142, 27, 111)",
          words: "rgb(255, 255, 255)",
          sign: "rgb(255, 255, 255)",
          contrast: expect.any(Number),
        });
        expect(look.contrast).toBeGreaterThanOrEqual(4.5);
        // the head's primary stays the page's one primary action: the plum deed beside it is no second
        expect(await describeV2Page(page, "#root")).not.toContain("primary buttons");
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
