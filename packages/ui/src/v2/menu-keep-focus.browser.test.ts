import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-menu-keep-focus.client";

// A menu that leaves the focus where it is (`Menu keepFocus`, test/v2-menu-keep-focus.client.tsx), as an editor's text
// style: with the caret in the text, a press on the menu's button and on an entry opens it and chooses, and the text
// never loses the focus, so a phone's keyboard stays open. On the phone it opens beside its button, not as a sheet.
// Mouse at 1440 px, touch at 390 px, in Chromium and WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-menu-keep-focus.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (phone: boolean, run: (page: Page) => Promise<void>) => {
  const context = await browser.newContext(
    phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 800 } },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    // the caret in the text, as when the person writes
    await page.getByRole("textbox", { name: "Notiz" }).focus();
    await page.evaluate(() => {
      window.__k2TextBlurs = 0;
    });
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const textHoldsFocus = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    return {
      focused: active?.getAttribute("aria-label") ?? `${active?.tagName}.${active?.className}[${active?.getAttribute("role")}]`,
      blurs: window.__k2TextBlurs,
    };
  });

for (const phone of [false, true])
  test(`${phone ? "390 px, touch" : "1440 px, mouse"}: opening the menu and choosing a style leaves the focus in the text`, async () => {
    await withPage(phone, async (page) => {
      const press = (name: string, role: "button" | "menuitem") =>
        phone ? page.getByRole(role, { name }).tap() : page.getByRole(role, { name }).click();
      await press("Textstil", "button");
      await page.getByRole("menu").waitFor({ state: "visible" });
      expect(await textHoldsFocus(page)).toEqual({ focused: "Notiz", blurs: 0 });
      // beside its button, never a sheet
      expect(await page.locator('[data-presentation="sheet"]').count()).toBe(0);
      await press("Überschrift 2", "menuitem");
      await page.getByRole("menu").waitFor({ state: "hidden" });
      await settled(page);
      expect(await page.evaluate(() => window.__k2Styles)).toEqual(["Überschrift 2"]);
      expect(await textHoldsFocus(page)).toEqual({ focused: "Notiz", blurs: 0 });
      // open again, and Escape closes it with the focus still in the text
      await press("Textstil", "button");
      await page.getByRole("menu").waitFor({ state: "visible" });
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "hidden" });
      await settled(page);
      expect(await textHoldsFocus(page)).toEqual({ focused: "Notiz", blurs: 0 });
    });
  });

for (const phone of [false, true])
  test(`${phone ? "390 px, touch" : "1440 px, mouse"}: a choice and an entry are chosen, the text keeps the focus`, async () => {
    await withPage(phone, async (page) => {
      const press = (name: string, role: "button" | "menuitem" | "menuitemradio") =>
        phone ? page.getByRole(role, { name, exact: true }).tap() : page.getByRole(role, { name, exact: true }).click();
      // a choice
      await press("Textstil", "button");
      await page.getByRole("menu").first().waitFor({ state: "visible" });
      if (!phone) await page.getByRole("menuitemradio", { name: "Eng" }).hover();
      await press("Eng", "menuitemradio");
      await page.getByRole("menu").first().waitFor({ state: "hidden" });
      // and an entry after it
      await press("Textstil", "button");
      await page.getByRole("menu").first().waitFor({ state: "visible" });
      await press("Überschrift 1", "menuitem");
      await page.getByRole("menu").first().waitFor({ state: "hidden" });
      await settled(page);
      expect(await page.evaluate(() => window.__k2Styles)).toEqual(["Abstand eng", "Überschrift 1"]);
      expect(await textHoldsFocus(page)).toEqual({ focused: "Notiz", blurs: 0 });
    });
  });

