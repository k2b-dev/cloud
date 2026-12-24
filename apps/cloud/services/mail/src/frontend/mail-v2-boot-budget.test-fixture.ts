// Explicit entry point: nightly runs this file; ordinary unit discovery excludes test fixtures.
import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import type { Browser } from "playwright";
import { browserName, launchBrowser } from "../../../../../../packages/ui/test/browser";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";
import { mailV2Page } from "./mail-v2-ready.test-fixture";

setSystemTime(new Date(MAIL_V2_NOW));
const { startMailV2Server, MAIL_V2_PATH } = await import("./mail-v2.browser-server");

const STATES = {
  empty: `${MAIL_V2_PATH}?folder=Inbox1&inbox=empty`,
  list: MAIL_V2_PATH,
  conversation: `${MAIL_V2_PATH}?conversation=Demo01`,
} as const;
const BOOTS = 9;

/**
 * How long Mail v2 takes, from the start of the page to its ready mark, at the median of nine boots of the minified
 * islands a person's browser loads, at 1440 x 900 (#5605). For now this only measures and reports: the budget comes
 * from at least five nightly runs on the CI runner (their largest median times 1.1, with the date, commit, browser
 * version and runner). The deterministic causes of a slow boot have their own tests in `@k2b/ui`.
 */
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 180_000);
afterAll(async () => {
  await browser?.close();
});

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

/**
 * Pins only the page's Date to the server's frozen instant, so the server and the page count on the same day (#5605).
 * A fake clock would stop `performance.now()`, which this measures with, and the timers.
 */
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

test("Mail v2 boots in every state, measured", async () => {
  const server = await startMailV2Server({ now: () => Date.parse(MAIL_V2_NOW), islands: "production" });
  try {
    const medians: Record<string, number> = {};
    for (const [state, path] of Object.entries(STATES)) {
      const boots: number[] = [];
      for (let boot = 0; boot < BOOTS; boot++) {
        const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
        // the server renders on the fixture's day; the page counts on the same day, or a mark the server drew goes away
        await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
        // the moment the page marks itself ready, on the page's own clock from its start
        await page.addInitScript(() => {
          new MutationObserver((_, observer) => {
            if (document.documentElement.dataset.mailV2Ready !== "true") return;
            observer.disconnect();
            Object.assign(window, { __mailV2Ready: performance.now() });
          }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-mail-v2-ready"] });
        });
        await page.goto(`${server.url}${path}`);
        const ready = await page.waitForFunction(() => (window as { __mailV2Ready?: number }).__mailV2Ready, undefined, {
          timeout: 30_000,
        });
        boots.push(Number(await ready.jsonValue()));
        await page.close();
      }
      medians[state] = Math.round(median(boots));
      console.info(`[${browserName}] ${state}: median ${medians[state]} ms of ${boots.map(Math.round).join(", ")}`);
    }
    // one line to collect the budget from: the runner, the browser and the commit with the medians
    console.info(
      `mail-v2-boot ${JSON.stringify({
        // the real day: Date stands on the fixture's day here
        date: new Date(performance.timeOrigin + performance.now()).toISOString(),
        commit: process.env.GITHUB_SHA ?? "local",
        runner: process.env.RUNNER_NAME ?? "local",
        browser: `${browserName} ${browser.version()}`,
        medians,
      })}`,
    );
    // a measurement, not a budget: each boot took time, and less than the wait for it allows
    expect(Object.values(medians).filter((ms) => ms > 0 && ms < 30_000)).toHaveLength(Object.keys(STATES).length);
  } finally {
    await server.stop();
  }
}, 600_000);
