import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";

// An emoji in running text draws in colour, also where a system text font holds a plain glyph of it (#4376: 📦 in a
// title stood as an outline in Chromium). The font stacks of v2 and v1 name `k2-emoji`, the system's colour emoji
// limited to the signs Unicode draws in colour, before the system fonts. A text symbol keeps its glyph and its width.

const v2 = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// the preset without its files: the local faces stand in for the text, as before Onest arrives
const preset = readFileSync(resolve(import.meta.dir, "../fonts/onest.css"), "utf8").replace(/^@import[^;]*;$/gm, "");
const stacks = {
  v2: "var(--k2-font)",
  "v2 mono": "var(--k2-font-mono)",
  v1: "var(--k2b-font-sans)",
  "v1 mono": "var(--k2b-font-mono)",
};
const emoji = ["😀", "📦", "👍", "✅", "⭐", "👩‍💻"];
const symbols = ["✓", "★", "→", "⌘", "7", "a"];

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** For each stack and sign: its width at 20 px, and whether it is drawn in more hues than the colour of the text. */
const measure = async (page: Page, signs: string[], without = false) => {
  const spans = Object.entries(stacks)
    .flatMap(([name, stack]) => signs.map((sign) => `<span data-s="${name}" style="font-family: ${stack}">${sign}</span>`))
    .join("");
  const sheet = (css: string) => `<style>${without ? css.replaceAll('"k2-emoji", ', "") : css}</style>`;
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8">${sheet(v2)}${sheet(preset)}</head>` +
      `<body><div class="k2-ui"><div class="k2b-ui" style="font-size: 20px; color: #ff0000">${spans}</div></div></body></html>`,
  );
  await settled(page);
  return page.evaluate(async () => {
    await document.fonts.ready;
    const canvas = document.createElement("canvas");
    canvas.width = 48;
    canvas.height = 48;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    const found: Record<string, { sign: string; width: number; colour: boolean }[]> = {};
    for (const span of document.querySelectorAll<HTMLElement>("[data-s]")) {
      const style = getComputedStyle(span);
      context.clearRect(0, 0, 48, 48);
      context.font = `20px ${style.fontFamily}`;
      context.fillStyle = "#ff0000";
      context.textBaseline = "top";
      context.fillText(span.textContent!, 4, 4);
      const pixels = context.getImageData(0, 0, 48, 48).data;
      // a plain glyph has the red of the text alone, in any strength; a colour emoji has other hues
      let other = 0;
      for (let at = 0; at < pixels.length; at += 4) if (pixels[at + 3]! > 64 && (pixels[at + 1]! > 60 || pixels[at + 2]! > 60)) other += 1;
      const name = span.dataset.s!;
      const width = Math.round(span.getBoundingClientRect().width * 10) / 10;
      found[name] = [...(found[name] ?? []), { sign: span.textContent!, width, colour: other > 8 }];
    }
    return found;
  });
};

test("an emoji in running text draws in colour, in the text font and in monospace", async () => {
  const page = await browser.newPage();
  const errors = pageErrors(page);
  try {
    const found = await measure(page, emoji);
    const plain = Object.entries(found).flatMap(([name, signs]) =>
      signs.filter((sign) => !sign.colour).map((sign) => `${name} ${sign.sign}`),
    );
    expect(plain).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("a text symbol, a digit and a letter keep their glyph and their width", async () => {
  const page = await browser.newPage();
  try {
    const found = await measure(page, symbols);
    expect(found).toEqual(await measure(page, symbols, true));
    expect(Object.values(found).flatMap((signs) => signs.filter((sign) => sign.colour))).toEqual([]);
  } finally {
    await page.close();
  }
});
