import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-select-lazy.client";

// A Select draws its trigger at once and loads the list's behaviour when a person reaches for it (#4783: the list
// cost the Assistant 50 KB in its first bundle). Before it loads the trigger is named, takes the focus and is sent
// with its form; the first press or key opens and moves the list as the loaded select does, nothing is lost.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-select-lazy.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  page.setDefaultTimeout(5000);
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

const customer = (page: Page) => page.getByRole("combobox", { name: "Kunde" });
const listbox = '[data-slot="select-content"]';
/** Whether the behaviour took the trigger's place: core gives its trigger an id, the page's trigger has none. */
const live = (page: Page, name: string) => page.getByRole("combobox", { name }).evaluate((trigger) => trigger.id !== "");

test("before anyone reaches for it, the trigger is named, shows its placeholder and carries no list", async () => {
  await withPage(async (page) => {
    expect(await live(page, "Kunde")).toBe(false);
    expect(await customer(page).getAttribute("aria-expanded")).toBe("false");
    expect(await customer(page).innerText()).toBe("Kunde wählen");
    expect(await page.getByRole("combobox", { name: "Status" }).innerText()).toBe("Offen");
    expect(await page.locator(listbox).count()).toBe(0);
    // the form sends it under its name and holds it back while required and empty
    expect(await page.locator("#form").evaluate((form: HTMLFormElement) => form.checkValidity())).toBe(false);
  });
});

test("Tab focuses the trigger at once; the first ArrowDown opens the list, Enter chooses, the focus stays", async () => {
  await withPage(async (page) => {
    await page.keyboard.press("Tab");
    expect(await customer(page).evaluate((trigger) => trigger === document.activeElement)).toBe(true);
    await page.keyboard.press("ArrowDown");
    await page.locator(listbox).waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.locator(listbox).waitFor({ state: "hidden" });
    await settled(page);
    expect(await live(page, "Kunde")).toBe(true);
    expect(await customer(page).innerText()).not.toBe("Kunde wählen");
    expect(await customer(page).evaluate((trigger) => trigger === document.activeElement)).toBe(true);
    expect(await page.locator("#form").evaluate((form: HTMLFormElement) => new FormData(form).get("kunde"))).toBe(
      await customer(page).innerText(),
    );
  });
});

test("a letter typed before the behaviour loaded moves the select as it does once loaded", async () => {
  await withPage(async (page) => {
    await page.getByRole("combobox", { name: "Status" }).focus();
    await page.keyboard.press("f");
    await settled(page);
    const status = page.getByRole("combobox", { name: "Status" });
    expect(await live(page, "Status")).toBe(true);
    // the key reached the list: the select chose "Fertig" or the open list highlights it
    const reached = await page.evaluate(
      (selector) => ({
        value: document.querySelector('[data-k2-part="Select"][aria-label="Status"]')?.textContent?.trim(),
        highlighted: document.querySelector(`${selector} [data-highlighted]`)?.textContent?.replace("✓", "").trim(),
      }),
      listbox,
    );
    expect([reached.value, reached.highlighted]).toContain("Fertig");
    expect(await status.evaluate((trigger) => trigger === document.activeElement)).toBe(true);
  });
});

test("a click opens the list at once, and a choice reaches the caller", async () => {
  await withPage(async (page) => {
    await page.getByRole("combobox", { name: "Status" }).click();
    await page.locator(listbox).waitFor();
    await page.locator(`${listbox} [role="option"]`, { hasText: "In Arbeit" }).click();
    await page.locator(listbox).waitFor({ state: "hidden" });
    expect(await page.evaluate(() => window.__k2Chosen)).toEqual(["arbeit"]);
    expect(await page.getByRole("combobox", { name: "Status" }).innerText()).toBe("In Arbeit");
  });
});

test("the trigger keeps its place and size when the behaviour takes over", async () => {
  await withPage(async (page) => {
    const box = async () => (await customer(page).boundingBox())!;
    const before = await box();
    await customer(page).focus();
    await page.keyboard.press("ArrowDown");
    await page.locator(listbox).waitFor();
    await settled(page);
    expect(await box()).toEqual(before);
  });
});
