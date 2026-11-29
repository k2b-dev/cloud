import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-reactions.client";
import { measureV2Layout } from "./testing";

// Reactions under a comment (test/v2-reactions.client.tsx): a chip per emoji with its count, pressed where the reader
// reacted; a press toggles their own and keeps the focus on the chip; "+" offers a few emoji in a panel that closes on
// a pick, or opens the app's own picker at the "+"; reactions without `onToggle` are no controls.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-reactions.client.tsx", "dom"), launchBrowser()]);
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

const log = (page: Page) => page.evaluate(() => window.__k2ReactionLog);
const group = (page: Page) => page.getByRole("group", { name: "Reaktionen", exact: true });

for (const width of [1440, 1024, 390])
  test(`${width} px: a press toggles the reader's own reaction in place, and + adds one from its panel`, async () => {
    await withPage(width, async (page) => {
      const chips = () => group(page).locator(".k2-chip");
      const read = () => chips().evaluateAll((all) => all.map((chip) => `${chip.textContent} ${chip.getAttribute("aria-pressed")}`));
      expect(await read()).toEqual(["👍3 true", "🎉1 false", "👀12 false"]);
      // the chips and the "+" are controls of one height (28 px), on one line here
      const boxes = await group(page)
        .locator(":scope > :is(.k2-chip, .k2-btn)")
        .evaluateAll((all) =>
          all.map((part) => [Math.round(part.getBoundingClientRect().height), Math.round(part.getBoundingClientRect().top)]),
        );
      expect(new Set(boxes.map(([height]) => height))).toEqual(new Set([28]));
      expect(new Set(boxes.map(([, top]) => top)).size).toBe(1);
      // the first chip stands on the text edge of its column, as the comment above it
      const edges = await page.evaluate(() => {
        const words = document.querySelector<HTMLElement>(".k2-sec > .k2-text")!;
        const text = words.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(words).paddingLeft);
        const first = document.querySelector(".k2-reactions > .k2-chip")!.getBoundingClientRect().left;
        return Math.round(first - text);
      });
      expect(edges).toBe(0);
      expect((await measureV2Layout(page)).problems).toEqual([]);

      // the reader takes back their 👍 by keyboard: the chip stays, and so does the focus
      const thumbs = chips().first();
      await thumbs.focus();
      await page.keyboard.press("Enter");
      await settled(page);
      expect(await read()).toEqual(["👍2 false", "🎉1 false", "👀12 false"]);
      expect(await thumbs.evaluate((chip) => chip === document.activeElement)).toBe(true);

      // + offers six emoji; a pick adds it and closes the panel
      await group(page).getByRole("button", { name: "Reaktion hinzufügen" }).click();
      await page.getByRole("button", { name: "🙏", exact: true }).click();
      await settled(page);
      expect(await read()).toEqual(["👍2 false", "🎉1 false", "👀12 false", "🙏1 true"]);
      await expect(page.getByRole("button", { name: "😄", exact: true }).count()).resolves.toBe(0);
      expect(await log(page)).toEqual(["toggle:👍", "pick:🙏"]);
    });
  }, 20_000);

test("an app's own picker opens at the +, and reactions without onToggle are no controls", async () => {
  await withPage(1440, async (page) => {
    await page.getByRole("button", { name: "Weitere Reaktion" }).click();
    expect(await log(page)).toEqual(["open:Weitere Reaktion"]);
    const read = page.getByRole("group", { name: "Reaktionen zum Lesen" });
    await expect(read.getByRole("button").count()).resolves.toBe(0);
    await expect(read.locator(".k2-chip").textContent()).resolves.toBe("❤️5");
  });
});
