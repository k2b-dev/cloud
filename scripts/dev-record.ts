#!/usr/bin/env bun
/**
 * dev:record — open a page of the running development Cloud in Chromium and keep what happened: a video and a
 * picture at the end, light mode. A steps file does what a person would do; see .agents/skills/verify-cloud.
 */
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Page } from "playwright";
import { devOrigin, devSession } from "./dev-session";

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: {
    steps: { type: "string" },
    out: { type: "string" },
    width: { type: "string", default: "1440" },
    "read-only": { type: "boolean", default: false },
    "signed-out": { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});
const [path] = positionals;
if (values.help || !path) {
  console.log(`Usage: bun run dev:record <path> [options]

  --steps <file>   module whose default export does the steps: async (page) => {}. It throws when the proof fails
  --width <px>     viewport width, 1440 (default) or for a phone 390
  --out <dir>      where the video and picture go (default .local/verify/<path>-<width>)
  --read-only      let the page only read: every request but GET, HEAD and OPTIONS and every message the page sends
                   over a WebSocket is dropped
  --signed-out     start without a session (the default is the development administrator)

On failure it prints the page's accessibility tree, which names what the next step can click.`);
  process.exit(values.help ? 0 : 1);
}

const baseUrl = devOrigin();
const width = Number(values.width);
const name = `${path.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "") || "home"}-${width}`;
const out = resolve(values.out ?? `.local/verify/${name}`);
await mkdir(out, { recursive: true });
const viewport = { width, height: width < 600 ? 844 : 900 };
const steps = values.steps ? ((await import(resolve(values.steps))).default as (page: Page) => Promise<void>) : undefined;

const browser = await chromium.launch();
const context = await browser.newContext({
  baseURL: baseUrl,
  viewport,
  colorScheme: "light",
  locale: "en",
  timezoneId: "UTC",
  // A service worker would answer requests that --read-only never sees.
  serviceWorkers: "block",
  recordVideo: { dir: out, size: viewport },
});
// Cloud reloads a page once when it learns a new time zone; that reload would interrupt the steps.
await context.addCookies([{ name: "cloud.timezone", value: "UTC", url: baseUrl, sameSite: "Lax" }]);
if (!values["signed-out"]) {
  const { cookie } = await devSession();
  await context.addCookies([{ name: "session_token", value: cookie, url: baseUrl, httpOnly: true, sameSite: "Lax" }]);
}

let dropped = 0;
if (values["read-only"]) {
  await context.route("**/*", (route) => {
    if (["GET", "HEAD", "OPTIONS"].includes(route.request().method())) return route.fallback();
    dropped++;
    return route.abort();
  });
  // The editors save over WebSocket. What the server sends still arrives.
  await context.routeWebSocket(/.*/, (socket) => {
    socket.connectToServer();
    socket.onMessage(() => {
      dropped++;
    });
  });
}

const page = await context.newPage();
page.setDefaultTimeout(20_000);
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(`page error: ${error.message}`));
page.on("response", (response) => {
  if (response.status() >= 500) errors.push(`HTTP ${response.status()}: ${response.url()}`);
});

let failed = false;
try {
  await page.goto(path, { waitUntil: "load" });
  // Islands render over the server's markup. What a step fills in before that would be lost.
  await page.waitForFunction(() => {
    const registry = (globalThis as Record<symbol, { mounted?: WeakMap<Element, unknown> } | undefined>)[Symbol.for("@k2b/ssr/islands")];
    return [...document.querySelectorAll("solid-island, solid-client")].every((island) => registry?.mounted?.has(island));
  });
  await steps?.(page);
  await page.waitForTimeout(1_000);
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.message : error);
  console.error(
    await page
      .locator("body")
      .ariaSnapshot({ timeout: 5_000 })
      .catch(() => "no page content"),
  );
}
await page.screenshot({ path: `${out}/page.png` });
const video = page.video();
await context.close();
await video?.saveAs(`${out}/video.webm`);
await video?.delete();
await browser.close();

if (errors.length) console.error(errors.join("\n"));
if (dropped) console.log(`Read-only: dropped ${dropped} requests and messages.`);
console.log(`${failed || errors.length ? "✗" : "✓"} ${out}/page.png and video.webm`);
process.exit(failed || errors.length ? 1 : 0);
