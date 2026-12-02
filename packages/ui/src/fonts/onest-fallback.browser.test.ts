import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs } from "../../test/browser";

// The local fallbacks of the Onest preset take the width and the line of the faces they stand in for, so a face that
// arrives late (`font-display: swap`) does not move the text around it.

const dist = resolve(import.meta.dir, "../../dist");
const preset = readFileSync(resolve(dist, "onest.css"), "utf8").replace(
  /url\(\.\/fonts\/([^)]+)\)/g,
  (_match, file: string) => `url(data:font/woff2;base64,${readFileSync(resolve(dist, "fonts", file)).toString("base64")})`,
);
const texts = [
  "Die Lieferung von Möbelhaus Ölberg & Söhne kam am Dienstag, drei Tage später als vereinbart.",
  "Rechnungen, die seit mehr als dreißig Tagen offen sind, stehen oben in der Liste.",
  "Wählen Sie ein Postfach aus, um die Nachrichten der letzten Woche zu sehen.",
];

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const { family, weights } of [
  { family: "Onest", weights: [400, 500, 600, 700] },
  { family: "Geist Mono", weights: [400] },
])
  for (const weight of weights)
    test(`${family} ${weight}: its fallback keeps the width and the line of a text`, async () => {
      const page = await browser.newPage();
      try {
        await page.setContent(`<!doctype html><html lang="de"><head><style>${preset}</style></head><body></body></html>`);
        const sizes = await page.evaluate(
          async ({ family, weight, texts }) => {
            const font = (name: string) => `${weight} 16px "${name}"`;
            const faces = await Promise.all([family, `${family} Fallback`].map((name) => document.fonts.load(font(name), texts.join(""))));
            const measure = (name: string) => {
              const span = document.createElement("span");
              span.style.cssText = `font:${font(name)};line-height:normal;white-space:nowrap;display:inline-block`;
              document.body.append(span);
              const boxes = texts.map((text) => {
                span.textContent = text;
                const { width, height } = span.getBoundingClientRect();
                return { width, height };
              });
              span.remove();
              return boxes;
            };
            return { loaded: faces.map((list) => list.length > 0), face: measure(family), fallback: measure(`${family} Fallback`) };
          },
          { family, weight, texts },
        );
        // a machine without an Arial or Courier New face (or their metric copies) has no fallback to measure
        expect(sizes.loaded).toEqual([true, true]);
        for (const [index, face] of sizes.face.entries()) {
          const fallback = sizes.fallback[index]!;
          expect(Math.abs(fallback.width / face.width - 1)).toBeLessThan(0.03);
          expect(Math.abs(fallback.height - face.height)).toBeLessThanOrEqual(1);
        }
      } finally {
        await page.close();
      }
    });
