import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A chip with a state and a symbol shows one mark before its word: the symbol, in the state's colour, never the
// state's dot beside it. And the symbol's painted ink stands on the chip's centre, as the dot does: the 13 px icon box
// stood on a half pixel, and Chromium and WebKit both rounded its baseline down, so the ink sat 0.8 px low.

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { Chip } = await import("./marks");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let icons: string;
let browser: Browser;
beforeAll(async () => {
  // the real icon font, without a server or network: where the ink stands is the font's and the engine's
  icons = readFileSync(resolve(import.meta.dir, "../../dist/tabler.css"), "utf8");
  for (const match of icons.matchAll(/url\(([^)]+\.woff2[^)]*)\)/g)) {
    const font = readFileSync(resolve(import.meta.dir, "../../dist", match[1]!.split("?")[0]!));
    icons = icons.replace(match[0], `url(data:font/woff2;base64,${font.toString("base64")})`);
  }
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

// symbols drawn round their centre (a circle, a square), so the centre of their ink is the centre of their design
const chips = renderToString(() => [
  createComponent(Chip, { status: "ok", icon: "circle", children: "Geprüft" }),
  createComponent(Chip, { status: "warn", icon: "square", children: "Wartet" }),
  createComponent(Chip, { status: "bad", icon: "circle", children: "Fehlt" }),
  createComponent(Chip, { status: "neutral", icon: "square", quiet: true, children: "Im Lager" }),
  createComponent(Chip, { icon: "circle", children: "Ohne Zustand" }),
  createComponent(Chip, { tag: true, icon: "square", children: "Merkliste" }),
  createComponent(Chip, { status: "ok", children: "Nur Punkt" }),
]);

for (const [theme, width, scale] of [
  ["light", 1440, 1],
  ["light", 390, 2],
  ["dark", 1440, 1],
] as const)
  test(`${theme}, ${width} px, ${scale}x: a chip with a state and a symbol draws the symbol alone, its ink on the chip's centre`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 400 }, deviceScaleFactor: scale });
    const page = await context.newPage();
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de" data-theme="${theme}"><head><meta charset="utf-8"><style>${css}</style><style>${icons}</style><style>body{margin:0;padding:16px;display:flex;flex-wrap:wrap;gap:8px;align-items:start}</style></head><body class="k2-ui" data-theme="${theme}">${chips}</body></html>`,
      );
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      await settled(page);
      expect(await page.evaluate(() => document.fonts.check("13px tabler-icons"))).toBe(true);
      const png = (await page.screenshot()).toString("base64");
      const found = await page.evaluate(
        async ({ png, scale }) => {
          const image = new Image();
          image.src = `data:image/png;base64,${png}`;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const pixels = canvas.getContext("2d")!;
          pixels.drawImage(image, 0, 0);
          return [...document.querySelectorAll<HTMLElement>(".k2-chip")].map((chip) => {
            const icon = chip.querySelector<HTMLElement>(":scope > .k2-icon");
            const box = chip.getBoundingClientRect();
            const result = {
              text: chip.textContent,
              dots: chip.querySelectorAll(":scope > .k2-dot").length,
              icons: chip.querySelectorAll(":scope > .k2-icon").length,
              ink: icon ? getComputedStyle(icon).color : undefined,
              chipInk: getComputedStyle(chip).color,
              offset: undefined as number | undefined,
            };
            if (!icon) return result;
            // the centre of the painted ink in the icon's column, weighted by how far each pixel is from the ground
            const column = icon.getBoundingClientRect();
            const x0 = Math.floor(column.left * scale);
            const x1 = Math.ceil(column.right * scale);
            const y0 = Math.floor(box.top * scale);
            const y1 = Math.ceil(box.bottom * scale);
            const data = pixels.getImageData(x0, y0, x1 - x0, y1 - y0).data;
            const ground = [
              ...pixels.getImageData(Math.floor(box.left * scale) + 2, Math.floor((box.top + box.height / 2) * scale), 1, 1).data,
            ];
            let sum = 0;
            let weight = 0;
            for (let y = 0; y < y1 - y0; y++)
              for (let x = 0; x < x1 - x0; x++) {
                const at = (y * (x1 - x0) + x) * 4;
                const distance = [0, 1, 2].reduce((total, channel) => total + Math.abs(data[at + channel]! - ground[channel]!), 0);
                sum += distance * (y0 + y + 0.5);
                weight += distance;
              }
            result.offset = Math.round((sum / weight / scale - (box.top + box.height / 2)) * 100) / 100;
            return result;
          });
        },
        { png, scale },
      );
      for (const chip of found) {
        const label = JSON.stringify(chip);
        if (chip.text === "Nur Punkt") {
          expect(chip.dots, label).toBe(1);
          continue;
        }
        // one mark: the symbol takes the place of the dot
        expect(chip.dots, label).toBe(0);
        expect(chip.icons, label).toBe(1);
        // the symbol speaks in the chip's ink, so a state's symbol has the state's colour
        expect(chip.ink, label).toBe(chip.chipInk);
        expect(Math.abs(chip.offset!), label).toBeLessThanOrEqual(0.45);
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
