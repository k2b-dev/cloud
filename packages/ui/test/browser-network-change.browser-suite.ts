import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser } from "./browser";

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

const origin = "http://page.test";
/** Serves a page with two stylesheets. `end` decides how the request for each one ends. */
const serve = async (page: Page, end: "network change" | "test" | "served") => {
  await page.route(`${origin}/**`, (route) => {
    const request = route.request();
    if (!request.url().endsWith(".css"))
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/more.css"><p>Start</p>',
      });
    if (end === "served") return route.fulfill({ contentType: "text/css", body: "p { color: rgb(1, 2, 3) }" });
    // No test can change the network of its machine, so the request reports what Chromium reports then.
    if (end === "network change") request.failure = () => ({ errorText: "net::ERR_NETWORK_CHANGED" });
    return route.abort();
  });
  await page.goto(`${origin}/`);
};
// settled: `goto` ended with the load event, so each stylesheet has arrived or failed.
const color = (page: Page) => page.locator("p").evaluate((element) => getComputedStyle(element).color);

test("a page that lost its stylesheet to a network change", async () => {
  const page = await browser.newPage();
  await serve(page, "network change");
  expect(await color(page)).toBe("rgb(1, 2, 3)");
});

test("a context that lost its stylesheet to a network change", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await serve(page, "network change");
  expect(await color(page)).toBe("rgb(1, 2, 3)");
});

test("a request that the test ends itself", async () => {
  const page = await browser.newPage();
  await serve(page, "test");
  expect(await color(page)).not.toBe("rgb(1, 2, 3)");
  await page.close();
});

test("a page after it", async () => {
  const page = await browser.newPage();
  await serve(page, "served");
  expect(await color(page)).toBe("rgb(1, 2, 3)");
  await page.close();
});
