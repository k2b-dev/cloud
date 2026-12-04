import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-hit.client";
import { measureV2Layout } from "./testing";

// A search's hits in rows (Hit, test/v2-hit.client.tsx): a quiet tint of the app's colour behind the hit, the words
// keep their ink, weight and place, so rows with marked hits stand exactly as the same rows without; light and dark.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-hit.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  for (const theme of ["light", "dark"])
    test(`${width} px, ${theme}: a hit is a quiet tint behind its words, and its row stands as without it`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      page.setDefaultTimeout(2000);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui" data-theme="${theme}"><div id="root"></div></body></html>`,
        );
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__k2Mounted === true);
        await settled(page);
        const found = await page.evaluate(() => {
          const marked = document.querySelector<HTMLElement>('.k2-list[aria-label="Mit Treffern"]')!;
          const plain = document.querySelector<HTMLElement>('.k2-list[aria-label="Ohne Treffer"]')!;
          const layout = (list: HTMLElement) =>
            [...list.querySelectorAll<HTMLElement>(".k2-row, .k2-row-title, .k2-row-l2, .k2-row-time, .k2-row-meta")].map((part) => {
              const box = part.getBoundingClientRect();
              return [box.x, box.y - list.getBoundingClientRect().y, box.width, box.height].map(Math.round).join(" ");
            });
          const hits = [...marked.querySelectorAll<HTMLElement>("mark.k2-hit")];
          return {
            same: JSON.stringify(layout(marked)) === JSON.stringify(layout(plain)),
            layout: layout(marked),
            hits: hits.map((hit) => {
              const own = getComputedStyle(hit);
              const around = getComputedStyle(hit.parentElement!);
              return {
                text: hit.textContent,
                part: hit.dataset.k2Part,
                ink: own.color === around.color,
                weight: own.fontWeight === around.fontWeight,
                font: own.font === around.font,
                tinted: own.backgroundColor !== "rgba(0, 0, 0, 0)" && own.backgroundColor !== around.backgroundColor,
              };
            }),
          };
        });
        expect(found.layout.length).toBeGreaterThan(0);
        expect(found.same).toBe(true);
        expect(found.hits).toEqual(Array(3).fill({ text: "Liefer", part: "Hit", ink: true, weight: true, font: true, tinted: true }));
        expect((await measureV2Layout(page)).problems).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 20_000);
