import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors } from "../../../ui/test/browser";

// Every signed-in page registers the notification worker on load. On a computer the browser offers push, so the
// registration really takes place here, unlike on a phone, where Safari offers push only to the Home Screen app.
// Linux WebKit builds lose the page and load it again behind the test's back when it asks the push service for a
// subscription (#5626): the page then answers nothing, and the server sees one document load more.
let browser: Browser;
let served: ReturnType<typeof Bun.serve>;
let documents = 0;

beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "notifications.browser-fixture.ts")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
  });
  if (!build.success) throw new AggregateError(build.logs, "Notification fixture build failed");
  const script = await build.outputs[0]!.text();
  served = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/") {
        documents += 1;
        return new Response(
          '<!doctype html><html lang="en"><head><title>Page</title></head><body><script src="/fixture.js"></script></body></html>',
          {
            headers: { "content-type": "text/html; charset=utf-8" },
          },
        );
      }
      if (pathname === "/fixture.js") return new Response(script, { headers: { "content-type": "text/javascript" } });
      // The shape of Cloud's worker: it takes over at once and claims the open pages.
      if (pathname === "/service-worker.js")
        return new Response(
          'self.addEventListener("install", () => self.skipWaiting());\nself.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));\n',
          { headers: { "content-type": "application/javascript; charset=utf-8", "service-worker-allowed": "/" } },
        );
      return new Response("not found", { status: 404 });
    },
  });
  browser = await launchBrowser();
}, launchHookMs);

afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    await served?.stop(true);
  }
});

test("a page on a computer registers the notification worker and stays the one loaded page", async () => {
  documents = 0;
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = pageErrors(page);
  try {
    await page.goto(`http://127.0.0.1:${served.port}/`);
    await page.waitForFunction(() => document.documentElement.hasAttribute("data-state"), undefined, { timeout: 5000 });
    const state = JSON.parse((await page.evaluate(() => document.documentElement.getAttribute("data-state")))!);
    expect(state).toMatchObject({ supported: true, enabled: false });
    // The worker was really registered, so the browser could have asked the push service.
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration("/"))?.scope)).toBe(
      `http://127.0.0.1:${served.port}/`,
    );
    // A page lost after the registration stops answering; a timer in the page still runs and the document is the first.
    expect(await page.evaluate(() => new Promise<number>((done) => setTimeout(() => done(performance.now()), 500)))).toBeGreaterThan(0);
    expect(documents).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 20_000);
