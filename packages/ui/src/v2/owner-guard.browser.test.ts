// The guard against computations without an owner (`test/ownerless-guard.ts`): it fails a test on one, also before the
// mount, and the props an app writes as conditions make none when a press reads them.
// Runs in Chromium and in WebKit (TEST_BROWSER=webkit).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/v2-behavior/button-condition.demo";
import { contractCss, demoBundle, openDemo } from "../../test/v2-behavior/harness";

let browser: Browser;
let css: string;
beforeAll(async () => {
  [css, browser] = await Promise.all([contractCss(), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("a memo outside any owner before the mount fails the test", async () => {
  const page = await openDemo(browser, await demoBundle("ownerless"), css);
  try {
    await settled(page);
    expect(pageErrors(page).some((error) => error.includes("computations created outside a createRoot"))).toBe(true);
  } finally {
    await page.close();
  }
}, 20_000);

// The apps build their harnesses with `Bun.build` and a plugin of their own, without the development condition or the
// guard; the browser test module gives every such browser bundle both.
test("an app's own browser bundle, built with a plain Bun.build, fails the test on a memo outside any owner", async () => {
  const built = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../test/ownerless-app.entry.ts")], target: "browser" });
  if (!built.success) throw new AggregateError(built.logs, "the app entry did not build");
  const script = await built.outputs[0]!.text();
  // a size measurement keeps its production build and no guard
  const measured = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "../../test/ownerless-app.entry.ts")],
    target: "browser",
    conditions: ["browser", "production"],
  });
  expect(await measured.outputs[0]!.text()).not.toContain("__k2OwnerlessGuard");
  const page = await browser.newPage();
  const errors = pageErrors(page);
  try {
    await page.setContent("<!doctype html><html><body></body></html>");
    await page.addScriptTag({ content: script });
    await settled(page);
    expect(errors.some((error) => error.includes("computations created outside a createRoot"))).toBe(true);
  } finally {
    await page.close();
  }
}, 20_000);

for (const presses of [1, 3])
  test(`conditions in a button's and a chip's props make no memo when pressed (${presses} presses, then the condition changes)`, async () => {
    const page = await openDemo(browser, await demoBundle("button-condition"), css);
    const errors = pageErrors(page);
    try {
      const send = page.getByRole("button", { name: "Senden" });
      const count = () => page.evaluate(() => window.__k2Presses?.() ?? -1);
      // disabled while busy: no press counts
      for (let index = 0; index < presses; index++) await send.click({ force: true });
      expect(await count()).toBe(0);
      await page.evaluate(() => window.__k2Busy?.(false));
      for (let index = 0; index < presses; index++) await send.click();
      expect(await count()).toBe(presses);
      // the other branch of the condition: still enabled
      await page.evaluate(() => window.__k2Mode?.(false));
      await send.click();
      expect(await count()).toBe(presses + 1);
      await page.evaluate(() => window.__k2Mode?.(true));
      await page.getByRole("link", { name: "Weiter" }).click();
      await page.getByRole("button", { name: "Filter" }).click();
      expect(await count()).toBe(presses + 3);
      // a bound button, a menu and a selection bar whose props are conditions
      const save = page.getByRole("button", { name: "Speichern" });
      for (let index = 0; index < presses; index++) await save.click();
      expect(await count()).toBe(2 * presses + 3);
      const more = page.getByRole("button", { name: "Mehr" });
      await more.click();
      await page.getByRole("menuitem", { name: "Kopieren" }).click();
      expect(await count()).toBe(2 * presses + 4);
      await more.press("Enter");
      await page.getByRole("menuitem", { name: "Kopieren" }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("menuitem", { name: "Kopieren" }).waitFor({ state: "detached" });
      // Escape with nothing else open clears the selection; the bar measures again when the condition changes
      await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
      await page.keyboard.press("Escape");
      expect(await count()).toBe(2 * presses + 5);
      await page.evaluate(() => window.__k2Mode?.(false));
      await settled(page);
      await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
      await page.keyboard.press("Escape");
      expect(await count()).toBe(2 * presses + 6);
      await settled(page);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 20_000);
