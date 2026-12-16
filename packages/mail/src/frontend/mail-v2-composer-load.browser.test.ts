import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../ui/test/browser";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";

// The composer and its editor (about 1 MB) load after the mailbox stands, not during its boot: in WebKit a fixed
// 200 ms timer used to parse them right while the page was mounting (#5632). Opening a writable conversation
// needs the editor immediately, including when there is no draft yet.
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

/**
 * Counts the requests for the composer's chunk as they start (not as their answers arrive), so a request that starts
 * too early counts at once, also when its answer is slow.
 */
const watchComposer = (page: Page) => {
  let started = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/_ssr/") && composerChunk(request.url())) started += 1;
  });
  return () => started;
};

/** Waits until the composer's chunk was asked for; false when it was not within five seconds. */
const composerComes = async (page: Page, started: () => number) => {
  for (let tries = 0; tries < 100 && started() === 0; tries += 1) await page.waitForTimeout(50);
  return started() > 0;
};

/** Opens the page with a recorder of the composer's requests. */
const open = async (query: string, options: { holdIdle?: boolean } = {}) => {
  const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
  const errors = pageErrors(page);
  const started = watchComposer(page);
  await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
  // a held idle time: only an editor that is in use should load
  if (options.holdIdle) await page.addInitScript(() => Object.assign(window, { requestIdleCallback: () => 0 }));
  await page.goto(`${server.url}${MAIL_V2_PATH}${query}`);
  await waitForMailV2(page);
  return { page, errors, started };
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
    const started = watchComposer(page);
    try {
      // the composer's answer comes late: a request that starts too early must count, not only one that finished
      await page.route(
        (url) => url.pathname.startsWith("/_ssr/") && composerChunk(url.href),
        async (route) => {
          // fixed wait: the slow answer is the point; a request that started early must count before it ends
          await Bun.sleep(2000);
          await route.fallback();
        },
      );
      await page.route("**/*.woff2", async (route) => {
        // Holding every font can starve the browser of connections for island modules.
        if (heldFonts) return route.fallback();
        heldFonts += 1;
        await released;
        await route.fallback();
      });
      await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
      // Module evaluation mounts the islands. WebKit can finish it before DOMContentLoaded.
      await page.goto(`${server.url}${MAIL_V2_PATH}`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(
        () => {
          const { mailV2Boot, mailV2Error } = document.documentElement.dataset;
          if (mailV2Error) throw new Error(mailV2Error);
          return mailV2Boot === "fonts";
        },
        undefined,
        { polling: 50 },
      );
      // a second after mounting: the former timer and an idle callback had both run by now
      await page.waitForTimeout(1000);
      expect(heldFonts).toBeGreaterThan(0);
      expect(await page.evaluate(() => document.fonts.status)).toBe("loading");
      expect(started()).toBe(0);
      release();
      await waitForMailV2(page);
      expect(await composerComes(page, started)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test("a writable conversation loads its empty editor without waiting for idle time", async () => {
    const { page, errors, started } = await open("?conversation=Demo01", { holdIdle: true });
    try {
      await page.locator('.reply [contenteditable="true"]').first().waitFor();
      expect(started()).toBeGreaterThan(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);

  test("reading a conversation without write permission does not mount or load the editor", async () => {
    const { page, errors, started } = await open("?conversation=Demo01&reader=1", { holdIdle: true });
    try {
      await page.locator(".thread article").first().waitFor();
      expect(await page.locator("[data-mail-reply-box-frame]").count()).toBe(0);
      expect(started()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);

  test("a conversation that opens with its reply draft loads the composer as before, without waiting for idle time", async () => {
    const { page, started } = await open("?conversation=Demo01&drafts=1", { holdIdle: true });
    try {
      await page.locator(".reply [data-mail-reply-box-frame]").waitFor();
      expect(await composerComes(page, started)).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);
});
