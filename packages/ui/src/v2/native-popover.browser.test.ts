import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";

const css = `${readFileSync(resolve(import.meta.dir, "v2.css"), "utf8")}\nhtml, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }`;
let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-native-popover.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>, modal = false) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><style>${css}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (modal)
      await page.evaluate(() => {
        location.hash = "modal";
      });
    await page.addScriptTag({ content: bundle });
    await page.getByRole("button", { name: "Entwurf öffnen" }).click();
    await page.getByRole("textbox", { name: "Titel" }).fill("Mein neuer Termin");
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const answer of ["escape", "cancel", "confirm"])
  test(`a confirm inside a native auto popover keeps its draft, traps focus and returns it (${answer})`, async () => {
    await withPage(async (page) => {
      const trigger = page.getByRole("button", { name: "Vorlage wählen" });
      await trigger.focus();
      await trigger.click();
      const question = page.getByRole("alertdialog", { name: "Titel ersetzen?" });
      await question.waitFor();
      expect(await page.locator("#editor").evaluate((element) => element.matches(":popover-open"))).toBe(true);
      // The background input is correctly inert while the modal question holds focus.
      expect(await page.locator("#editor input").inputValue()).toBe("Mein neuer Termin");
      expect(await question.getAttribute("aria-modal")).toBe("true");
      await settled(page);
      expect(
        await question.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        }),
      ).toBe(true);
      for (const key of ["Tab", "Tab", "Shift+Tab"]) {
        await page.keyboard.press(key);
        expect(await question.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      }
      if (answer === "escape") await page.keyboard.press("Escape");
      else await question.getByRole("button", { name: answer === "confirm" ? "Ersetzen" : "Abbrechen" }).click();
      await question.waitFor({ state: "detached" });
      expect(await page.locator("#editor").evaluate((element) => element.matches(":popover-open"))).toBe(true);
      await page.waitForFunction(() => document.activeElement?.id === "template");
      expect(await page.getByRole("textbox", { name: "Titel" }).inputValue()).toBe("Mein neuer Termin");
      expect(await page.locator("body").getAttribute("data-answer")).toBe(String(answer === "confirm"));
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.getElementById("editor")?.matches(":popover-open"));
    });
  });

test("menus, panels and a toast opened inside a native auto popover keep it open", async () => {
  await withPage(async (page) => {
    await page.getByRole("button", { name: "Optionen" }).click();
    await page.getByRole("menuitem", { name: "Übernehmen" }).click();
    expect(await page.locator("#editor").evaluate((element) => element.matches(":popover-open"))).toBe(true);
    await page.getByRole("button", { name: "Hinweis öffnen" }).click();
    await page.getByText("Vorlagen behalten den Entwurf.").waitFor();
    expect(await page.locator("#editor").evaluate((element) => element.matches(":popover-open"))).toBe(true);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Melden" }).click();
    await page.locator(".k2-toast", { hasText: "Entwurf gespeichert" }).waitFor();
    expect(await page.locator("#editor").evaluate((element) => element.matches(":popover-open"))).toBe(true);
  });
});

test("a confirm from a menu entry outlives the menu and keeps its native auto popover", async () => {
  await withPage(async (page) => {
    await page.getByRole("button", { name: "Optionen" }).click();
    await page.getByRole("menuitem", { name: "Titel aus Vorlage" }).click();
    await page.getByRole("menu").waitFor({ state: "detached" });
    const question = page.getByRole("alertdialog");
    await question.waitFor();
    await question.getByRole("button", { name: "Ersetzen" }).click();
    await question.waitFor({ state: "detached" });
    expect(await page.locator("#editor").evaluate((element) => element.matches(":popover-open"))).toBe(true);
    expect(await page.locator("body").getAttribute("data-answer")).toBe("true");
    expect(await page.getByRole("textbox", { name: "Titel" }).inputValue()).toBe("Mein neuer Termin");
  });
});

test("a confirm opened from a native modal dialog stays inside the modal and returns focus", async () => {
  await withPage(async (page) => {
    const trigger = page.getByRole("button", { name: "Vorlage wählen" });
    await trigger.focus();
    await trigger.click();
    const question = page.getByRole("alertdialog");
    await question.waitFor();
    expect(await question.evaluate((element) => element.closest("dialog")?.matches(":modal"))).toBe(true);
    await question.getByRole("button", { name: "Ersetzen" }).click();
    await question.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.id === "template");
    expect(await page.getByRole("textbox", { name: "Titel" }).inputValue()).toBe("Mein neuer Termin");
  }, true);
});
