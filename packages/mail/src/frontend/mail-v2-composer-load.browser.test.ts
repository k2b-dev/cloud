import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../ui/test/browser";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";

// The composer and its editor (about 1 MB) load after the mailbox stands, not during its boot: in WebKit a fixed
// 200 ms timer used to parse them right while the page was mounting (#5632). Pointing at or focusing the resting reply
// loads them at once, and a conversation that opens with its reply draft loads them as before.
setSystemTime(new Date(MAIL_V2_NOW));
const { startMailV2Server, MAIL_V2_PATH } = await import("./mail-v2.browser-server");

/** Pins only the page's Date to the server's frozen instant, so SSR and hydration name the same day (timers run). */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

let server: Awaited<ReturnType<typeof startMailV2Server>>;
let browser: Browser;
beforeAll(async () => {
  server = await startMailV2Server({ now: () => Date.parse(MAIL_V2_NOW) });
  browser = await launchBrowser();
}, 180_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

/** The island chunk that holds the composer, found by its surface's class. */
const composerChunk = (url: string) => {
  const name = new URL(url).pathname.split("/").pop() ?? "";
  try {
    return readFileSync(join(server.islandDirectory, name), "utf8").includes("mail-composer-surface");
  } catch {
    return false;
  }
};

/** Opens the page and records, in the page's own clock, when it was ready and when each island chunk was asked for. */
const open = async (query: string, options: { holdIdle?: boolean } = {}) => {
  const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
  const errors = pageErrors(page);
  await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
  // a held idle time: only a gesture or the conversation's own draft may load the composer
  if (options.holdIdle) await page.addInitScript(() => Object.assign(window, { requestIdleCallback: () => 0 }));
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (document.documentElement.dataset.mailV2Ready !== "true") return;
      observer.disconnect();
      Object.assign(window, { __readyAt: performance.now() });
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-mail-v2-ready"] });
  });
  await page.goto(`${server.url}${MAIL_V2_PATH}${query}`);
  await waitForMailV2(page);
  return { page, errors };
};

/** When the composer's chunk was asked for, relative to ready (or to the navigation before it); null while it was not. */
const composerAsked = async (page: Page) => {
  const { readyAt, chunks } = await page.evaluate(() => ({
    readyAt: (window as unknown as { __readyAt?: number }).__readyAt,
    chunks: (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
      .filter((entry) => entry.name.includes("/_ssr/"))
      .map((entry) => ({ url: entry.name, start: entry.startTime })),
  }));
  const asked = chunks.filter((chunk) => composerChunk(chunk.url));
  // before ready: when it was asked for after the navigation began
  return asked.length ? Math.min(...asked.map((chunk) => chunk.start)) - (readyAt ?? 0) : null;
};

const waitForComposer = async (page: Page) => {
  for (let tries = 0; tries < 100; tries += 1) {
    const asked = await composerAsked(page);
    if (asked !== null) return asked;
    await page.waitForTimeout(50);
  }
  return null;
};

describe("Mail v2: the composer loads after the mailbox stands", () => {
  // The guard of #5632: a mounted mailbox whose fonts still load is not done drawing, and a fixed timer after mounting
  // (WebKit's former 200 ms) or an idle callback without the page's load would parse the composer right then.
  test("while the page's fonts still load, the mounted mailbox does not ask for the composer; it comes after them and idle time", async () => {
    let release = () => {};
    const released = new Promise<void>((done) => {
      release = done;
    });
    let heldFonts = 0;
    const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
    const errors = pageErrors(page);
    try {
      await page.route("**/*.woff2", async (route) => {
        heldFonts += 1;
        await released;
        await route.fallback();
      });
      await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
      // the island renders again over its server markup: a server element that leaves the document says it mounted
      await page.addInitScript(() => {
        document.addEventListener("DOMContentLoaded", () =>
          Object.assign(window, { __serverNode: document.querySelector("main solid-island *") }),
        );
      });
      await page.goto(`${server.url}${MAIL_V2_PATH}?conversation=Demo01`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => (window as unknown as { __serverNode?: Element }).__serverNode?.isConnected === false, undefined, {
        timeout: 30_000,
      });
      // a second after mounting: the former timer and an idle callback had both run by now
      await page.waitForTimeout(1000);
      expect(heldFonts).toBeGreaterThan(0);
      expect(await page.evaluate(() => document.fonts.status)).toBe("loading");
      expect(await composerAsked(page)).toBeNull();
      release();
      await waitForMailV2(page);
      expect(await waitForComposer(page)).not.toBeNull();
      expect(errors).toEqual([]);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test("pointing at the resting reply loads the composer's code at once, also while the browser is never idle", async () => {
    const { page, errors } = await open("?conversation=Demo01", { holdIdle: true });
    try {
      const resting = page.locator(".reply.resting");
      await resting.waitFor();
      await page.waitForTimeout(500);
      expect(await composerAsked(page)).toBeNull();
      await resting.hover();
      expect(await waitForComposer(page)).not.toBeNull();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("focusing the resting reply from the keyboard loads the composer's code at once", async () => {
    const { page, errors } = await open("?conversation=Demo01", { holdIdle: true });
    try {
      const resting = page.locator(".reply.resting");
      await resting.waitFor();
      await page.waitForTimeout(500);
      expect(await composerAsked(page)).toBeNull();
      await resting.locator("button").first().focus();
      expect(await waitForComposer(page)).not.toBeNull();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a conversation that opens with its reply draft loads the composer as before, without waiting for idle time", async () => {
    const { page } = await open("?conversation=Demo01&drafts=1", { holdIdle: true });
    try {
      await page.locator(".reply:not(.resting)").waitFor();
      expect(await waitForComposer(page)).not.toBeNull();
    } finally {
      await page.close();
    }
  }, 60_000);
});
