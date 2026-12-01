import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-toast-action.client";
import type { ToastOptions } from "./toast";

// A toast's own button (test/v2-toast-action.client.tsx): a link to what a deed made ("Zum Ziel" after a move to another
// space, as Spaces' wormholes need) or a deed in words of its own; either closes the toast, and a toast keeps one button.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-toast-action.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
  );
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await settled(page);
  return page;
};

const box = async (locator: Locator) => {
  const found = await locator.boundingBox();
  if (!found) throw new Error("no box");
  return found;
};
// An action is a deed or a link, never both: the one would be dropped without a word.
test("an action with both an address and an onClick does not type-check", () => {
  const both: ToastOptions = {
    action: {
      label: "Zum Ziel",
      href: "#ziel",
      // @ts-expect-error a link takes no onClick
      onClick: () => {},
    },
  };
  expect(both.action?.label).toBe("Zum Ziel");
});

const gone = (page: Page) => page.waitForFunction(() => !document.querySelector(".k2-toast"));
const buttonsOf = (toast: Locator) =>
  toast.evaluate((element) => [...element.querySelectorAll(".k2-btn")].map((button) => `${button.localName} ${button.textContent}`));

for (const width of [1440, 390])
  test(`at ${width} a toast's link leads to what the deed made, looks like its other buttons, and closes the toast`, async () => {
    const page = await open(width);
    try {
      await page.getByRole("button", { name: "Erstellen" }).click();
      const toast = page.locator(".k2-toast");
      await toast.waitFor();
      await settled(page);
      const deed = await box(toast.getByRole("button", { name: "Anzeigen" }));
      await toast.getByRole("button", { name: "Anzeigen" }).click();
      await gone(page);
      expect(await page.evaluate(() => window.__k2Deeds)).toEqual(["show"]);

      await page.getByRole("button", { name: "Verschieben" }).click();
      await toast.waitFor();
      await settled(page);
      const link = toast.getByRole("link", { name: "Zum Ziel" });
      expect(await link.getAttribute("href")).toBe("#ziel");
      expect(await buttonsOf(toast)).toEqual(["a Zum Ziel"]);
      // the link stands where and as tall as a deed's button, in a toast of the usual height
      expect((await box(link)).height).toBe(deed.height);
      expect((await box(toast)).height).toBe(44);
      await link.click();
      await gone(page);
      expect(await page.evaluate(() => window.location.hash)).toBe("#ziel");
    } finally {
      await page.close();
    }
  });

test("a toast's link is reached by keys and followed with Enter, and a toast with undo keeps that one button, and an empty address is a link", async () => {
  const page = await open(1440);
  try {
    await page.getByRole("button", { name: "Verschieben" }).click();
    const toast = page.locator(".k2-toast");
    await toast.waitFor();
    await toast.getByRole("link", { name: "Zum Ziel" }).focus();
    await page.keyboard.press("Enter");
    await gone(page);
    expect(await page.evaluate(() => window.location.hash)).toBe("#ziel");

    await page.getByRole("button", { name: "Löschen" }).click();
    await toast.waitFor();
    expect(await buttonsOf(toast)).toEqual(["button Rückgängig"]);
    await toast.getByRole("button", { name: "Rückgängig" }).click();
    await gone(page);
    expect(await page.evaluate(() => window.__k2Deeds)).toEqual(["undo"]);

    // an empty address is this page, and still a link, not a button that only closes the toast
    await page.getByRole("button", { name: "Prüfen" }).click();
    await toast.waitFor();
    expect(await buttonsOf(toast)).toEqual(["a Neu laden"]);
    expect(await toast.getByRole("link", { name: "Neu laden" }).getAttribute("href")).toBe("");
  } finally {
    await page.close();
  }
});
