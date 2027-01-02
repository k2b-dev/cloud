import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { inlineIconSheet } from "../../test/icon-font";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-compact.client";
import { measureV2Layout } from "./testing";

// A record's compact head in a side panel (approved mockup cloud-dev/chat-panel-v2 v5, test/v2-record-compact.client.tsx):
// the name in a row's strong words, the thread shown chosen right beside it with a dot for news elsewhere, and the
// switcher keeps its words while a long name is cut.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// the symbols' font, so the chevron has its width as in an app
const iconCss = inlineIconSheet();
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-compact.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, name: string | undefined, run: (page: Page) => Promise<void>, thread?: string, keys?: string) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${iconCss}</style><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (name) await page.evaluate((value) => Object.assign(window, { __k2Name: value }), name);
    if (thread) await page.evaluate((value) => Object.assign(window, { __k2Thread: value }), thread);
    if (keys) await page.evaluate((value) => Object.assign(window, { __k2SwitchKeys: value }), keys);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.evaluate(() => document.fonts.ready);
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
  test(`${width} px: the name in the head's words, the thread chosen right beside it, its dot named`, async () => {
    await withPage(width, undefined, async (page) => {
      const found = await head(page);
      expect(found.font).toBe("500 18px/24px");
      expect(found.sameLine).toBe(true);
      expect(found.gap).toBe(10);
      expect(found.switcherWhole).toBe(true);
      // in the size of every head the name needs more than a phone of 390 px has beside this switcher
      if (width !== 390) expect(found.nameCut).toBe(false);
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

for (const [words, cut] of [
  ["Termine und Lieferung", false],
  ["Lieferung und Terminabstimmung mit dem Spediteur aus Hamburg", true],
] as const)
  for (const width of [400, 390])
    test(`${width} px: beside a long name, the switcher "${words}" keeps its dot and chevron, the name at least 6ch${cut ? ", its words cut with a hint" : ""}`, async () => {
      await withPage(
        width,
        "Nora Weber, Tobias Brandt, Lena Hoffmann, Jonas Keller und 38 weitere",
        async (page) => {
          const found = await page.evaluate(() => {
            const name = document.querySelector<HTMLElement>(".k2-record-name")!;
            const switcher = document.querySelector<HTMLElement>(".k2-record-switch > .k2-btn")!;
            const label = switcher.querySelector<HTMLElement>(".k2-btn-label")!;
            // the nearest part that cuts what overflows the switcher
            let clip = switcher.parentElement;
            while (clip && getComputedStyle(clip).overflowX === "visible") clip = clip.parentElement;
            const room = clip!.getBoundingClientRect();
            const inside = (element: Element) => {
              const box = element.getBoundingClientRect();
              return box.width > 0 && box.left >= room.left - 0.5 && box.right <= room.right + 0.5;
            };
            // 6ch of the name's own type
            const probe = document.createElement("span");
            probe.textContent = "000000";
            probe.style.font = getComputedStyle(name).font;
            probe.style.position = "absolute";
            document.body.append(probe);
            const sixCh = probe.getBoundingClientRect().width;
            probe.remove();
            const dot = label.querySelector(".k2-dot")!;
            const chevron = switcher.querySelector(":scope > .k2-icon")!;
            const between = (a: Element, b: Element) => b.getBoundingClientRect().left - a.getBoundingClientRect().right;
            return {
              nameAtLeast6ch: name.getBoundingClientRect().width >= sixCh - 0.5,
              switcherInside: inside(switcher),
              dotInside: inside(dot) && dot.getBoundingClientRect().right <= label.getBoundingClientRect().right + 0.5,
              chevronInside: inside(chevron),
              // the dot and the chevron stand after the words, nothing over another
              order: between(dot, chevron) >= 0 && between(name, switcher) >= -10,
              cut: label.scrollWidth > label.clientWidth + 0.5,
              ellipsis: getComputedStyle(label).textOverflow,
              words: label.textContent?.trim(),
            };
          });
          expect(found).toEqual({
            nameAtLeast6ch: true,
            switcherInside: true,
            dotInside: true,
            chevronInside: true,
            order: true,
            cut,
            ellipsis: "ellipsis",
            words,
          });
          // its name has its whole words, and a cut one shows that name on hover
          expect(await page.getByRole("button", { name: `${words} Neues in einem anderen Thread`, exact: true }).count()).toBe(1);
          await page.locator(".k2-record-switch > .k2-btn").hover();
          expect(await page.locator(".k2-record-switch > .k2-btn").getAttribute("title")).toBe(
            cut ? `${words} Neues in einem anderen Thread` : null,
          );
          expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
        },
        words,
      );
    });

// The switcher's words cut, with its shortcut as keycaps (`Kbd`), which hold both keyboards: the hint on hover says its
// words and its dot as its name does, without the keycaps of either keyboard.
test("390 px: a cut switcher with keycaps shows its words on hover, without the keycaps", async () => {
  const words = "Lieferung und Terminabstimmung mit dem Spediteur aus Hamburg";
  await withPage(
    390,
    "Nora Weber, Tobias Brandt, Lena Hoffmann, Jonas Keller und 38 weitere",
    async (page) => {
      const switcher = page.locator(".k2-record-switch > .k2-btn");
      expect(await switcher.locator(".k2-kbd").count()).toBe(1);
      await switcher.hover();
      expect(await switcher.getAttribute("title")).toBe(`${words} Neues in einem anderen Thread`);
    },
    words,
    "mod+j",
  );
});

for (const width of [390, 1440])
  test(`${width} px: a compact head without a button or a mark is as tall as with them`, async () => {
    await withPage(width, undefined, async (page) => {
      const height = () => page.evaluate(() => document.querySelector('[data-slot="head"] > .k2-bar')!.getBoundingClientRect().height);
      const full = await height();
      await page.evaluate(() => {
        for (const part of document.querySelectorAll('[data-slot="head"] :is(.k2-bar-end, .k2-record-switch, .k2-mk)')) part.remove();
      });
      await settled(page);
      expect(await height()).toBe(full);
    });
  });
