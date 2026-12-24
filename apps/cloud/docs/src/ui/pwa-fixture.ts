import { afterAll, beforeAll, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launchBrowser, pageErrors } from "../../../../../packages/ui/test/browser";
import { buildUiAssets } from "../build-assets";

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
export type Page = Awaited<ReturnType<Browser["newPage"]>>;
export const origin = "https://preview.test/assets/";
export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
export function pwaFixture() {
  const generated = mkdtempSync(join(tmpdir(), "pwa-examples-"));
  const assets = resolve(import.meta.dir, "../../assets");

  let browser: Browser;

  beforeAll(async () => {
    await buildUiAssets(generated);
    browser = await launchBrowser();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    rmSync(generated, { recursive: true, force: true });
  });

  return async (
    scene: string,
    width: number,
    height: number,
    check: (page: Page) => Promise<void>,
    options: { hasTouch?: boolean } = {},
  ) => {
    const page = await browser.newPage({
      viewport: { width, height },
      hasTouch: options.hasTouch ?? true,
      reducedMotion: "reduce",
      colorScheme: width < 800 ? "dark" : "light",
    });
    const errors = pageErrors(page);
    const remote: string[] = [];
    page.setDefaultTimeout(7500);
    try {
      await page.route("**/*", (route) => {
        const url = route.request().url().split(/[?#]/)[0];
        // WebKit exposes the local QR decoder worker as a same-origin blob request.
        if (url.startsWith("blob:https://preview.test/")) return route.continue();
        if (!url.startsWith(origin)) {
          remote.push(url);
          return route.abort();
        }
        const built = url.startsWith(origin + "generated/");
        const root = built ? generated : assets;
        const path = resolve(root, url.slice((built ? origin + "generated/" : origin).length));
        return path.startsWith(root + "/") ? route.fulfill({ path }) : route.abort();
      });
      // The test device starts online even when the browser container has no network interface.
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
      });
      await page.goto(origin + "pwa/" + scene);
      await check(page);
      expect(remote).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  };
}
