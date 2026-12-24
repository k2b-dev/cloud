import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Request } from "playwright";
import { launchBrowser } from "../../../../../../packages/ui/test/browser";
import { installInteractionProbe, interactionWindow, watchKey } from "./browser";

// The click's handler asks for /api and shows #done with the answer: a request that the action starts.
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    if (new URL(request.url).pathname === "/api") return Response.json({ ok: true });
    return new Response(
      `<html><body><button>Go</button><script>
        document.querySelector("button").addEventListener("click", async () => {
          await (await fetch("/api")).json();
          document.body.insertAdjacentHTML("beforeend", '<p id="done">done</p>');
        });
      </script></body></html>`,
      { headers: { "content-type": "text/html" } },
    );
  },
});
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
  server.stop(true);
});

/** The page's precise clock (`performance.timeOrigin` + its time) 50 ms behind the wall clock, as a drift can leave it. */
const skewPageClock = () => {
  const origin = performance.timeOrigin;
  Object.defineProperty(performance, "timeOrigin", { get: () => origin - 50 });
};

test("a request the action starts lies in the window although the page's precise clock runs behind the wall clock", async () => {
  const page = await browser.newPage();
  try {
    await page.addInitScript(skewPageClock);
    await page.addInitScript(installInteractionProbe, { key: watchKey });
    const started: Request[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api") started.push(request);
    });
    await page.goto(server.url.href);
    expect(
      await page.evaluate(() => window.__mailPerfArm?.({ id: "skew", action: "pointerdown", conditions: [{ selector: "#done" }] })),
    ).toBe(true);
    await page.click("button");
    const handle = await page.waitForFunction((key) => {
      const value = sessionStorage.getItem(key);
      return value !== null && JSON.parse(value).hitAt !== null ? value : false;
    }, watchKey);
    const state = JSON.parse(String(await handle.jsonValue()));
    const span = interactionWindow(state, null);
    // the page's own edges run 50 ms behind: a window from them would miss the request
    expect(span.to - state.hitAt).toBeGreaterThan(40);
    expect(started).toHaveLength(1);
    const startTime = started[0]!.timing().startTime;
    expect(startTime).toBeGreaterThanOrEqual(span.from);
    expect(startTime).toBeLessThanOrEqual(span.to);
  } finally {
    await page.close();
  }
});

test("an external action's window starts at the host's time on the wall clock", () => {
  expect(interactionWindow({ actionWallAt: null, hitWallAt: 2_000 }, { at: 1_000, wallOffset: 0.5 })).toEqual({ from: 1_000.5, to: 2_001 });
  expect(() => interactionWindow({ actionWallAt: null, hitWallAt: 2_000 }, null)).toThrow("no wall-clock time");
});
