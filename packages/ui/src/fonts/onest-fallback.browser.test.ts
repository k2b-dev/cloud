import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../test/browser";

// The local fallbacks of the Onest preset come close to the width and the line of the faces they stand in for, so a face
// that arrives late (`font-display: swap`) moves the text around it less.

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

// WebKit on Linux finds a local face by its family name only, so it has no bold fallback to measure
for (const weight of browserName === "webkit" ? [400, 500] : [400, 500, 600, 700])
  test(`Onest ${weight}: its fallback keeps the width and the line of a text`, async () => {
    const page = await browser.newPage();
    try {
      const lines = (family: string, name: string) =>
        texts
          .map(
            (text) =>
              `<div><span data-face="${name}" style="display:inline-block;white-space:nowrap;font:${weight} 16px '${family}';line-height:normal">${text.replace("&", "&amp;")}</span></div>`,
          )
          .join("");
      await page.setContent(
        `<!doctype html><html lang="de"><head><style>${preset}</style></head><body>${lines("Onest", "onest")}${lines("Onest Fallback", "fallback")}</body></html>`,
      );
      const loaded = await page.evaluate(
        async ({ weight, text }) =>
          (await Promise.all(["Onest", "Onest Fallback"].map((name) => document.fonts.load(`${weight} 16px "${name}"`, text)))).map(
            (faces) => faces.length > 0,
          ),
        { weight, text: texts.join("") },
      );
      // needs an Arial or one of its metric copies (Liberation Sans, Arimo)
      expect(loaded).toEqual([true, true]);
      await settled(page);
      const [onest, fallback] = await page.evaluate(() =>
        ["onest", "fallback"].map((name) =>
          [...document.querySelectorAll(`[data-face="${name}"]`)].map((line) => {
            const { width, height } = line.getBoundingClientRect();
            return { width, height };
          }),
        ),
      );
      expect(onest).toHaveLength(texts.length);
      for (const [index, face] of onest!.entries()) {
        expect(Math.abs(fallback![index]!.width / face.width - 1)).toBeLessThan(0.03);
        expect(Math.abs(fallback![index]!.height - face.height)).toBeLessThanOrEqual(1);
      }
    } finally {
      await page.close();
    }
  });
