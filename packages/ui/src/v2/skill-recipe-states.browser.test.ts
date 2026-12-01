import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-recipes.entry";
import { describeV2Page, measureV2Layout } from "./testing";

// Every state of every k2b-ui recipe, mounted in the browser as Fibel's Example shows it. A state with `press` opens an
// overlay (a menu, a panel, a dialog, a toast) by pressing the buttons and menu entries it names, as a person would;
// then the page and each open surface keep the v2 rules at 1440 and 390 px, so a picture of an open menu never teaches
// a mistake either.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
const recipesDir = resolve(import.meta.dir, "../../skills/k2b-ui/recipes");
const files = readdirSync(recipesDir)
  .filter((name) => name.endsWith(".tsx"))
  .sort();
const surfaces = "[data-k2-part='Dialog'], [data-k2-part='Menu'], .k2-pop";

let browser: Browser;
let bundle: string;
let listed: Record<string, Record<string, readonly string[]>> = {};

const open = async (width: number, recipe?: { name: string; state?: string }): Promise<{ page: Page; errors: string[] }> => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 768, isMobile: width < 768 });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
  );
  await page.addScriptTag({ content: `window.__recipe = ${JSON.stringify(recipe ?? null)};` });
  await page.addScriptTag({ content: bundle });
  await page.waitForFunction(() => window.__mounted === true);
  await settled(page);
  return { page, errors };
};

/** Presses the visible button, link or menu entry with exactly this name. */
const press = async (page: Page, name: string) => {
  const target = page
    .getByRole("button", { name, exact: true })
    .or(page.getByRole("menuitem", { name, exact: true }))
    .or(page.getByRole("menuitemradio", { name, exact: true }))
    .locator("visible=true")
    .first();
  await target.click();
  await settled(page);
};

