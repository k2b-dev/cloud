import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-deeds.client";
import { measureV2Layout } from "./testing";

// A record's deeds beside its facts (`RecordHead deeds`, test/v2-record-head-deeds.client.tsx): in the white row under
// the head, after the facts, with their words and shown once at every width, also beside a name longer than the head;
// they never fold and never take the head's own deeds away. At 1440 px and on the phone.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
/** A name longer than the head even at 1440 px. */
const LONG = Array(3)
  .fill("Unterlagen für den Jahresabschluss der Werkstatt Lindqvist-Hohenberg mit Bilanz, Belegen, Kassenbuch und Inventur")
  .join(" · ");

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-head-deeds.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number, name?: string) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
  );
  await page.evaluate((name) => {
    window.__deedsName = name;
  }, name);
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await settled(page);
  return { page, errors };
};

/** The shown "Widerrufen" buttons: whether each stands in the white row after the facts, and whether its words show. */
const deeds = (page: Page) =>
  page.evaluate(() => {
    const row = document.querySelector<HTMLElement>(".k2-ohead-more")!;
    const facts = row.querySelector(".k2-ohead-facts")!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>(".k2-btn")]
      .filter((button) => button.textContent?.includes("Widerrufen") && button.getClientRects().length > 0)
      .map((button) => {
        const box = button.getBoundingClientRect();
        const words = button.querySelector(".k2-btn-label");
        return {
          inRow: row.contains(button),
          after: box.left >= facts.right || box.top >= facts.bottom,
          words: !!words && words.getClientRects().length > 0 && words.getBoundingClientRect().width > 20,
        };
      });
  });

for (const width of [1440, 390])
  for (const name of [undefined, LONG])
    test(`${width} px${name ? ", a long name" : ""}: the deed stands once with its words after the facts, and the head keeps its own deeds`, async () => {
      const { page, errors } = await open(width, name);
      try {
        expect(await deeds(page)).toEqual([{ inRow: true, after: true, words: true }]);
        expect(await page.locator(".k2-ohead-top").getByRole("button", { name: "Kopieren" }).isVisible()).toBe(true);
        expect(await page.locator(".k2-ohead-top .k2-btn[aria-label='Weitere Aktionen']:visible").count()).toBe(0);
        await page.getByRole("button", { name: "Widerrufen" }).click();
        expect(await page.evaluate(() => window.__deedsRevoked)).toBe(1);
        expect((await measureV2Layout(page)).problems).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
