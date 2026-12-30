import { afterAll, beforeAll } from "bun:test";
import type { Browser } from "playwright";
import { launchBrowser } from "../../test/browser";
import { testIslandRecipes } from "../../test/v2-islands.browser-suite";

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

testIslandRecipes(390, () => browser);
