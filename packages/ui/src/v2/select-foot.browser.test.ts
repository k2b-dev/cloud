import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";

// A searching Select as the last field of a dialog (test/v2-select-foot.demo.tsx): its list, and the line that says
// nobody was found, never cover the dialog's buttons, and the field stays in view as a whole when chips make it higher.
// `UI_SELECT_FOOT_SHOTS=<dir>` saves the pictures.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const shots = process.env.UI_SELECT_FOOT_SHOTS;
let browser: Browser;
let client: string;
beforeAll(async () => {
  if (shots) mkdirSync(shots, { recursive: true });
  [browser, client] = await Promise.all([launchBrowser(), demoBundle("../v2-select-foot")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withDialog = async (width: number, run: (page: Page) => Promise<void>) => {
  const phone = width === 390;
  const page = await browser.newPage({
    viewport: { width, height: phone ? 844 : 700 },
    hasTouch: phone,
    isMobile: phone,
    reducedMotion: "reduce",
  });
  const errors = pageErrors(page);
  page.setDefaultTimeout(3000);
  try {
    await page.route("http://select-foot.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return path === "/"
        ? route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
          })
        : route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) });
    });
    await page.goto("http://select-foot.test/");
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__mounted === true);
    await page.getByRole("button", { name: "Edit" }).click();
    await page.getByRole("dialog").waitFor();
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const list = (page: Page) => page.locator("[data-k2-part='Select.list']:visible");
const field = (page: Page, name: string) => page.getByRole("combobox", { name, exact: true });
/** How far a part reaches under the upper edge of the dialog's buttons, in px; 0 or less is clear of them. */
const under = async (page: Page, part: ReturnType<Page["locator"]>) => {
  const [box, save] = [(await part.boundingBox())!, (await page.getByRole("button", { name: "Save" }).boundingBox())!];
  return Math.round(box.y + box.height - save.y);
};
const shoot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};

for (const width of [390, 1440])
  test(`${width}: the last field's list and its "nobody found" keep clear of the dialog's buttons`, async () => {
    await withDialog(width, async (page) => {
      const search = field(page, "Assignees");
      const frame = search.locator("xpath=ancestor::*[@data-search-select]");
      for (const [typed, shown, picture] of [
        ["e", page.getByRole("option", { name: "Edda Engel" }), "matches"],
        ["qqqq", list(page).getByText("Nobody found"), "nobody"],
      ] as const) {
        await search.click();
        await search.fill(typed);
        await shown.waitFor();
        await settled(page);
        await shoot(page, `${picture}-${width}`);
        expect(await under(page, list(page))).toBeLessThanOrEqual(0);
        // it does not cover the field it belongs to either
        const [above, box] = [(await list(page).boundingBox())!, (await frame.boundingBox())!];
        expect(above.y + above.height).toBeLessThanOrEqual(box.y);
        await page.keyboard.press("Escape");
        await list(page).waitFor({ state: "hidden" });
      }

      // two more people take new lines of chips: the field stays in view as a whole
      for (const name of ["Ben Brandt", "Clara Conrad", "Dario Falk"]) {
        await search.fill(name.slice(0, 3));
        await page.getByRole("option", { name }).click();
        await list(page).waitFor({ state: "hidden" });
        await settled(page);
        expect(await under(page, frame)).toBeLessThanOrEqual(0);
      }
      await shoot(page, `chosen-${width}`);
    });
  }, 30_000);

test("390: a field with room below it opens its list there", async () => {
  await withDialog(390, async (page) => {
    const search = field(page, "First field");
    await search.click();
    await search.fill("e");
    await page.getByRole("option", { name: "Edda Engel" }).waitFor();
    await settled(page);
    const [below, box] = [(await list(page).boundingBox())!, (await search.boundingBox())!];
    expect(below.y).toBeGreaterThanOrEqual(box.y + box.height);
  });
}, 20_000);
