import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-compact.client";
import { measureV2Layout } from "./testing";

// A record's compact head in a side panel (approved mockup cloud-dev/chat-panel-v2 v5, test/v2-record-compact.client.tsx):
// the name in a row's strong words, the thread shown chosen right beside it with a dot for news elsewhere, and the
// switcher keeps its words while a long name is cut.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-compact.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, name: string | undefined, run: (page: Page) => Promise<void>, thread?: string) => {
  const phone = width < 768;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (name) await page.evaluate((value) => Object.assign(window, { __k2Name: value }), name);
    if (thread) await page.evaluate((value) => Object.assign(window, { __k2Thread: value }), thread);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** The name's type, and where the name, the switcher and the head's end stand. */
const head = (page: Page) =>
  page.evaluate(() => {
    const name = document.querySelector<HTMLElement>(".k2-record-name")!;
    const switcher = document.querySelector<HTMLElement>(".k2-record-switch > .k2-btn")!;
    const end = document.querySelector<HTMLElement>('[data-slot="head"] .k2-bar-end')!;
    const box = (element: Element) => element.getBoundingClientRect();
    const middle = (element: Element) => box(element).top + box(element).height / 2;
    return {
      font: `${getComputedStyle(name).fontWeight} ${getComputedStyle(name).fontSize}/${getComputedStyle(name).lineHeight}`,
      // the switcher stands on the name's line, right after it
      sameLine: Math.abs(middle(name) - middle(switcher)) <= 1,
      // from the end of the name to the switcher's words
      gap: Math.round(box(switcher.querySelector(".k2-btn-label")!).left - box(name).right),
      // the switcher keeps its words whole; the name gives way with "…"
      switcherWhole: switcher.scrollWidth <= switcher.clientWidth + 0.5,
      nameCut: name.scrollWidth > name.clientWidth + 0.5,
      beforeEnd: box(switcher).right <= box(end).left + 0.5,
      words: switcher.textContent?.trim(),
      chevron: !!switcher.querySelector('.k2-icon[data-name="chevron-down"], .ti-chevron-down'),
      dot: (() => {
        const dot = switcher.querySelector(".k2-dot");
        return dot ? { role: dot.getAttribute("role"), label: dot.getAttribute("aria-label") } : null;
      })(),
    };
  });

for (const width of [400, 390, 1440])
  test(`${width} px: the compact name in a row's strong words, the thread chosen right beside it, its dot named`, async () => {
    await withPage(width, undefined, async (page) => {
      const found = await head(page);
      expect(found.font).toBe("600 14px/20px");
      expect(found.sameLine).toBe(true);
      expect(found.gap).toBe(10);
      expect(found.switcherWhole).toBe(true);
      expect(found.nameCut).toBe(false);
      expect(found.chevron).toBe(true);
      expect(found.dot).toEqual({ role: "img", label: "Neues in einem anderen Thread" });
      // the switcher's name is its words and its dot's
      expect(await page.getByRole("button", { name: "Alle Threads Neues in einem anderen Thread", exact: true }).count()).toBe(1);
      expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
      // choosing another thread shows it in the switcher
      await page.getByRole("button", { name: /^Alle Threads/ }).click();
      await page.getByRole("menuitemradio", { name: "Rückfragen" }).click();
      await page.waitForFunction(() => document.querySelector(".k2-record-switch .k2-btn")?.textContent?.includes("Rückfragen"));
      expect(await page.evaluate(() => window.__k2Chosen)).toEqual(["Rückfragen"]);
    });
  });

for (const width of [400, 390])
  test(`${width} px: a long name is cut with "…", the switcher keeps its words before the head's end`, async () => {
    await withPage(width, "Nora Weber, Tobias Brandt, Lena Hoffmann, Jonas Keller und 38 weitere", async (page) => {
      const found = await head(page);
      expect(found.nameCut).toBe(true);
      expect(found.switcherWhole).toBe(true);
      expect(found.beforeEnd).toBe(true);
      expect(found.words).toBe("Alle Threads");
      expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
    });
  });

for (const width of [400, 390])
  test(`${width} px: a switcher with long words keeps them in sight beside a long name, which gives way below its 8ch`, async () => {
    await withPage(
      width,
      "Nora Weber, Tobias Brandt, Lena Hoffmann, Jonas Keller und 38 weitere",
      async (page) => {
        const found = await page.evaluate(() => {
          const switcher = document.querySelector<HTMLElement>(".k2-record-switch > .k2-btn")!;
          // the nearest part that cuts what overflows it
          let clip = switcher.parentElement;
          while (clip && getComputedStyle(clip).overflowX === "visible") clip = clip.parentElement;
          const own = switcher.getBoundingClientRect();
          const room = clip!.getBoundingClientRect();
          const label = switcher.querySelector<HTMLElement>(".k2-btn-label")!;
          return {
            inside: own.left >= room.left - 0.5 && own.right <= room.right + 0.5,
            whole: label.scrollWidth <= label.clientWidth + 0.5,
            words: switcher.textContent?.trim(),
          };
        });
        expect(found).toEqual({ inside: true, whole: true, words: "Lieferung und Terminabstimmung" });
        expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
      },
      "Lieferung und Terminabstimmung",
    );
  });
