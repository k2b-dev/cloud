import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-placeholders.client";

// The placeholders every app shares (approved 06.12., test/v2-placeholders.client.tsx): nothing selected is the
// workspace's own `click` sign in a grey circle over "Nichts ausgewählt", nothing to do is `Done`, a check in a green
// circle without words, both in the middle of the whole free place. A dialog keeps its content off the head's line,
// as much room under it as on its sides, and no words in it larger than its title.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-placeholders.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (screen: "detail" | "done" | "done-split" | "dialog", width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui" data-case="${screen}"><div id="root"></div></body></html>`,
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

/** A colour as the browser computes it, read from a probe. */
const tone = (page: Page, value: string) =>
  page.evaluate((value) => {
    const probe = document.createElement("span");
    probe.style.color = value;
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, value);

for (const width of [1440, 1024])
  test(`at ${width}: an empty detail is the click sign in a grey circle over "Nichts ausgewählt", in the middle of the whole column`, async () => {
    await withPage("detail", width, async (page) => {
      const found = await page.evaluate(() => {
        const pane = document.querySelector<HTMLElement>("[data-detail-empty]")!;
        const sign = pane.querySelector<HTMLElement>(".k2-sign")!;
        const text = pane.querySelector<HTMLElement>(".k2-state-text")!;
        const box = (element: Element) => element.getBoundingClientRect();
        const centre = (rect: DOMRect) => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
        const room = box(pane);
        const block = { top: box(sign).top, bottom: box(text).bottom };
        return {
          label: pane.getAttribute("aria-label"),
          icon: sign.querySelector(".ti")?.className,
          size: [Math.round(box(sign).width), Math.round(box(sign).height)],
          background: getComputedStyle(sign).backgroundColor,
          text: text.textContent,
          textColour: getComputedStyle(text).color,
          across: [centre(box(sign)).x - centre(room).x, centre(box(text)).x - centre(room).x],
          height: (block.top + block.bottom) / 2 - centre(room).y,
          buttons: pane.querySelectorAll("button, a").length,
        };
      });
      expect(found.label).toBe("Nichts ausgewählt");
      expect(found.text).toBe("Nichts ausgewählt");
      expect(found.icon).toContain("ti-click");
      expect(found.size).toEqual([40, 40]);
      expect(found.background).toBe(await tone(page, "var(--k2-n100)"));
      expect(found.textColour).toBe(await tone(page, "var(--k2-text)"));
      for (const offset of found.across) expect(Math.abs(offset)).toBeLessThanOrEqual(1);
      expect(Math.abs(found.height)).toBeLessThanOrEqual(1);
      expect(found.buttons).toBe(0);
    });
  });

test("at 390: the empty detail's place is not drawn, the list is the page", async () => {
  await withPage("detail", 390, async (page) => {
    const found = await page.evaluate(() => {
      const pane = document.querySelector<HTMLElement>("[data-detail-empty]");
      return { shown: !!pane && pane.getBoundingClientRect().height > 0, rows: document.querySelectorAll('[data-k2-part="Row"]').length };
    });
    expect(found).toEqual({ shown: false, rows: 2 });
  });
});

// `done`: the list pane alone; `done-split`: the same pane in a `Pane.Split` beside a declared detail, which the
// phone lays out as a page whose panes keep their own height
for (const screen of ["done", "done-split"] as const)
  for (const width of [1440, 390])
    test(`${screen} at ${width}: nothing to do is a check in a green circle, without words, in the middle of the free place`, async () => {
      await withPage(screen, width, async (page) => {
        const found = await page.evaluate(() => {
          const done = document.querySelector<HTMLElement>('[data-k2-part="Done"]')!;
          const scroll = done.closest<HTMLElement>(".k2-scroll")!;
          const sign = done.querySelector<HTMLElement>(".k2-sign")!;
          const box = (element: Element) => element.getBoundingClientRect();
          const centre = (rect: DOMRect) => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
          // the free place: the pane's content below its head and status row
          const room = box(scroll);
          const top = Math.max(room.top, ...[...scroll.children].filter((child) => child !== done).map((child) => box(child).bottom));
          const free = { x: room.left + room.width / 2, y: (top + room.bottom) / 2 };
          // words a person sees: every text with a box larger than the hidden words' one pixel
          const seen = [...done.querySelectorAll("*")].filter((element) => {
            const rect = box(element);
            return element.textContent?.trim() && rect.width > 1 && rect.height > 1 && !element.querySelector("*");
          });
          return {
            role: done.getAttribute("role"),
            words: done.textContent,
            seen: seen.map((element) => element.textContent),
            icon: sign.querySelector(".ti")?.className,
            size: [Math.round(box(sign).width), Math.round(box(sign).height)],
            background: getComputedStyle(sign).backgroundColor,
            colour: getComputedStyle(sign).color,
            offset: [centre(box(sign)).x - free.x, centre(box(sign)).y - free.y],
            buttons: done.querySelectorAll("button, a").length,
            // the free place reaches the window's bottom: a pane that shrank to the check would centre it trivially
            reach: [Math.round(room.bottom), innerHeight],
          };
        });
        expect(found.reach[0]).toBeGreaterThanOrEqual(found.reach[1]! - 1);
        expect(found.role).toBe("status");
        expect(found.words).toBe("Nichts zu tun");
        expect(found.seen).toEqual([]);
        expect(found.icon).toContain("ti-check");
        expect(found.size).toEqual([56, 56]);
        expect(found.background).toBe(await tone(page, "var(--k2-ok-tint)"));
        expect(found.colour).toBe(await tone(page, "var(--k2-ok)"));
        for (const offset of found.offset) expect(Math.abs(offset)).toBeLessThanOrEqual(1);
        expect(found.buttons).toBe(0);
      });
    });

for (const width of [1440, 390])
  test(`at ${width}: a dialog's head line spans it, its content keeps off the head, its bottom room is its side room, no word is larger than its title`, async () => {
    await withPage("dialog", width, async (page) => {
      // the line under the head (shown while the content scrolls) is the head bar's own edge: the bar spans the dialog
      const found = await page.evaluate(() => {
        const dialog = document.querySelector<HTMLElement>(".k2-dialog")!;
        const headBar = dialog.querySelector<HTMLElement>(':scope > [data-slot="head"] > .k2-bar')!;
        const body = dialog.querySelector<HTMLElement>(".k2-dialog-body")!;
        const title = dialog.querySelector<HTMLElement>(".k2-dialog-title")!;
        const size = (element: Element) => Number.parseFloat(getComputedStyle(element).fontSize);
        const texts = [...body.querySelectorAll("*")].filter(
          (element) =>
            [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent?.trim()) &&
            element.getBoundingClientRect().width > 1,
        );
        const larger = texts.filter((element) => size(element) > size(title)).map((element) => `${element.className}: ${size(element)}`);
        const first = body.firstElementChild!;
        return {
          head: [Math.round(headBar.getBoundingClientRect().width), Math.round(dialog.getBoundingClientRect().width)],
          gap: first.getBoundingClientRect().top - headBar.getBoundingClientRect().bottom,
          bottom: getComputedStyle(body).paddingBottom,
          side: getComputedStyle(headBar).paddingInlineStart,
          larger,
          counted: texts.length,
        };
      });
      expect(found.head[0]).toBe(found.head[1]!);
      expect(found.gap).toBeGreaterThanOrEqual(8);
      expect(found.bottom).toBe(found.side);
      expect(found.bottom).toBe(width < 1024 ? "16px" : "20px");
      expect(found.counted).toBeGreaterThan(4);
      expect(found.larger).toEqual([]);
    });
  });
