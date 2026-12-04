import { afterAll, beforeAll, expect, test } from "bun:test";
import { browserName, browserTestConditions, launchBrowser, launchHookMs, pageErrors, waitInPage } from "../../../ui/test/browser";
import type {} from "../../test/query-bfcache.client";

let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  // Playwright's WebKit patch sets usesBackForwardCache=false on inspector connection;
  // even a cacheable control cannot restore, and no launch option enables it.
  if (browserName === "webkit") return;
  const build = await Bun.build({
    entrypoints: [new URL("../../test/query-bfcache.client.ts", import.meta.url).pathname],
    target: "browser",
    conditions: browserTestConditions,
  });
  if (!build.success) throw new AggregateError(build.logs, "Query fixture build failed");
  const client = await build.outputs[0]!.text();
  server = Bun.serve({
    hostname: "0.0.0.0",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/client.js")
        return new Response(client, { headers: { "content-type": "text/javascript", "cache-control": "public, max-age=60" } });
      if (path === "/favicon.ico") return new Response(null, { status: 204, headers: { "cache-control": "public, max-age=60" } });
      // Cloud's default page header: packages/cloud/src/_internal/status-preserving-ssr.ts.
      return new Response(
        path === "/other"
          ? "<!doctype html><h1>Other</h1>"
          : '<!doctype html><output></output><a href="/other">Leave</a><script src="/client.js" defer></script>',
        {
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" },
        },
      );
    },
  });
  // The headless shell and Playwright's default flag each disable bfcache.
  browser = await launchBrowser({ channel: "chromium", ignoreDefaultArgs: ["--disable-back-forward-cache"] });
}, launchHookMs);

afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    server?.stop(true);
  }
});

test.skipIf(browserName === "webkit")("a persisted Back restarts a running query [WebKit skips: inspector disables bfcache]", async () => {
  if (!browser || !server) throw new Error("Browser setup did not run");
  const page = await browser.newPage();
  const errors = pageErrors(page);
  try {
    const response = await page.goto(`http://127.0.0.1:${server.port}/`);
    expect(response?.headers()["cache-control"]).toBe("private, no-store");
    await waitInPage(page, "the first load is running", () => window.__queryBfcache?.loading === true && window.__queryBfcache.calls === 1);
    await page.getByRole("link", { name: "Leave" }).click();
    await page.waitForURL("**/other");
    await page.goBack({ waitUntil: "commit" });
    await waitInPage(page, "the same document came back from bfcache", () => window.__queryBfcache?.persisted === true);
    // On main this immediately names the stuck request instead of awaiting its never-settling promise.
    expect(await page.evaluate(() => window.__queryBfcache.calls)).toBe(2);
    await waitInPage(
      page,
      "the restarted load committed",
      () => window.__queryBfcache.data === "restored result" && !window.__queryBfcache.loading,
    );
    expect(await page.evaluate(() => window.__queryBfcache.aborted)).toBe(true);
    expect(await page.locator("output").textContent()).toBe("restored result");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
