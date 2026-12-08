import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, pageErrors } from "../../../ui/test/browser";
import type {} from "./testing-shortcuts.browser-harness";

// A fixture mounts an island's context action on → without the Cloud layout (testing-shortcuts.browser-harness.ts) and
// dispatches its keys with the public `attachTestCommandShortcuts`: a real key press runs the action, a field keeps its
// key, and after detaching nothing runs.
let browser: Browser;
let harness: string;
beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "testing-shortcuts.browser-harness.ts")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
  });
  if (!build.success) throw new AggregateError(build.logs, "Shortcut harness build failed");
  harness = await build.outputs[0]!.text();
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

test("a fixture's context action runs on a real key press through attachTestCommandShortcuts", async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"></head><body><input aria-label="Notiz"></body></html>`,
    );
    await page.addScriptTag({ content: harness });
    await page.locator('body[data-ready="true"]').waitFor();
    // added after the dispatcher, so it sees whether the dispatcher took the key
    await page.evaluate(() => {
      const seen: boolean[] = [];
      window.__prevented = seen;
      addEventListener("keydown", (event) => seen.push(event.defaultPrevented));
    });
    const prevented = () => page.evaluate(() => window.__prevented?.splice(0));
    const ran = (count: number) => page.waitForFunction((count) => window.__shortcuts?.ran === count, count);

    await page.keyboard.press("ArrowRight");
    await ran(1);
    expect(await prevented()).toEqual([true]);

    // the field keeps its arrow key; the next press outside it is the second run, so the field's press ran nothing
    await page.getByRole("textbox", { name: "Notiz" }).focus();
    await page.keyboard.press("ArrowRight");
    expect(await prevented()).toEqual([false]);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("ArrowRight");
    await ran(2);
    expect(await prevented()).toEqual([true]);

    // detached: the key is the page's again
    await page.evaluate(() => window.__shortcuts?.detach());
    await page.keyboard.press("ArrowRight");
    expect(await prevented()).toEqual([false]);
    expect(await page.evaluate(() => window.__shortcuts?.ran)).toBe(2);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
