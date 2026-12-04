import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-dialog-status.client";
import { measureV2Layout } from "./testing";

// A dialog's status (Dialog status, test/v2-dialog-status.client.tsx): a short one stands beside the buttons and the
// foot keeps the height of a head; one that does not fit beside them takes a line of its own above them, from the
// foot's text edge to its end, and the buttons keep their place at the end of the line under it. The grown foot takes
// its room from the content: the dialog, the content's top and the buttons do not move while the status changes.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-dialog-status.client.tsx", "dom"), launchBrowser()]);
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
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const read = (page: Page) =>
  page.evaluate(() => {
    const foot = document.querySelector<HTMLElement>('.k2-dialog > [data-slot="foot"] > .k2-bar')!;
    const status = foot.querySelector<HTMLElement>('[role="status"]')!;
    const buttons = foot.querySelector<HTMLElement>(".k2-bar-end")!;
    const box = (element: HTMLElement) => element.getBoundingClientRect();
    const edge = Number.parseFloat(getComputedStyle(foot).paddingInlineStart);
    return {
      foot: Math.round(box(foot).height),
      head: Number.parseFloat(getComputedStyle(foot).getPropertyValue("--k2-h-head")),
      // the status starts on the foot's text edge
      start: Math.round(box(status).left - box(foot).left - edge),
      beside:
        box(status).right <= box(buttons).left &&
        Math.abs(box(status).top + box(status).height / 2 - (box(buttons).top + box(buttons).height / 2)) <= 1,
      above: box(status).bottom <= box(buttons).top,
      // the status's line reaches the end of the foot's text; the buttons end there
      statusEnd: Math.round(box(foot).right - edge - box(status).right),
      buttonsEnd: Math.round(box(foot).right - edge - box(buttons).right),
      // the lines its text takes (the status itself is as tall as the bar's line of controls)
      lines: (() => {
        const range = document.createRange();
        range.selectNodeContents(status);
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
      })(),
      text: status.innerText,
      // what must not move while the status changes: the dialog's box, the content's top and each button
      kept: (() => {
        const at = (element: Element) => {
          const rect = element.getBoundingClientRect();
          return [rect.left, rect.top, rect.width, rect.height].map((value) => Math.round(value)).join(" ");
        };
        const dialog = document.querySelector(".k2-dialog")!;
        const body = dialog.querySelector(".k2-dialog-body")!;
        return {
          dialog: at(dialog),
          content: Math.round(body.getBoundingClientRect().top),
          field: at(body.querySelector("input")!),
          buttons: [...buttons.querySelectorAll(".k2-btn")].map(at),
        };
      })(),
    };
  });

for (const width of [1440, 390])
  test(`${width} px: a short status stands beside the buttons, a long one on a line of its own above them`, async () => {
    await withPage(width, async (page) => {
      const short = await read(page);
      expect(short).toMatchObject({ text: "Restbetrag 0,00 €", start: 0, beside: true, above: false, buttonsEnd: 0, lines: 1 });
      expect(short.foot).toBe(short.head);
      const long =
        "Die Zahlung deckt die Rechnung nicht ganz: Es bleiben 120,00 € offen, die als Teilzahlung bei Holzwerk Brandt stehen bleiben.";
      await page.evaluate((text) => window.__k2SetStatus!(text), long);
      await settled(page);
      const wrapped = await read(page);
      expect(wrapped).toMatchObject({ text: long, start: 0, beside: false, above: true, buttonsEnd: 0 });
      // as wide as the foot's text: it ends where the buttons end, or wraps before
      expect(wrapped.statusEnd).toBeGreaterThanOrEqual(0);
      expect(wrapped.statusEnd).toBeLessThanOrEqual(width < 768 ? 40 : 0);
      expect(wrapped.foot).toBeGreaterThan(wrapped.head);
      // the grown foot takes its room from the content, which scrolls: the dialog, the content's top, the field and
      // the buttons stay where they were, so the dialog is not centred again while a person types
      expect(wrapped.kept).toEqual(short.kept);
      // the content gave its room and scrolls: the foot draws the hairline that says more lies above it
      expect(await page.locator(".k2-dialog").getAttribute("data-more")).toBe("below");
      // back to a short one: the foot is a head's height again, and still nothing moved
      await page.evaluate(() => window.__k2SetStatus!("Restbetrag 0,00 €"));
      await settled(page);
      const again = await read(page);
      expect(again.foot).toBe(short.foot);
      expect(again.kept).toEqual(short.kept);
      expect(await page.locator(".k2-dialog").getAttribute("data-more")).toBeNull();
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
