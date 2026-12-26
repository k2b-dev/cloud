import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";

const css = `${shippedV2Sheet(resolve(import.meta.dir, "../.."))}\nhtml, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }`;
let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-native-popover.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/**
 * The question has finished opening: its entry transition is over and it holds the focus. An Escape or a press before
 * that can land while the dialog is still starting and be lost (seen on a slow CI runner).
 */
const questionReady = (page: Page) =>
  page.waitForFunction(() => {
    const question = document.querySelector('[role="alertdialog"]');
    return !!question && !question.hasAttribute("data-starting-style") && question.contains(document.activeElement);
  });

const withPage = async (run: (page: Page) => Promise<void>, modal = false, width = 1440, mobile = width === 390) => {
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 900 },
    isMobile: mobile,
    hasTouch: width === 390,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (modal)
      await page.evaluate(() => {
        location.hash = "modal";
      });
    await page.addScriptTag({ content: bundle });
    await page.getByRole("button", { name: "Entwurf öffnen" }).click();
    await page.getByRole("textbox", { name: "Titel" }).fill("Mein neuer Termin");
    await page.getByRole("radio", { name: "Aufgabe", exact: true }).click();
    await page.getByRole("radio", { name: "Termin", exact: true }).click();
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
      expect(await page.locator("#editor input[aria-label='Titel']").inputValue()).toBe("Mein neuer Termin");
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

test("a mouse click opens a touch sheet inside an auto popover near the bottom of the window", async () => {
  await withPage(
    async (page) => {
      await page.locator("#editor").evaluate((element) => {
        element.style.inset = "auto 8px 8px";
        element.style.margin = "0";
      });
      // Hold past core's 200 ms drag-selection threshold while the sheet covers its trigger.
      await page.getByRole("button", { name: "Optionen" }).click({ delay: 250 });
      await page.getByRole("menuitem", { name: "Titel nach Bestätigung" }).click();
      const question = page.getByRole("alertdialog");
      await question.getByRole("button", { name: "Ersetzen" }).click();
      await question.waitFor({ state: "detached" });
      await page.getByRole("menu").waitFor({ state: "detached" });
      expect(await page.locator("#editor").evaluate((element) => element.matches(":popover-open"))).toBe(true);
      expect(await page.getByRole("textbox", { name: "Titel" }).inputValue()).toBe("Mein neuer Termin");
    },
    false,
    390,
    false,
  );
});

for (const width of [1440, 390]) {
  test(`a menu in a native auto popover stays clickable after scrolling an item into view at ${width}px`, async () => {
    await withPage(
      async (page) => {
        await page.getByRole("button", { name: "Optionen" }).click();
        const item = page.getByRole("menuitem", { name: "Übernehmen" });
        await item.waitFor();
        await settled(page);
        await item.evaluate((element) => element.scrollIntoView({ block: "end" }));
        await item.click();
        await page.getByRole("menu").waitFor({ state: "detached" });
        expect(await page.locator("body").getAttribute("data-picked")).toBe("yes");
        expect(await page.locator("#editor").evaluate((element) => element.matches(":popover-open"))).toBe(true);
        expect(await page.getByRole("textbox", { name: "Titel" }).inputValue()).toBe("Mein neuer Termin");
      },
      false,
      width,
    );
  });

  for (const pending of [false, true])
    for (const answer of ["escape", "cancel", "confirm"])
      test(`a ${pending ? "pending" : "closing"} menu entry keeps its native auto popover through ${answer} at ${width}px`, async () => {
        await withPage(
          async (page) => {
            const trigger = page.getByRole("button", { name: "Optionen" });
            await trigger.click();
            await page.getByRole("menuitem", { name: pending ? "Titel nach Bestätigung" : "Titel aus Vorlage" }).click();
            const question = page.getByRole("alertdialog");
            await question.waitFor();
            await questionReady(page);
            expect(await page.locator("#editor").evaluate((element) => element.matches(":popover-open"))).toBe(true);
            if (answer === "escape") await page.keyboard.press("Escape");
            else await question.getByRole("button", { name: answer === "confirm" ? "Ersetzen" : "Abbrechen" }).click();
            await question.waitFor({ state: "detached" });
            await page.getByRole("menu").waitFor({ state: "detached" });
            expect(await page.locator("#editor").evaluate((element) => element.matches(":popover-open"))).toBe(true);
            expect(await page.locator("body").getAttribute("data-answer")).toBe(String(answer === "confirm"));
            expect(await page.getByRole("textbox", { name: "Titel" }).inputValue()).toBe("Mein neuer Termin");
            await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Optionen");
          },
          false,
          width,
        );
      });
}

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
