import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, waitInPage } from "../../ui/test/browser";
import { bundleV2Entry } from "../../ui/test/v2-bundle";
import type {} from "./mutation-bfcache.client";

let browser: Browser | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  // Playwright's WebKit patch hardcodes usesBackForwardCache=false on inspector
  // connection. Its cacheable control cannot restore either; no launch flag enables it.
  if (browserName === "webkit") return;
  const [client, cloudSsr] = await Promise.all([
    bundleV2Entry(resolve(import.meta.dir, "mutation-bfcache.client.tsx"), "dom"),
    readFile(resolve(import.meta.dir, "../../cloud/src/_internal/status-preserving-ssr.ts"), "utf8"),
  ]);
  // Copy Cloud's exact default document policy, without requiring its runtime services.
  expect(cloudSsr).toContain('document.headers.set("Cache-Control", "private, no-store")');
  server = Bun.serve({
    hostname: "0.0.0.0",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/client.js")
        return new Response(client, { headers: { "content-type": "text/javascript", "cache-control": "public, max-age=60" } });
      if (path === "/favicon.ico") return new Response(null, { status: 204, headers: { "cache-control": "public, max-age=60" } });
      return new Response(
        path === "/other"
          ? "<!doctype html><h1>Other</h1>"
          : '<!doctype html><div id="root"></div><script src="/client.js" defer></script>',
        { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" } },
      );
    },
  });
  // The headless shell itself disables bfcache. The full binary and removal of
  // Playwright's default flag are both needed to exercise a real persisted restore.
  browser = await launchBrowser({ channel: "chromium", ignoreDefaultArgs: ["--disable-back-forward-cache"] });
}, launchHookMs);

afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    server?.stop(true);
  }
});

test.skipIf(browserName === "webkit")(
  "a persisted Back restores an idle Button and enabled Cancel [WebKit skips: inspector disables bfcache]",
  async () => {
    if (!browser || !server) throw new Error("Browser setup did not run");
    const page = await browser.newPage();
    const errors = pageErrors(page);
    try {
      const response = await page.goto(`http://127.0.0.1:${server.port}/`);
      expect(response?.headers()["cache-control"]).toBe("private, no-store");
      await page.getByLabel("Name").fill("Retain this input");
      await page.getByRole("button", { name: "Leave", exact: true }).click();
      await page.waitForURL("**/other");
      await page.goBack({ waitUntil: "commit" });
      await waitInPage(page, "the same document came back from bfcache", () => window.__mutationBfcache?.persisted === true);
      // Assert synchronously first: on main this names the actual stuck state,
      // rather than timing out waiting for a never-settling mutation's promise.
      expect(await page.evaluate(() => window.__mutationBfcache.status())).toBe("aborted");
      await waitInPage(page, "the navigation mutation resolved aborted", () => window.__mutationBfcache.outcome === "aborted");
      expect(await page.getByRole("button", { name: "Leave", exact: true }).getAttribute("aria-busy")).toBeNull();
      expect(await page.getByRole("button", { name: "Cancel", exact: true }).isEnabled()).toBe(true);
      expect(await page.getByLabel("Name").inputValue()).toBe("Retain this input");
      expect(await page.evaluate(() => ({ aborts: window.__mutationBfcache.aborts, errors: window.__mutationBfcache.errors }))).toEqual({
        aborts: 1,
        errors: 0,
      });
      expect(await page.locator(".k2-toast").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);
