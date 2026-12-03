import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-floating-bars.client";

// The floating bars share one look (approved mockup cloud-dev/selection-bar v8, decision of 02.12.): light in the
// app's colour, dark in n600 with n50; every word, symbol and key reads on the surface for any app colour; and each
// bar is concentric, its radius that of the button in its corner plus the room around it. Read from computed styles
// and painted colours, never from numbers in this test, so the rule cannot break quietly when a height or room changes.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-floating-bars.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const bars = ".k2-selbar, .k2-scroll > .k2-unsaved, .k2-actionbar";

const read = (page: Page) =>
  page.evaluate((selector) => {
    // a colour as the browser paints it: one pixel on a canvas
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    const rgb = (color: string, under = "#ffffff") => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = under;
      context.fillRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    const luminance = ([r, g, b]: number[]) => {
      const [x, y, z] = [r!, g!, b!].map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * x! + 0.7152 * y! + 0.0722 * z!;
    };
    const contrast = (one: number[], two: number[]) => {
      const [a, b] = [luminance(one), luminance(two)].sort((x, y) => y - x);
      return Math.round(((a! + 0.05) / (b! + 0.05)) * 100) / 100;
    };
    return [...document.querySelectorAll<HTMLElement>(selector)].map((bar) => {
      const style = getComputedStyle(bar);
      const ground = rgb(style.backgroundColor);
      const box = bar.getBoundingClientRect();
      // the button in the bar's right corner: the last one in sight
      const buttons = [...bar.querySelectorAll<HTMLElement>(".k2-btn")].filter((button) => button.getClientRects().length > 0);
      const corner = buttons.reduce((far, button) =>
        button.getBoundingClientRect().right > far.getBoundingClientRect().right ? button : far,
      );
      const place = corner.getBoundingClientRect();
      const words = [
        ...bar.querySelectorAll<HTMLElement>(".k2-btn:not([data-variant='primary']) .k2-btn-label, .k2-selbar-count, .k2-unsaved-text"),
      ]
        .filter((part) => part.getClientRects().length > 0)
        .map((part) => contrast(rgb(getComputedStyle(part).color, style.backgroundColor), ground));
      const marks = [...bar.querySelectorAll<HTMLElement>(".k2-btn:not([data-variant='primary']) > .k2-icon, kbd")]
        .filter((part) => part.getClientRects().length > 0 && !part.closest(".k2-btn[data-variant='primary']"))
        .map((part) => contrast(rgb(getComputedStyle(part).color, style.backgroundColor), ground));
      const primary = bar.querySelector<HTMLElement>(".k2-btn[data-variant='primary']");
      const filled = primary
        ? contrast(
            rgb(getComputedStyle(primary).color, getComputedStyle(primary).backgroundColor),
            rgb(getComputedStyle(primary).backgroundColor),
          )
        : null;
      return {
        bar: bar.className,
        look: [style.backgroundColor, style.color, style.boxShadow],
        radius: Number.parseFloat(style.borderTopRightRadius),
        cornerRadius: Number.parseFloat(getComputedStyle(corner).borderTopRightRadius),
        right: box.right - place.right - bar.clientLeft,
        top: place.top - box.top - bar.clientTop,
        words: Math.min(...words),
        marks: Math.min(...marks),
        filled,
      };
    });
  }, bars);

const open = async (width: number, theme: "light" | "dark", app: string, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss} .k2-ui { --k2-app: ${app}; }</style></head><body class="k2-ui"${theme === "dark" ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.locator(".k2-unsaved").waitFor();
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

// a blue, Mail's teal, Notebooks' yellow, the warm amber the maintainer named, a green, a violet, a red, a cyan, and
// colours near the turn between white and black ink: a lightness instead of the luminance chose wrong (#009900), and a
// mix of both inks stood grey right at the turn (#0079c9 and its neighbours)
const apps = [
  "#2563eb",
  "#0f766e",
  "#eab308",
  "#ca8a04",
  "#16a34a",
  "#7c3aed",
  "#dc2626",
  "#0891b2",
  "#009900",
  "#d6336c",
  "#1c7ed6",
  "#e8590c",
  "#868e96",
  "#0079c9",
  "#007acb",
  "#0078c7",
];

for (const width of [1440, 390])
  for (const theme of ["light", "dark"] as const)
    test(`${width} ${theme}: the floating bars share one look, read in every app colour, and are concentric`, async () => {
      for (const app of theme === "dark" ? apps.slice(0, 1) : apps)
        await open(width, theme, app, async (page) => {
          const found = await read(page);
          expect(found.map((one) => one.bar.split(" ")[0])).toEqual(["k2-selbar", "k2-unsaved", "k2-actionbar"]);
          // one look: the same surface, ink and shadow
          expect(new Set(found.map((one) => one.look.join(" | "))).size).toBe(1);
          for (const one of found) {
            // concentric: the corner's room the same on the right and at the top, and the radius the button's plus it
            expect({ app, bar: one.bar, top: Math.round(one.top) }).toEqual({ app, bar: one.bar, top: Math.round(one.right) });
            expect({ app, bar: one.bar, radius: one.radius }).toEqual({
              app,
              bar: one.bar,
              radius: one.cornerRadius + Math.round(one.right),
            });
            // words 4.5:1, symbols and keys 3:1, the filled action's words 4.5:1
            expect({ app, bar: one.bar, words: one.words >= 4.5, marks: one.marks >= 3, filled: (one.filled ?? 9) >= 4.5 }).toEqual({
              app,
              bar: one.bar,
              words: true,
              marks: true,
              filled: true,
            });
          }
        });
    }, 60_000);