for (const phone of [false, true])
  test(`${phone ? "390 px, touch" : "1440 px, mouse"}: a submenu opens, closes and chooses, the text keeps the focus`, async () => {
    await withPage(phone, async (page) => {
      const press = (name: string, role: "button" | "menuitem") =>
        phone ? page.getByRole(role, { name, exact: true }).tap() : page.getByRole(role, { name, exact: true }).click();
      const numbers = page.getByRole("menuitem", { name: "Nummern" });
      await press("Textstil", "button");
      await press("Liste", "menuitem");
      await numbers.waitFor();
      await settled(page);
      const box = (await numbers.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(phone ? 390 : 1440);
      // the entry that opened it stays in reach and closes it again, as Escape does
      await press("Liste", "menuitem");
      await numbers.waitFor({ state: "hidden" });
      await press("Liste", "menuitem");
      await numbers.waitFor();
      await page.keyboard.press("Escape");
      await numbers.waitFor({ state: "hidden" });
      expect(await page.getByRole("menu").count()).toBe(1);
      expect(await textHoldsFocus(page)).toEqual({ focused: "Notiz", blurs: 0 });
      await press("Liste", "menuitem");
      await numbers.waitFor();
      if (!phone) {
        // over the submenu and out of it again
        await numbers.hover();
        await page.getByRole("menuitem", { name: "Text", exact: true }).hover();
      }
      await press("Nummern", "menuitem");
      await page.getByRole("menu").first().waitFor({ state: "hidden" });
      await settled(page);
      expect(await page.evaluate(() => window.__k2Styles)).toEqual(["Nummern"]);
      expect(await textHoldsFocus(page)).toEqual({ focused: "Notiz", blurs: 0 });
    });
  });

test("1440 px: keys in a menu the pointer opened hand it to core's way: the focus goes in, the pointer's marking ends", async () => {
  await withPage(false, async (page) => {
    // the button holds the focus (a keyboard person tabbed to it) and the mouse opens the menu
    await page.getByRole("button", { name: "Textstil" }).focus();
    await page.getByRole("button", { name: "Textstil" }).click();
    await page.locator(".k2-menu[data-keep-focus]").waitFor();
    await page.keyboard.press("ArrowDown");
    await page.locator(".k2-menu[data-keep-focus]").waitFor({ state: "detached" });
    await settled(page);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("menuitem");
    const chosen = await page.evaluate(() => document.activeElement?.textContent?.trim());
    await page.keyboard.press("Enter");
    await page.getByRole("menu").first().waitFor({ state: "hidden" });
    expect(await page.evaluate(() => window.__k2Styles)).toEqual([chosen ?? ""]);
  });
});

test("1440 px: opened by the keys, the menu keeps core's way: the mouse over another entry does not change what Enter chooses", async () => {
  await withPage(false, async (page) => {
    await page.getByRole("button", { name: "Textstil" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menu").waitFor({ state: "visible" });
    await page.keyboard.press("ArrowDown");
    // the pointer marks another entry as core does (it follows the pointer); no second mark from the look alone
    await page.getByRole("menuitem", { name: "Überschrift 2" }).hover();
    await settled(page);
    const marked = await page.evaluate(() => {
      const fill = (element: Element) => getComputedStyle(element).backgroundColor;
      const items = [...document.querySelectorAll<HTMLElement>('.k2-menu [role="menuitem"]')];
      const plain = fill(items.find((item) => item.textContent?.trim() === "Text")!);
      return items.filter((item) => fill(item) !== plain).map((item) => item.textContent?.trim());
    });
    expect(marked.length).toBeLessThanOrEqual(1);
    const active = await page.evaluate(() => document.activeElement?.textContent?.trim());
    expect(marked.length === 0 || marked[0] === active).toBe(true);
    await page.keyboard.press("Enter");
    await page.getByRole("menu").waitFor({ state: "hidden" });
    expect(await page.evaluate(() => window.__k2Styles)).toEqual([active ?? ""]);
  });
});

test("1440 px, keyboard: the menu's button takes Enter, the arrows walk the menu, Enter chooses, Escape brings the focus back", async () => {
  await withPage(false, async (page) => {
    const active = () => page.evaluate(() => document.activeElement?.textContent?.trim());
    await page.getByRole("button", { name: "Textstil" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menu").waitFor({ state: "visible" });
    await settled(page);
    expect(await active()).toBe("Text");
    await page.keyboard.press("ArrowDown");
    expect(await active()).toBe("Überschrift 1");
    // the keys' way stays visible and spoken: a focus ring, an open menu that says so, entries named as entries
    expect(
      await page.evaluate(() => ({
        ring: document.activeElement?.matches(":focus-visible"),
        role: document.activeElement?.getAttribute("role"),
        expanded: document.querySelector('[aria-haspopup="menu"]')?.getAttribute("aria-expanded"),
      })),
    ).toEqual({ ring: true, role: "menuitem", expanded: "true" });
    await page.keyboard.press("Enter");
    await page.getByRole("menu").waitFor({ state: "hidden" });
    expect(await page.evaluate(() => window.__k2Styles)).toEqual(["Überschrift 1"]);
    expect(await active()).toBe("Textstil");
    await page.keyboard.press("Enter");
    await page.getByRole("menu").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "hidden" });
    expect(await active()).toBe("Textstil");
  });
});
