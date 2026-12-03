import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-notice-deeds.client";
import { measureV2Layout } from "./testing";

// A notice with four deeds (`Notice deeds`, test/v2-notice-deeds.client.tsx, approved proposal A): the deeds stand on
// a line of their own under the words, on their edge, all of one height and one type, the first framed and the others
// quiet on its baseline; on a phone two to a line, the lines of one height and one gap. The band has as much room
// above and below as at its side, and room before the note that follows.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-notice-deeds.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const phone = width < 768;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** The band's room, where the words and the deeds stand, and each deed's box, type and look. */
const read = (page: Page) =>
  page.evaluate(() => {
    const band = document.querySelector<HTMLElement>(".k2-notice")!;
    const style = getComputedStyle(band);
    const words = band.querySelector(".k2-notice-text")!.getBoundingClientRect();
    const deeds = [...band.querySelectorAll<HTMLElement>(".k2-notice-deeds > .k2-btn")].map((deed) => {
      const box = deed.getBoundingClientRect();
      const look = getComputedStyle(deed);
      return {
        left: Math.round(box.left),
        top: Math.round(box.top),
        height: Math.round(box.height),
        font: `${look.fontSize} ${look.fontWeight}`,
        framed: look.borderTopColor !== "rgba(0, 0, 0, 0)" && look.borderTopStyle !== "none",
      };
    });
    const next = document.querySelector(".k2-notice + .k2-text")!.getBoundingClientRect();
    return {
      roomTop: Math.round(Number.parseFloat(style.paddingTop)),
      roomSide: Math.round(Number.parseFloat(style.paddingLeft)),
      roomBottom: Math.round(Number.parseFloat(style.paddingBottom)),
      wordsLeft: Math.round(words.left),
      deeds,
      gapToNext: Math.round(next.top - band.getBoundingClientRect().bottom),
    };
  });

for (const width of [1440, 390])
  test(`${width} px: four deeds under the words on their edge, of one size, the first framed; room above as at the side`, async () => {
    await withPage(width, async (page) => {
      const found = await read(page);
      expect(found.roomTop).toBe(found.roomSide);
      expect(found.roomBottom).toBe(found.roomSide);
      expect(found.gapToNext).toBeGreaterThanOrEqual(16);
      expect(found.deeds.map((deed) => deed.framed)).toEqual([true, false, false, false]);
      expect(new Set(found.deeds.map((deed) => deed.height)).size).toBe(1);
      expect(new Set(found.deeds.map((deed) => deed.font)).size).toBe(1);
      // the framed deed starts on the words' edge, and the first deed of each line too
      const lines = [...new Set(found.deeds.map((deed) => deed.top))];
      for (const top of lines)
        expect(Math.min(...found.deeds.filter((deed) => deed.top === top).map((deed) => deed.left))).toBe(found.wordsLeft);
      if (width < 768) {
        // two to a line, the lines one gap apart
        expect(lines.length).toBe(2);
        expect(found.deeds.filter((deed) => deed.top === lines[0]).length).toBe(2);
        expect(lines[1]! - lines[0]!).toBe(found.deeds[0]!.height + 8);
      } else expect(lines.length).toBe(1);
      expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
    });
  });

test("1440 px: each deed does its own deed", async () => {
  await withPage(1440, async (page) => {
    for (const name of ["Erneut versuchen", "In diesem Tab bearbeiten", "Text kopieren", "Verwerfen"])
      await page.getByRole("button", { name, exact: true }).click();
    expect(await page.evaluate(() => window.__k2NoticeDeeds)).toEqual([
      "Erneut versuchen",
      "In diesem Tab bearbeiten",
      "Text kopieren",
      "Verwerfen",
    ]);
  });
});
