import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-side-fold.client";

// #7547: a bar moves its `Button opensSide` into its "…" menu whenever it has no room for it. The open column asks only
// whether its split has room for it again; where its button stands says nothing, and decides only who gets the focus.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const long = "40 receipts of the last twelve months, sorted by date";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-side-fold.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (size: { width: number; height: number }, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: size, reducedMotion: "reduce", hasTouch: size.width < 768 });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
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

const phone = { width: 390, height: 844 };
const drawer = (page: Page) => page.locator(".k2-drawer[data-k2-side]");
const button = (page: Page) => page.getByRole("button", { name: "Details" });
const change = (page: Page, next: { words?: string; button?: string; shown?: boolean }) => page.evaluate((to) => window.__bar?.(to), next);
const focused = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim());
const folded = (page: Page) => page.locator(".k2-btn[data-opens-side][data-k2-folded]").count();
/** The bar has no room for the button, whatever the page's width. */
const fill = (page: Page) => change(page, { words: long.repeat(5) });

/** Opens the column from the "…" of the bar. */
const openFromMenu = async (page: Page) => {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Details" }).click();
  await drawer(page).waitFor();
  await settled(page);
};
const open = async (page: Page, from: "menu" | "button") => {
  if (from === "menu") {
    await fill(page);
    await settled(page);
    await openFromMenu(page);
  } else {
    await button(page).click();
    await drawer(page).waitFor();
    await settled(page);
  }
  // the person goes on in the column: it stands still, and the button stays where it was
  await drawer(page).getByRole("textbox", { name: "Note" }).fill("Paid");
  await settled(page);
  expect(await drawer(page).count()).toBe(1);
  expect(await folded(page)).toBe(from === "menu" ? 1 : 0);
};
const closes = {
  Escape: (page: Page) => page.keyboard.press("Escape"),
  "the ×": (page: Page) => drawer(page).getByRole("button", { name: "Close" }).click(),
};
const closed = async (page: Page) => {
  await drawer(page).waitFor({ state: "detached" });
  await settled(page);
};

for (const size of [phone, { width: 767, height: 900 }, { width: 768, height: 900 }, { width: 1024, height: 900 }])
  for (const from of ["menu", "button"] as const)
    test(`${size.width} px: opened from the ${from}, the column stays until the person closes it, and the focus goes back there`, async () => {
      await withPage(size, async (page) => {
        await open(page, from);
        for (const [index, close] of Object.values(closes).entries()) {
          if (index > 0) await (from === "menu" ? openFromMenu(page) : button(page).click());
          await drawer(page).waitFor();
          await settled(page);
          await close(page);
          await closed(page);
          expect(await focused(page)).toBe(from === "menu" ? "More actions" : "Details");
        }
      });
    }, 20_000);

// Each of these makes the bar move its button into the "…" while the column is open.
const takesRoom: Record<string, (page: Page) => Promise<unknown>> = {
  "a longer title": (page) => fill(page),
  "another language": (page) => change(page, { button: "Einzelheiten zum ausgewählten Beleg und seinen Zahlungen" }),
  "larger text": (page) =>
    page.addStyleTag({ content: ".k2-ui .k2-bar :is(.k2-text, .k2-btn, .k2-btn-label) { font-size: 26px !important; }" }),
  "a narrower window": (page) => page.setViewportSize({ width: 240, height: 844 }),
};
for (const [name, take] of Object.entries(takesRoom))
  test(`390 px: ${name} moves the button into the "…" while the column is open: it stays, and the focus goes to the "…"`, async () => {
    await withPage(phone, async (page) => {
      await open(page, "button");
      await take(page);
      await settled(page);
      expect(await folded(page)).toBe(1);
      expect(await drawer(page).getByRole("textbox", { name: "Note" }).inputValue()).toBe("Paid");
      await page.keyboard.press("Escape");
      await closed(page);
      expect(await focused(page)).toBe("More actions");
    });
  }, 20_000);

test("390 px: the button comes back into the bar while the column is open: the focus goes to the button itself", async () => {
  await withPage(phone, async (page) => {
    await open(page, "menu");
    await change(page, { words: "40 receipts" });
    await settled(page);
    expect(await folded(page)).toBe(0);
    expect(await drawer(page).count()).toBe(1);
    await page.keyboard.press("Escape");
    await closed(page);
    expect(await focused(page)).toBe("Details");
  });
}, 20_000);

test("the phone keyboard and a turned phone leave the column open, and it opens as a sheet again afterwards", async () => {
  await withPage(phone, async (page) => {
    await open(page, "menu");
    const sizes = [{ width: 390, height: 460 }, phone, { width: 844, height: 390 }, phone, { width: 1024, height: 900 }];
    for (const size of sizes) {
      await page.setViewportSize(size);
      await settled(page);
      expect(await drawer(page).count()).toBe(1);
      expect(await focused(page)).toBe(
        await page.getByRole("textbox", { name: "Note" }).evaluate((field) => field.getAttribute("aria-label") ?? ""),
      );
      expect(await page.getByRole("textbox", { name: "Note" }).inputValue()).toBe("Paid");
    }
    expect(await drawer(page).getAttribute("data-presentation")).toBe("sheet");
    await page.keyboard.press("Escape");
    await closed(page);
    expect(await focused(page)).toBe("More actions");
    // opened now, it takes the form of the width it opens at
    await openFromMenu(page);
    expect(await drawer(page).getAttribute("data-presentation")).not.toBe("sheet");
    await page.setViewportSize(phone);
    await settled(page);
    await page.keyboard.press("Escape");
    await closed(page);
    await openFromMenu(page);
    expect(await drawer(page).getAttribute("data-presentation")).toBe("sheet");
  });
}, 20_000);

for (const from of ["menu", "button"] as const)
  test(`the column opened from the ${from} closes by itself once its split has room for it, and the focus goes along`, async () => {
    await withPage(phone, async (page) => {
      const note = page.getByRole("textbox", { name: "Note" });
      await open(page, from);
      await page.setViewportSize({ width: 1440, height: 900 });
      await closed(page);
      expect(await note.evaluate((field) => field === document.activeElement)).toBe(true);
      expect(await note.inputValue()).toBe("Paid");
      // the same with the focus on the dialog's own ×, which goes with the dialog
      await page.setViewportSize({ width: 1024, height: 900 });
      await settled(page);
      await (from === "menu" ? openFromMenu(page) : button(page).click());
      await drawer(page).waitFor();
      await drawer(page).getByRole("button", { name: "Close" }).focus();
      await settled(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await closed(page);
      expect(await note.evaluate((field) => field === document.activeElement)).toBe(true);
    });
  }, 20_000);

test("a split that leaves the page takes the open column with it", async () => {
  await withPage(phone, async (page) => {
    await open(page, "menu");
    await change(page, { shown: false });
    await closed(page);
  });
}, 20_000);
