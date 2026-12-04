import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-notice-neutral.client";
import { measureV2Layout } from "./testing";

// A neutral notice (Notice tone="neutral", test/v2-notice-neutral.client.tsx): words to read that are no warning. Its
// ground is --k2-n100, a card's frame the line of the page, its sign quiet (info-circle in --k2-subtle); its words read
// as a note's do. The note beside it stays yellow.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-notice-neutral.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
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

for (const width of [1440, 390])
  test(`${width} px: a neutral notice is grey with a quiet sign, a neutral card framed by the page's line; a note stays yellow`, async () => {
    await withPage(width, async (page) => {
      const found = await page.evaluate(() => {
        // a token as the browser resolves it, through a probe that takes it as its colour
        const token = (name: string) => {
          const probe = document.createElement("span");
          probe.style.color = `var(${name})`;
          document.querySelector(".k2-pane")!.append(probe);
          const value = getComputedStyle(probe).color;
          probe.remove();
          return value;
        };
        const notices = [...document.querySelectorAll<HTMLElement>(".k2-notice")];
        const read = (notice: HTMLElement) => {
          const style = getComputedStyle(notice);
          const sign = notice.querySelector<HTMLElement>(":scope > .k2-icon");
          return {
            tone: notice.dataset.tone,
            role: notice.getAttribute("role"),
            ground: style.backgroundColor,
            frame: notice.hasAttribute("data-inset") ? style.borderTopColor : style.borderBottomColor,
            sign: sign?.dataset.name,
            signColour: sign ? getComputedStyle(sign).color : undefined,
            words: getComputedStyle(notice.querySelector(".k2-notice-text")!).fontSize,
          };
        };
        return {
          n100: token("--k2-n100"),
          line: token("--k2-line"),
          subtle: token("--k2-subtle"),
          noteTint: token("--k2-note-tint"),
          rowSize: (() => {
            const probe = document.createElement("span");
            probe.style.font = "var(--k2-t-row)";
            document.querySelector(".k2-pane")!.append(probe);
            const size = getComputedStyle(probe).fontSize;
            probe.remove();
            return size;
          })(),
          notices: notices.map(read),
        };
      });
      const neutral = {
        tone: "neutral",
        role: "note",
        ground: found.n100,
        frame: found.line,
        sign: "info-circle",
        signColour: found.subtle,
      };
      expect(found.notices.slice(0, 3).map(({ words: _words, ...rest }) => rest)).toEqual([neutral, neutral, neutral]);
      // its words read as a note's: the row's type, as in every tone (notice-tones.browser.test.ts)
      expect(found.notices.map((notice) => notice.words)).toEqual(Array.from({ length: 4 }, () => found.rowSize));
      const note = found.notices[3]!;
      expect({ tone: note.tone, ground: note.ground, sign: note.sign }).toEqual({ tone: "note", ground: found.noteTint, sign: "note" });
      expect(note.frame).not.toBe(found.line);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

test("390 px: an untitled neutral band keeps its sign beside its first line, as a note does", async () => {
  await withPage(390, async (page) => {
    const offset = await page.evaluate(() => {
      const band = document.querySelectorAll<HTMLElement>(".k2-notice")[1]!;
      const centre = (element: Element) => {
        const box = element.getBoundingClientRect();
        return box.top + box.height / 2;
      };
      const words = band.querySelector(".k2-notice-text")!;
      const lineHeight = Number.parseFloat(getComputedStyle(words).lineHeight);
      return Math.abs(centre(band.querySelector(":scope > .k2-icon")!) - (words.getBoundingClientRect().top + lineHeight / 2));
    });
    expect(offset).toBeLessThanOrEqual(1);
  });
}, 20_000);
