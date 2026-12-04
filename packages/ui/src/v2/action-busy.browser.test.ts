import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
let markup: string;
beforeAll(async () => {
  [browser, client, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-action-busy"), serverMarkup("../v2-action-busy")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 1100 }, colorScheme: "light", reducedMotion: "reduce" });
  const errors = pageErrors(page);
  page.setDefaultTimeout(2000);
  try {
    await page.route("http://action-busy.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return path === "/"
        ? route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
          })
        : route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) });
    });
    await page.goto("http://action-busy.test/");
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await page.locator("#root").evaluate((root) => {
      root.replaceChildren();
    });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const width of [1440, 390])
  test(`${width}: Notice retries keep their boxes, focus and name through busy, and drop repeat presses`, async () => {
    await withPage(width, async (page) => {
      let calls = 0;
      for (const name of ["Retry with icon", "Retry without icon", "Quiet retry with icon", "Quiet retry without icon"]) {
        const button = page.getByRole("button", { name, exact: true });
        await button.focus();
        await settled(page);
        const before = await button.evaluate((element) => {
          const box = (node: Element) => {
            const r = node.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
          };
          return { button: box(element), notice: box(element.closest(".k2-notice")!) };
        });
        await page.keyboard.press("Enter");
        calls++;
        await page.getByText(`Retry calls: ${calls}`, { exact: true }).waitFor();
        expect(await button.getAttribute("aria-busy")).toBe("true");
        expect(await button.getAttribute("disabled")).toBeNull();
        expect(await button.getAttribute("aria-disabled")).toBe("true");
        await settled(page);
        const during = await button.evaluate((element) => {
          const box = (node: Element) => {
            const r = node.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
          };
          return {
            button: box(element),
            notice: box(element.closest(".k2-notice")!),
            focused: element === document.activeElement,
            tab: element.tabIndex,
            animation: getComputedStyle(element.querySelector(".k2-btn-busy .k2-icon")!).animationName,
          };
        });
        expect(during.button).toEqual(before.button);
        expect(during.notice).toEqual(before.notice);
        expect(during.focused).toBe(true);
        expect(during.tab).toBe(0);
        expect(during.animation).toBe("none");
        // Playwright's click rightly refuses aria-disabled; a DOM click tests the shared Button guard too.
        await button.dispatchEvent("click");
        await page.keyboard.press("Space");
        expect(await page.getByText(`Retry calls: ${calls}`, { exact: true }).textContent()).toBe(`Retry calls: ${calls}`);
        await page.getByRole("button", { name: "Finish retry", exact: true }).dispatchEvent("click");
        await settled(page);
        expect(await button.getAttribute("aria-busy")).toBeNull();
        expect(await button.evaluate((element) => element === document.activeElement)).toBe(true);
        expect(await button.boundingBox()).toEqual(before.button);
        await page.keyboard.press("Enter");
        calls++;
        await page.getByText(`Retry calls: ${calls}`, { exact: true }).waitFor();
        await page.getByRole("button", { name: "Finish retry", exact: true }).dispatchEvent("click");
      }
      await page.getByRole("button", { name: "Retry with icon", exact: true }).click();
      for (const name of ["Reload delivery Delivery 1042", "Retry selected", "Load updates", "Retry icon only"]) {
        const button = page.getByRole("button", { name, exact: true });
        expect(await button.getAttribute("aria-busy")).toBe("true");
        expect(await button.getAttribute("disabled")).toBeNull();
        await button.dispatchEvent("click");
      }
      expect(await page.getByText(`Retry calls: ${calls + 1}`, { exact: true }).textContent()).toBe(`Retry calls: ${calls + 1}`);
    });
  }, 20_000);

for (const width of [1440, 390])
  test(`${width}: changing two Notice options never gives the focused deed to another option`, async () => {
    await withPage(width, async (page) => {
      const first = page.getByRole("button", { name: "First option", exact: true });
      const second = page.getByRole("button", { name: "Second option", exact: true });
      const notice = page.getByRole("note").filter({ hasText: "Choose an option." });
      await first.focus();
      // Change the data without moving focus to the controls that arrange it.
      await page.getByRole("button", { name: "Reverse options", exact: true }).dispatchEvent("click");
      await settled(page);
      expect(await notice.getByRole("button").allTextContents()).toEqual(["Second option", "First option"]);
      expect(await second.evaluate((element) => element === document.activeElement)).toBe(false);
      await first.click();
      await page.getByText("Chosen option: first", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Remove first option", exact: true }).dispatchEvent("click");
      await settled(page);
      expect(await notice.getByRole("button").allTextContents()).toEqual(["Second option"]);
      expect(await second.evaluate((element) => element === document.activeElement)).toBe(false);
      await second.click();
      await page.getByText("Chosen option: second", { exact: true }).waitFor();
    });
  }, 20_000);

for (const width of [1440, 390])
  test(`${width}: a Notice retry may remove its failure and return a new retry closure`, async () => {
    await withPage(width, async (page) => {
      const retry = page.getByRole("button", { name: "Retry recovery", exact: true });
      for (const tracked of [false, true]) {
        if (tracked) await page.getByRole("button", { name: "Use busy recovery", exact: true }).click();
        for (const attempt of [1, 2, 3]) {
          await retry.click();
          await page.getByText(`Completed recoveries: ${attempt}`, { exact: true }).waitFor();
        }
        await retry.waitFor({ state: "hidden" });
      }
    });
  }, 20_000);
