import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-content.client";

// Under the pointer the open and the chosen row of a table go one step stronger. Every word in them keeps 4.5:1 there
// (WCAG 1.4.3), whatever colour the app has or a person picks (#7367).
const css = shippedV2Css(readFileSync(resolve(import.meta.dir, "v2.css"), "utf8"));
let browser: Browser;
let client: string;
beforeAll(async () => {
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-content.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => browser?.close());

// four steps of each channel, and the light colours that came out too weak first
const channel = ["00", "55", "aa", "ff"];
const apps = ["#eab308", "#facc15", ...channel.flatMap((r) => channel.flatMap((g) => channel.map((b) => `#${r}${g}${b}`)))];

/** The words of the row under the pointer that stay under 4.5:1, for each of the colours, and how many words there are. */
const weak = (page: Page, colours: readonly string[], as: "app" | "accent") =>
  page.evaluate(
    ({ colours, as }) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const pixel = canvas.getContext("2d", { willReadFrequently: true })!;
      const seen = new Map<string, number>();
      const light = (colour: string) => {
        const known = seen.get(colour);
        if (known !== undefined) return known;
        pixel.fillStyle = "#000";
        pixel.fillStyle = colour;
        pixel.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...pixel.getImageData(0, 0, 1, 1).data].map((value) => {
          const part = value / 255;
          return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
        });
        const sum = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        seen.set(colour, sum);
        return sum;
      };
      const row = document.querySelector("table > tbody > tr:hover, .k2-table-phone .k2-row:hover")!;
      const words = [...row.querySelectorAll<HTMLElement>("*")].filter(
        (element) =>
          element.checkVisibility() &&
          !element.closest("[popover], dialog, .k2-sr") &&
          [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()),
      );
      const found: string[] = [];
      for (const colour of colours) {
        if (as === "app") document.body.style.setProperty("--k2-app", colour);
        else window.__accent(colour);
        for (const word of words) {
          // in light the app's own ink follows the app's colour and is as readable as that; a picked colour is worked out
          if (as === "app" && !document.documentElement.classList.contains("dark") && word.dataset.tone === "app") continue;
          const ground = getComputedStyle(word.closest("td") ?? row).backgroundColor;
          const [high, low] = [light(getComputedStyle(word).color), light(ground)].sort((a, b) => b - a);
          const ratio = (high! + 0.05) / (low! + 0.05);
          if (ratio < 4.5) found.push(`${colour} ${word.textContent} ${ratio.toFixed(2)}`);
        }
      }
      return { words: words.length, found };
    },
    { colours, as },
  );

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 390])
    test(`${theme}, ${width} px: every word of the open and the chosen row under the pointer keeps 4.5:1`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(5000);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="en" class="${theme}"><head><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } * { transition: none !important; }</style></head><body class="k2-ui"><div id="root"></div><script>window.__tableContent = { scene: "inks" }</script></body></html>`,
        );
        await page.addScriptTag({ content: client });
        await settled(page);
        // the open row, the chosen row, and in columns the cell of the chosen row that a press edits
        const row = (name: string) => page.locator("tbody > tr:visible, .k2-row:visible").filter({ hasText: name });
        for (const [at, target] of [
          ["the open row", row("Northwind Studio")],
          ["the chosen row", row("Blue Harbor Books")],
          ...(width === 1440 ? [["the cell to edit", row("Blue Harbor Books").locator("[data-edit-column]")] as const] : []),
        ] as const) {
          await hoverInPlace(target);
          await settled(page);
          for (const as of ["app", "accent"] as const) {
            const { words, found } = await weak(page, apps, as);
            expect(words).toBeGreaterThan(7);
            expect({ at, as, found }).toEqual({ at, as, found: [] });
            await page.evaluate(() => window.__accent(undefined));
          }
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
