import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-input-amount.client";
import { measureV2Layout } from "./testing";

// The one amount of a dialog (Input amount, test/v2-input-amount.client.tsx): 24 px figures in a field of 48 px at
// every width, at its end before its quiet unit in 18/24; a button at its end keeps its own size; the ordinary field
// beside it keeps 36 px (44 px on the phone).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-input-amount.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const [width, ordinary] of [
  [1440, 36],
  [390, 44],
] as const)
  test(`${width} px: the amount stands in 24 px figures in a field of 48 px, its unit quiet beside it`, async () => {
    await withPage(width, async (page) => {
      const fields = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-dialog .k2-input")].map((field) => {
          const input = field.querySelector("input")!;
          const end = field.querySelector<HTMLElement>(".k2-input-end");
          const button = end?.querySelector<HTMLElement>(".k2-btn");
          const style = getComputedStyle(input);
          return {
            amount: field.hasAttribute("data-amount"),
            height: field.getBoundingClientRect().height,
            font: `${style.fontSize}/${style.lineHeight} ${style.fontWeight}`,
            align: style.textAlign,
            figures: style.fontVariantNumeric,
            unit:
              end && !button
                ? `${getComputedStyle(end).fontSize}/${getComputedStyle(end).lineHeight} ${getComputedStyle(end).fontWeight}`
                : null,
            // the value ends before its unit or button, the unit on the field's 12 px
            gap: end ? Math.round(end.getBoundingClientRect().left - input.getBoundingClientRect().right) : null,
            inner: end && !button ? Math.round(field.getBoundingClientRect().right - end.getBoundingClientRect().right) : null,
            button: button ? Math.round(button.getBoundingClientRect().height) : null,
          };
        }),
      );
      expect(fields).toEqual([
        {
          amount: true,
          height: 48,
          font: "24px/32px 500",
          align: "end",
          figures: "tabular-nums",
          unit: "18px/24px 400",
          gap: 8,
          inner: 13,
          button: null,
        },
        {
          amount: false,
          height: ordinary,
          font: width < 1024 ? "16px/20px 400" : "13px/20px 400",
          align: "start",
          figures: "normal",
          unit: null,
          gap: null,
          inner: null,
          button: null,
        },
        {
          amount: true,
          height: 48,
          font: "24px/32px 500",
          align: "end",
          figures: "tabular-nums",
          unit: null,
          gap: 8,
          inner: null,
          button: 28,
        },
      ]);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
