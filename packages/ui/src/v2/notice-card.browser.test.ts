import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-notice-card.client";
import { measureV2Layout } from "./testing";

// A notice as a card in a reading column (Notice inset, test/v2-notice-card.client.tsx): on the text edges of its
// column, framed all round by a thin edge in its tone over its tint, rounded like a control; its sign, title, words and
// deeds as in any notice; no line of a band under it.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-notice-card.client.tsx", "dom"), launchBrowser()]);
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

for (const width of [1440, 1024, 390])
  test(`${width} px: each card on the text edges, framed all round in its tone, rounded, no band line`, async () => {
    await withPage(width, async (page) => {
      const found = await page.evaluate(() => {
        const pane = document.querySelector(".k2-pane")!.getBoundingClientRect();
        const edge = Number.parseFloat(getComputedStyle(document.body).getPropertyValue("--k2-edge")) || (innerWidth < 768 ? 16 : 20);
        return [...document.querySelectorAll<HTMLElement>(".k2-notice")].map((notice) => {
          const box = notice.getBoundingClientRect();
          const style = getComputedStyle(notice);
          return {
            edges: [Math.round(box.left - pane.left), Math.round(pane.right - box.right)].every((gap) => Math.abs(gap - edge) <= 1),
            frame: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].join(" "),
            round: style.borderTopLeftRadius,
            tinted: style.backgroundColor !== "rgba(0, 0, 0, 0)",
            edgeTone: style.borderTopColor !== getComputedStyle(document.querySelector(".k2-sec")!).borderBottomColor,
          };
        });
      });
      expect(found).toEqual(
        Array.from({ length: 3 }, () => ({ edges: true, frame: "1px 1px 1px 1px", round: "8px", tinted: true, edgeTone: true })),
      );
      // a card of one line with a deed: its words stand beside its sign, in the middle of the card
      const middle = await page.evaluate(() => {
        const card = [...document.querySelectorAll<HTMLElement>(".k2-notice")].at(-1)!;
        const centre = (element: Element) => {
          const box = element.getBoundingClientRect();
          return box.top + box.height / 2;
        };
        return Math.abs(centre(card.querySelector(".k2-notice-text")!) - centre(card.querySelector(":scope > .k2-icon")!));
      });
      expect(middle).toBeLessThanOrEqual(2);
      // the internal note has no sign: its title and words start at the card's inner edge (edge and 12 px)
      const bare = await page.evaluate(() => {
        const card = document.querySelectorAll<HTMLElement>(".k2-notice")[1]!;
        const inner = card.getBoundingClientRect().left + 1 + 12;
        return {
          sign: card.querySelector(":scope > .k2-icon") !== null,
          title: Math.round(card.querySelector(".k2-notice-title")!.getBoundingClientRect().left - inner),
          text: Math.round(card.querySelector(".k2-notice-text")!.getBoundingClientRect().left - inner),
        };
      });
      expect(bare).toEqual({ sign: false, title: 0, text: 0 });
      // its deed stays in it
      expect(await page.getByRole("button", { name: "Erneut versuchen" }).isVisible()).toBe(true);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
