import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-fab-disabled.client";

// A disabled main action (test/v2-fab-disabled.client.tsx): the phone's floating button stays opaque over the rows
// (it was dimmed to half and let them show through), with the quiet surface and ink and its shadow. With `reason` a
// disabled button keeps the focus: a press does nothing and shows the reason as its tip, as hover and the keyboard
// do, and the reason is its description. Chromium and WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
const reason = "Erst die Fälligkeiten prüfen";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-fab-disabled.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (
  width: number,
  withReason: boolean | { reason?: boolean; dark?: boolean; enabled?: boolean },
  run: (page: Page) => Promise<void>,
) => {
  const {
    reason: withWords = false,
    dark = false,
    enabled = false,
  } = typeof withReason === "boolean" ? { reason: withReason } : withReason;
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${dark ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
    );
    if (withWords) await page.evaluate((words) => (window.__k2Reason = words), reason);
    if (enabled) await page.evaluate(() => (window.__k2Enabled = true));
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const deeds = (page: Page) => page.evaluate(() => window.__k2Deeds ?? []);
/** How the floating button is drawn, and what it says. */
const fabLook = (page: Page) =>
  page.locator(".k2-fab").evaluate((fab) => {
    const style = getComputedStyle(fab);
    const surface = getComputedStyle(document.body).getPropertyValue("--k2-n100").trim();
    const probe = document.createElement("i");
    probe.style.color = surface;
    document.body.append(probe);
    const quiet = getComputedStyle(probe).color;
    probe.remove();
    return {
      opacity: style.opacity,
      quietSurface: style.backgroundColor === quiet,
      shadow: style.boxShadow !== "none",
      disabled: (fab as HTMLButtonElement).disabled,
      ariaDisabled: fab.getAttribute("aria-disabled"),
      description: fab.getAttribute("aria-description"),
    };
  });

test("390 px: a disabled floating main action is opaque on the quiet surface and keeps its shadow", async () => {
  await withPage(390, false, async (page) => {
    expect(await fabLook(page)).toEqual({
      opacity: "1",
      quietSurface: true,
      shadow: true,
      disabled: true,
      ariaDisabled: null,
      description: null,
    });
  });
}, 30_000);

test("390 px: with its reason it keeps the focus, a tap does nothing and shows the reason", async () => {
  await withPage(390, true, async (page) => {
    expect(await fabLook(page)).toEqual({
      opacity: "1",
      quietSurface: true,
      shadow: true,
      disabled: false,
      ariaDisabled: "true",
      description: reason,
    });
    const fab = page.locator(".k2-fab");
    await fab.focus();
    expect(await fab.evaluate((element) => element === document.activeElement)).toBe(true);
    // the press reaches the button (it is not `disabled`), which refuses the deed and shows why
    await fab.tap({ force: true });
    await page.locator(".k2-tip", { hasText: reason }).waitFor({ state: "visible" });
    expect(await deeds(page)).toEqual([]);
  });
}, 30_000);

for (const dark of [false, true])
  test(`1440 px${dark ? ", dark" : ""}: an action with its reason shows it on focus, Space and a press, and does nothing`, async () => {
    await withPage(1440, { reason: true, dark }, async (page) => {
      const book = page.getByRole("button", { name: "Buchen", exact: true });
      expect(await book.getAttribute("aria-disabled")).toBe("true");
      expect(await book.getAttribute("aria-description")).toBe("Erst die Zahlung zuordnen");
      const tip = page.locator(".k2-tip", { hasText: "Erst die Zahlung zuordnen" });
      for (let step = 0; step < 10 && !(await book.evaluate((element) => element === document.activeElement)); step++)
        await page.keyboard.press("Tab");
      expect(await book.evaluate((element) => element === document.activeElement)).toBe(true);
      await tip.waitFor({ state: "visible" });
      // the tip stands in the theme of its button: its words keep their contrast on it
      const contrast = await tip.evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.color, style.backgroundColor];
      });
      expect(contrast[0]).not.toBe(contrast[1]);
      await page.keyboard.press("Escape");
      await tip.waitFor({ state: "hidden" });
      await page.keyboard.press(" ");
      await tip.waitFor({ state: "visible" });
      await page.keyboard.press("Escape");
      await tip.waitFor({ state: "hidden" });
      await book.click({ force: true });
      await tip.waitFor({ state: "visible" });
      await page.keyboard.press("Enter");
      expect(await deeds(page)).toEqual([]);
    });
  }, 30_000);

test("390 px, dark: a disabled floating main action is opaque on the dark quiet surface", async () => {
  await withPage(390, { reason: true, dark: true }, async (page) => {
    expect(await fabLook(page)).toEqual({
      opacity: "1",
      quietSurface: true,
      shadow: true,
      disabled: false,
      ariaDisabled: "true",
      description: reason,
    });
  });
}, 30_000);

test("390 px: a floating main action keeps its place while its deed is busy and after", async () => {
  await withPage(390, { enabled: true }, async (page) => {
    const fab = page.locator(".k2-fab");
    const place = () =>
      fab.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return {
          position: getComputedStyle(element).position,
          right: innerWidth - box.right,
          bottom: innerHeight - box.bottom,
          height: box.height,
        };
      });
    const idle = await place();
    expect(idle).toEqual({ position: "absolute", right: 16, bottom: 16, height: 48 });
    await page.evaluate(() => window.__k2FabBusy?.(true));
    await settled(page);
    expect(await fab.getAttribute("aria-busy")).toBe("true");
    expect(await place()).toEqual(idle);
    await page.evaluate(() => window.__k2FabBusy?.(false));
    await settled(page);
    expect(await fab.getAttribute("aria-busy")).toBeNull();
    expect(await place()).toEqual(idle);
  });
}, 30_000);
