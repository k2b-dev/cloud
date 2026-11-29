import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-tick.client";
import { measureV2Layout } from "./testing";

// A task's tick (test/v2-row-tick.client.tsx): a round face in the row's lead, a checkbox named by the row's title,
// that ticks the task off by pointer or Space without opening the row. A done row's title is struck through; nothing
// moves when a task is ticked off or back on. A tick the app does not take springs back. It is not the square box of a
// selection.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-tick.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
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

/** Every row's box, its title's left edge and decoration, and its tick's face. */
const geometry = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".k2-list > .k2-row")].map((row) => {
      const box = row.getBoundingClientRect();
      const title = row.querySelector<HTMLElement>(".k2-row-title")!;
      const face = row.querySelector<HTMLElement>(".k2-tick-face");
      return {
        top: Math.round(box.top),
        height: Math.round(box.height),
        titleLeft: Math.round(title.getBoundingClientRect().left),
        struck: getComputedStyle(title).textDecorationLine.includes("line-through"),
        face: face
          ? {
              width: Math.round(face.getBoundingClientRect().width),
              radius: getComputedStyle(face).borderRadius,
              filled: face.hasAttribute("data-checked"),
            }
          : null,
      };
    }),
  );

const agenda = (page: Page) => page.getByRole("checkbox", { name: "Agenda für den Partnertag entwerfen", exact: true });

for (const width of [1440, 1024, 390])
  test(`${width} px: ticking a task off fills its round face, strikes its title and moves nothing`, async () => {
    await withPage(width, async (page) => {
      const before = await geometry(page);
      // the date leads with its symbol in the same place, the done task is filled and struck
      expect(new Set(before.slice(0, 5).map((row) => row.titleLeft)).size).toBe(1);
      expect(before[4]!.face).toEqual({ width: 18, radius: "999px", filled: true });
      expect(before[4]!.struck).toBe(true);
      expect(before[1]!.face).toEqual({ width: 18, radius: "999px", filled: false });
      expect(before[1]!.struck).toBe(false);

      await agenda(page).click();
      await settled(page);
      expect(await page.evaluate(() => window.__k2TickChanges)).toEqual(["agenda:true"]);
      await expect(agenda(page).isChecked()).resolves.toBe(true);
      // the tick did not open the row
      expect(await page.evaluate(() => location.hash)).toBe("");
      const after = await geometry(page);
      expect(after[1]!.face!.filled).toBe(true);
      expect(after[1]!.struck).toBe(true);
      expect(after.map(({ top, height, titleLeft }) => ({ top, height, titleLeft }))).toEqual(
        before.map(({ top, height, titleLeft }) => ({ top, height, titleLeft })),
      );
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

test("Space on the focused tick ticks the task off and back on; a tick the app does not take springs back", async () => {
  await withPage(1440, async (page) => {
    await agenda(page).focus();
    await page.keyboard.press("Space");
    await settled(page);
    await expect(agenda(page).getAttribute("aria-checked")).resolves.toBeNull();
    await expect(agenda(page).isChecked()).resolves.toBe(true);
    await page.keyboard.press("Space");
    await settled(page);
    await expect(agenda(page).isChecked()).resolves.toBe(false);
    expect(await page.evaluate(() => window.__k2TickDone)).toEqual({ power: true, agenda: false });

    const refused = page.getByRole("checkbox", { name: "Vertrag unterschreiben lassen", exact: true });
    await refused.click();
    await settled(page);
    await expect(refused.isChecked()).resolves.toBe(false);
    expect(await page.evaluate(() => window.__k2TickChanges)).toEqual(["agenda:true", "agenda:false", "refuse:true"]);
  });
}, 20_000);

test("the tick is round and named by the task; the selection box beside it stays square", async () => {
  await withPage(1440, async (page) => {
    expect(await page.getByRole("checkbox").count()).toBe(5);
    await expect(page.getByRole("checkbox", { name: "Dem Standbauer wegen der Stromanschlüsse antworten" }).isChecked()).resolves.toBe(
      true,
    );
    const square = await page.locator(".k2-row-lead .k2-check").evaluate((box) => getComputedStyle(box).borderRadius);
    expect(square).not.toBe("999px");
    // the row still opens by its title
    await expect(page.getByRole("link", { name: "Agenda für den Partnertag entwerfen", exact: true }).count()).resolves.toBe(1);
  });
});
