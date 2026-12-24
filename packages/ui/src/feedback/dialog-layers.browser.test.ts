import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/dialog-layers.client";
import type {} from "../../test/dialog-layers-frame.client";
import { bundleV2Entry } from "../../test/v2-bundle";

// A dialog of `dialogCore` above a v2 dialog is a layer above it (#6691): a press in it, on what it holds or beside it is
// no press outside the v2 dialog, which stays open with everything typed into it. Every press here is the person's real
// mouse or finger: a script's `element.click()` has no `pointerdown`, which is what the layers of v2 listen to. The page
// and the dialogs above come from two scripts that share no module (test/dialog-layers.client.tsx).

const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8") + readFileSync(resolve(ui, "src/v2/v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let scripts: string[];
beforeAll(async () => {
  [scripts, browser] = await Promise.all([
    Promise.all(["dialog-layers.client.tsx", "dialog-layers-frame.client.tsx"].map((entry) => bundleV2Entry(entry, "dom"))),
    launchBrowser(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const receipt = (page: Page) => page.getByRole("dialog", { name: "New receipt" });
const frame = (page: Page, level = 1) => page.locator("dialog[open]").getByRole("heading", { name: `Step ${level}` });
const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
/** Beside every dialog: they stand in the middle of the window, the one that blocks nothing 40 px from its corner. */
const beside = { x: 1400, y: 860 };
const layers = (page: Page) =>
  page.evaluate(() => (Reflect.get(globalThis, Symbol.for("ui-sdk.layers@2")) as { stack: unknown[] }).stack.length);

/** The page with the v2 dialog open, its field filled, and nothing above it yet. */
const withReceipt = async (run: (page: Page) => Promise<void>, touch = false) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: touch, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2b-ui k2-ui"><div id="root"></div></body></html>`,
    );
    for (const content of scripts) await page.addScriptTag({ content });
    await openReceipt(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
const openReceipt = async (page: Page) => {
  await press(page, "New receipt");
  await receipt(page).waitFor();
  await page.getByLabel("Subject").fill("Pallets");
  await settled(page);
};
const openAbove = async (page: Page, name = "Choose a file") => {
  await press(page, name);
  await frame(page).waitFor();
  await settled(page);
};
const kept = async (page: Page) => {
  await settled(page);
  expect(await receipt(page).count()).toBe(1);
  expect(await page.locator(".k2-dialog input").first().inputValue()).toBe("Pallets");
};
const gone = async (page: Page) => {
  await frame(page).waitFor({ state: "hidden" });
  await settled(page);
  expect(await page.locator("dialog[open]").count()).toBe(0);
};

describe("a dialog of dialogCore above a v2 dialog", () => {
  test("a click in it reaches its button, and the dialog below keeps what was typed", async () => {
    await withReceipt(async (page) => {
      await openAbove(page);
      const device = page.waitForEvent("filechooser");
      await press(page, "This device");
      await device;
      await kept(page);
      await press(page, "Cancel");
      await gone(page);
      await kept(page);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Choose a file");
    });
  });

  test("a click beside it closes it alone; then the v2 dialog answers a click beside itself again", async () => {
    await withReceipt(async (page) => {
      await openAbove(page);
      await page.mouse.click(beside.x, beside.y);
      await gone(page);
      await kept(page);
      expect(await layers(page)).toBe(1);
      await page.mouse.click(beside.x, beside.y);
      await receipt(page).waitFor({ state: "hidden" });
      expect(await layers(page)).toBe(0);
    });
  });

  test("Escape closes the top one, the next Escape the v2 dialog", async () => {
    await withReceipt(async (page) => {
      await openAbove(page);
      await page.keyboard.press("Escape");
      await gone(page);
      await kept(page);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Choose a file");
      await page.keyboard.press("Escape");
      await receipt(page).waitFor({ state: "hidden" });
    });
  });

  test("a finger's tap works as a click does", async () => {
    await withReceipt(async (page) => {
      await openAbove(page);
      const device = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "This device" }).tap();
      await device;
      await kept(page);
      await page.touchscreen.tap(beside.x, beside.y);
      await gone(page);
      await kept(page);
    }, true);
  });

  test("two levels above it: each closes alone", async () => {
    await withReceipt(async (page) => {
      await openAbove(page);
      await press(page, "Next step");
      await frame(page, 2).waitFor();
      await settled(page);
      await press(page, "Cancel");
      await frame(page).waitFor();
      await kept(page);
      await press(page, "Next step");
      await frame(page, 2).waitFor();
      await settled(page);
      await page.keyboard.press("Escape");
      await frame(page).waitFor();
      await kept(page);
      await press(page, "Cancel");
      await gone(page);
      await kept(page);
      expect(await layers(page)).toBe(1);
    });
  });

  test("one that must be answered and one with a guard keep Escape and a click beside them to themselves", async () => {
    await withReceipt(async (page) => {
      await openAbove(page, "Must answer");
      await page.keyboard.press("Escape");
      await page.mouse.click(beside.x, beside.y);
      await kept(page);
      expect(await frame(page).count()).toBe(1);
      await press(page, "Cancel");
      await gone(page);
      await openAbove(page, "Unsaved changes");
      await page.keyboard.press("Escape");
      await kept(page);
      expect(await page.evaluate(() => window.__k2Asked)).toBe(1);
      await page.mouse.click(beside.x, beside.y);
      await kept(page);
      expect(await page.evaluate(() => window.__k2Asked)).toBe(2);
      expect(await frame(page).count()).toBe(1);
    });
  });

  for (const menu of ["New menu", "Old menu"]) {
    test(`${menu} in it closes on a click beside the menu and on Escape, and both dialogs stay`, async () => {
      await withReceipt(async (page) => {
        await openAbove(page);
        await press(page, menu);
        await page.getByRole("menuitem").waitFor();
        await settled(page);
        // The heading is no control: the click does nothing but close the menu.
        await frame(page).click({ position: { x: 4, y: 4 } });
        await page.getByRole("menuitem").waitFor({ state: "hidden" });
        await kept(page);
        expect(await frame(page).count()).toBe(1);
        await press(page, menu);
        await page.getByRole("menuitem").waitFor();
        await settled(page);
        await page.keyboard.press("Escape");
        await page.getByRole("menuitem").waitFor({ state: "hidden" });
        await kept(page);
        expect(await frame(page).count()).toBe(1);
        await press(page, menu);
        await page.getByRole("menuitem").click();
        await kept(page);
        expect(await frame(page).count()).toBe(1);
      });
    });
  }

  test("a v2 dialog opened from it closes alone, by a click beside it and by Escape, and leaves it usable", async () => {
    await withReceipt(async (page) => {
      await openAbove(page);
      const details = page.getByRole("dialog", { name: "File details" });
      for (const close of [() => page.mouse.click(beside.x, beside.y), () => page.keyboard.press("Escape")]) {
        await press(page, "Details");
        await details.waitFor();
        await settled(page);
        await details.getByLabel("Name").click();
        await close();
        await details.waitFor({ state: "hidden" });
        await kept(page);
        expect(await frame(page).count()).toBe(1);
      }
      await press(page, "Cancel");
      await gone(page);
      await kept(page);
    });
  });

  test("a level opened from a v2 dialog inside it gives that dialog back with what was typed", async () => {
    await withReceipt(async (page) => {
      await openAbove(page);
      await press(page, "Details");
      const details = page.getByRole("dialog", { name: "File details" });
      await details.getByLabel("Name").fill("Invoice");
      await press(page, "Replace");
      await frame(page, 2).waitFor();
      await settled(page);
      await press(page, "New menu");
      await page.getByRole("menuitem").click();
      await settled(page);
      await press(page, "Cancel");
      await details.waitFor();
      await settled(page);
      expect(await details.getByLabel("Name").inputValue()).toBe("Invoice");
      await page.keyboard.press("Escape");
      await details.waitFor({ state: "hidden" });
      await kept(page);
      expect(await frame(page).count()).toBe(1);
    });
  });

  test("a level whose caller cancels it goes from under the one above, which stays usable", async () => {
    await withReceipt(async (page) => {
      await openAbove(page);
      await press(page, "Next step");
      await frame(page, 2).waitFor();
      await settled(page);
      await page.evaluate(() => window.__k2Cancel?.());
      await settled(page);
      const device = page.waitForEvent("filechooser");
      await press(page, "This device");
      await device;
      await press(page, "Cancel");
      await gone(page);
      await kept(page);
      expect(await layers(page)).toBe(1);
    });
  });

  test("a message above it takes a click without closing either", async () => {
    await withReceipt(async (page) => {
      await openAbove(page);
      await press(page, "Report");
      const message = page.locator(".k2b-toast").getByText("Saved for later");
      await message.waitFor();
      await settled(page);
      const box = (await message.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await kept(page);
      expect(await frame(page).count()).toBe(1);
    });
  });

  test("a level that blocks nothing lies below the v2 dialog, which still answers Escape and a click beside it", async () => {
    await withReceipt(async (page) => {
      for (const close of [() => page.mouse.click(beside.x, beside.y), () => page.keyboard.press("Escape")]) {
        await openAbove(page, "Side window");
        await page.getByLabel("Subject").click();
        await kept(page);
        await close();
        await receipt(page).waitFor({ state: "hidden" });
        await settled(page);
        expect(await frame(page).count()).toBe(1);
        await press(page, "Cancel");
        await gone(page);
        await openReceipt(page);
      }
    });
  });

  test("a page change and a removed frame leave no layer behind", async () => {
    await withReceipt(async (page) => {
      await openAbove(page);
      await press(page, "Next step");
      await frame(page, 2).waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event("ssr:island-dispose")));
      await settled(page);
      expect(await page.locator("dialog[open]").count()).toBe(0);
      expect(await layers(page)).toBe(1);
      await openAbove(page);
      await page.evaluate(() => document.querySelector("dialog")?.remove());
      await settled(page);
      expect(await layers(page)).toBe(1);
      await page.mouse.click(beside.x, beside.y);
      await receipt(page).waitFor({ state: "hidden" });
      await openReceipt(page);
      await page.keyboard.press("Escape");
      await receipt(page).waitFor({ state: "hidden" });
      expect(await layers(page)).toBe(0);
    });
  });
});
