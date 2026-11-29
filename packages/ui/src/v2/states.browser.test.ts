import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-states.client";
import { measureV2Layout } from "./testing";

// The states of a chip beyond ok, warn and bad (test/v2-states.client.tsx): neutral is a grey dot, open a hollow ring,
// running a ring that turns, and stands still where the person asks for less motion. Every dot keeps its 8 px, so a
// state that changes moves nothing; every state keeps its word.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-states.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, reduced: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  if (reduced) await page.emulateMedia({ reducedMotion: "reduce" });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Each quiet state at the end of the rows: its word, its dot's size, fill, ring and motion. */
const dots = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[aria-label="Dienste"] .k2-chip[data-quiet]')].map((chip) => {
      const dot = chip.querySelector<HTMLElement>(".k2-dot")!;
      const style = getComputedStyle(dot);
      return {
        word: chip.textContent,
        // the box it takes in the line (a turning ring's drawn box is larger while it turns)
        size: `${dot.offsetWidth}x${dot.offsetHeight}`,
        filled: style.backgroundColor !== "rgba(0, 0, 0, 0)",
        ring: style.boxShadow !== "none" || style.borderTopStyle !== "none",
        turns: style.animationName !== "none",
      };
    }),
  );

for (const width of [1440, 1024, 390])
  test(`${width} px: neutral is a grey dot, open a hollow ring, running a turning ring; all 8 px with their word`, async () => {
    await withPage(width, false, async (page) => {
      const found = await dots(page);
      expect(found.map((each) => each.word)).toEqual([
        "Online",
        "Fehlerfrei",
        "Prüfen",
        "Offline seit 10:40",
        "Öffnet Sa. um 10:00",
        "Läuft",
      ]);
      expect(new Set(found.map((each) => each.size))).toEqual(new Set(["8x8"]));
      expect(found.map((each) => [each.filled, each.ring, each.turns])).toEqual([
        [true, false, false],
        [true, false, false],
        [true, false, false],
        [true, false, false],
        [false, true, false],
        [false, true, true],
      ]);
      // neutral is grey: no colour of a state that asks for something
      const [neutral, ok] = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[aria-label="Dienste"] .k2-dot')]
          .slice(0, 2)
          .map((dot) => getComputedStyle(dot).backgroundColor),
      );
      expect(neutral).not.toBe(ok);
      const [r, g, b] = neutral!.match(/\d+/g)!.map(Number);
      expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!)).toBeLessThanOrEqual(12);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

test("less motion: the running ring stands still and stays a ring", async () => {
  await withPage(1440, true, async (page) => {
    const found = await dots(page);
    expect(found.at(-1)).toEqual({ word: "Läuft", size: "8x8", filled: false, ring: true, turns: false });
  });
}, 20_000);