beforeAll(async () => {
  [bundle, browser] = await Promise.all([demoBundle("../v2-recipes"), launchBrowser()]);
  const { page } = await open(1440);
  listed = await page.evaluate(() => window.__recipes);
  await page.close();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

describe("k2b-ui recipe states keep the v2 rules in the browser", () => {
  for (const width of [1440, 390])
    test(`conversation follows new entries unless the reader scrolls up at ${width} px`, async () => {
      const { page, errors } = await open(width, { name: "conversations.tsx" });
      try {
        const history = page.locator('[data-v2="Thread"]');
        const position = () => history.evaluate((element) => element.scrollTop);
        expect(Math.abs(await position())).toBeLessThanOrEqual(2);
        expect(await history.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
        const append = async (text: string) => {
          await page.getByRole("textbox", { name: "Antwort an Nora Weber", exact: true }).fill(text);
          await page.getByRole("button", { name: "Senden", exact: true }).click();
          await settled(page);
          expect(await history.getByText(text, { exact: true }).count()).toBe(1);
        };
        await append("Die Korrektur ist angefragt.");
        expect(Math.abs(await position())).toBeLessThanOrEqual(2);
        await history.evaluate((element) => {
          element.scrollTop = -200;
        });
        await settled(page);
        const first = history.locator('[data-v2="Thread.Entry"]').first();
        const before = await first.evaluate((element) => element.getBoundingClientRect().top);
        await append("Eine weitere Nachricht trifft ein, während du den Verlauf liest.");
        expect(await position()).toBeLessThan(-2);
        expect(Math.abs((await first.evaluate((element) => element.getBoundingClientRect().top)) - before)).toBeLessThanOrEqual(2);
        await history.evaluate((element) => {
          element.scrollTop = 0;
        });
        await settled(page);
        await append("Die Rechnung ist jetzt korrigiert.");
        expect(Math.abs(await position())).toBeLessThanOrEqual(2);
        const composer = await page.getByRole("textbox", { name: "Antwort an Nora Weber", exact: true }).boundingBox();
        const box = await history.boundingBox();
        expect(composer && box && composer.y >= box.y + box.height).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
  for (const width of [1440, 390])
    test(`conversation has one head and a full-width composer at ${width} px`, async () => {
      const { page, errors } = await open(width, { name: "conversations.tsx" });
      try {
        const head = page.locator('[data-v2="Thread.Head"]');
        // the way back only where the list does not stand beside the thread
        expect(await head.getByRole("link", { name: "Chats", exact: true }).count()).toBe(width < 768 ? 1 : 0);
        expect(await page.locator('[data-k2-part="Back"]').count()).toBe(0);
        expect(await page.locator(".k2-fab").count()).toBe(0);
        if (width === 390) expect((await head.boundingBox())?.height).toBe(44);
        const area = page.getByRole("textbox", { name: "Antwort an Nora Weber", exact: true });
        const send = page.getByRole("button", { name: "Senden", exact: true });
        const frame = page.locator('[data-v2="Thread.Composer"]');
        expect(await frame.locator("label").count()).toBe(0);
        expect(await frame.locator('[data-k2-part="Input"] button').count()).toBe(1);
        const measure = async () => {
          const field = await area.boundingBox();
          const action = await send.boundingBox();
          const row = await frame.locator('[data-k2-part="Input"]').boundingBox();
          const history = await page.locator('[data-v2="Thread"]').boundingBox();
          if (!field || !action || !row || !history) throw new Error("Missing thread/composer geometry");
          expect(history.width - row.width).toBeLessThanOrEqual(48);
          expect(field.x + field.width).toBeLessThanOrEqual(action.x);
          expect(Math.abs(field.y + field.height - action.y - action.height)).toBeLessThanOrEqual(2);
          expect(action.y + action.height).toBeLessThanOrEqual(row.y + row.height);
          expect(row.y + row.height).toBeGreaterThanOrEqual(900 - 16);
          return field.height;
        };
        const initial = await measure();
        await area.fill("Erste Zeile\nZweite Zeile\nDritte Zeile\nVierte Zeile");
        await settled(page);
        expect(await measure()).toBeGreaterThan(initial);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
      if (width === 390) {
        const { page } = await open(width, { name: "conversations.tsx", state: "list" });
        try {
          expect(await page.locator(".k2-fab").isVisible()).toBe(true);
          expect(await page.locator(".k2-fab").textContent()).toContain("Neuer Chat");
        } finally {
          await page.close();
        }
      }
    }, 30_000);
  test("the bundle knows every recipe", () => {
    expect(Object.keys(listed).sort()).toEqual(files);
  });
  for (const name of files) {
    // The states come from the bundle, which imports every recipe compiled for the browser; the test process never
    // imports a recipe's .tsx itself (its own JSX transform is not the browser's). A file that exports `states` while
    // the bundle lists none still fails.
    test(`${name}: states`, async () => {
      const states = Object.keys(listed[name] ?? {});
      const exportsStates = /^export const states\b/m.test(readFileSync(resolve(recipesDir, name), "utf8"));
      expect(states.length > 0).toBe(exportsStates);
      for (const state of states)
        for (const width of [1440, 390]) {
          const { page, errors } = await open(width, { name, state });
          try {
            const where = `${name} ${state} at ${width} px`;
            for (const step of listed[name]?.[state] ?? [])
              await press(page, step).catch((error: unknown) => {
                throw new Error(`${where}: could not press \"${step}\"`, { cause: error });
              });

            const outline = await describeV2Page(page, "body");
            expect(`${where}\n${outline}`).not.toContain("Problems");
            const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
            expect([where, layout.problems]).toEqual([where, []]);
            if ((listed[name]?.[state] ?? []).length > 0) {
              // what the presses opened stands above the page: a surface, or a toast
              const opened = page.locator(`${surfaces}, [data-slot='toast']`).locator("visible=true");
              expect([where, await opened.count()]).not.toEqual([where, 0]);
              for (const surface of await page.locator(surfaces).locator("visible=true").all()) {
                const id = await surface.evaluate((element) => {
                  element.setAttribute("data-k2-measured", "");
                  return element.getAttribute("data-k2-part") ?? element.className;
                });
                const found = await measureV2Layout(page, { root: "[data-k2-measured]" });
                expect([where, id, found.problems]).toEqual([where, id, []]);
                await surface.evaluate((element) => element.removeAttribute("data-k2-measured"));
              }
            }
            expect([where, errors]).toEqual([where, []]);
          } finally {
            await page.close();
          }
        }
    }, 120_000);
  }
});
