import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-whole-pixel.client";
import { measureV2Layout } from "./testing";

// Framed parts on whole device pixels (test/v2-whole-pixel.client.tsx, measureV2Layout `pixel`): a Dialog and a Toast
// centred in a window of an odd width, Steps and Cells in equal columns of a pane whose width divides into fractions.
// A frame's edge on a fraction of a device pixel smears its line over two, or gives its sides unequal widths.
// Chromium and WebKit, DPR 1 and 2.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 auto 0 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-whole-pixel.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

// windows and columns of odd widths: 1001 / 5 steps and / 3 cells, a centred box of an even width in an odd window
for (const [width, column] of [
  [1441, 1001],
  [391, 391],
] as const)
  for (const deviceScaleFactor of [1, 2])
    for (const overlay of [undefined, "dialog", "toast"] as const)
      test(`${width} px, column ${column}, DPR ${deviceScaleFactor}${overlay ? `, ${overlay}` : ""}: every frame on whole device pixels`, async () => {
        const phone = width < 768;
        const context = await browser.newContext({
          viewport: { width, height: 800 },
          deviceScaleFactor,
          isMobile: phone,
          hasTouch: phone,
        });
        const page = await context.newPage();
        page.setDefaultTimeout(2000);
        const errors = pageErrors(page);
        try {
          await page.setContent(
            `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root" style="width: ${column}px"></div></body></html>`,
          );
          await page.evaluate((open) => (window.__k2Overlay = open), overlay);
          await page.addScriptTag({ content: client });
          await page.waitForFunction(() => window.__k2Mounted === true);
          if (overlay === "dialog") await page.locator('[role="dialog"]').waitFor();
          if (overlay === "toast") await page.getByText("Lieferung 4711 angenommen").waitFor();
          const { pixel } = await measureV2Layout(page);
          console.log("PIXEL", width, deviceScaleFactor, overlay, JSON.stringify(pixel));
          // the painted columns across the first divider of the cells and across the toast's left edge
          const profile = async (x: number, y: number) => {
            const png = await page.screenshot({ clip: { x: Math.floor(x) - 3, y: Math.floor(y), width: 7, height: 1 }, scale: "device" });
            return page.evaluate(async (data) => {
              const img = new Image();
              img.src = `data:image/png;base64,${data}`;
              await img.decode();
              const canvas = document.createElement("canvas");
              canvas.width = img.width;
              canvas.height = img.height;
              const context = canvas.getContext("2d")!;
              context.drawImage(img, 0, 0);
              const pixels = context.getImageData(0, 0, img.width, 1).data;
              return Array.from({ length: img.width }, (_, i) => pixels[i * 4]).join(",");
            }, png.toString("base64"));
          };
          const cell = await page.evaluate(() => {
            const r = document.querySelectorAll(".k2-cell")[1]!.getBoundingClientRect();
            return { x: r.left, y: r.top + 10 };
          });
          console.log("CELL", width, deviceScaleFactor, overlay, cell.x, await profile(cell.x, cell.y));
          const toastBox = await page.evaluate(() => {
            const t = document.querySelector(".k2-toasts > *");
            if (!t) return null;
            const r = t.getBoundingClientRect();
            return { x: r.left, y: r.top + 22, style: getComputedStyle(t).border + " | " + getComputedStyle(t).boxShadow };
          });
          if (toastBox) console.log("TOASTEDGE", width, deviceScaleFactor, toastBox.x, toastBox.style, await profile(toastBox.x, toastBox.y));
          console.log(
            "TOAST",
            await page.evaluate(() => {
              const t = document.querySelector(".k2-toast, .k2-toasts > *");
              if (!t) return null;
              const s = getComputedStyle(t);
              return [JSON.stringify(t.getBoundingClientRect()), s.border, s.boxShadow, s.borderRadius];
            }),
          );
          expect(pixel).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 30_000);
