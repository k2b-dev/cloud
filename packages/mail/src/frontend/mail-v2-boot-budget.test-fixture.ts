// Explicit entry point: nightly runs this file; ordinary unit discovery excludes test fixtures.
import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import type { Browser } from "playwright";
import { browserName, launchBrowser } from "../../../ui/test/browser";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";
import { mailV2Page } from "./mail-v2-ready.test-fixture";

setSystemTime(new Date(MAIL_V2_NOW));
const { startMailV2Server, MAIL_V2_PATH } = await import("./mail-v2.browser-server");

const STATES = {
  empty: `${MAIL_V2_PATH}?folder=Inbox1&inbox=empty`,
  list: MAIL_V2_PATH,
  conversation: `${MAIL_V2_PATH}?conversation=Demo01`,
} as const;

/**
 * How long Mail v2 takes, from the start of the page to its ready mark, at the median of nine boots of the minified
 * islands a person's browser loads, at 1440 x 900. Each budget is the largest median of five runs of this file on the
 * test machine plus 15%, rounded up to 10 ms (#5605). The deterministic causes of a slow boot have their own tests in
 * `@k2b/ui`; this budget catches what no single test names.
 *
 * | Browser  | State        | Medians of the five runs (ms) | Budget |
 * | -------- | ------------ | ----------------------------- | ------ |
 * | chromium | empty        | 618, 563, 576, 572, 569       | 720    |
 * | chromium | list         | 676, 651, 639, 646, 625       | 780    |
 * | chromium | conversation | 712, 695, 659, 677, 666       | 820    |
 * | webkit   | empty        | 1656, 1618, 1626, 1664, 1698  | 1960   |
 * | webkit   | list         | 1832, 1790, 1843, 2095, 1949  | 2410   |
 * | webkit   | conversation | 1666, 1696, 1698, 1792, 1722  | 2070   |
 */
const BUDGETS: Record<string, Record<keyof typeof STATES, number>> = {
  chromium: { empty: 720, list: 780, conversation: 820 },
  webkit: { empty: 1960, list: 2410, conversation: 2070 },
};
const BOOTS = 9;

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 180_000);
afterAll(async () => {
  await browser?.close();
});

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

test("Mail v2 is ready within its boot budget in every state", async () => {
  const server = await startMailV2Server({ now: () => Date.parse(MAIL_V2_NOW), islands: "production" });
  try {
    const medians: Record<string, number> = {};
    for (const [state, path] of Object.entries(STATES)) {
      const boots: number[] = [];
      for (let boot = 0; boot < BOOTS; boot++) {
        const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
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
    expect(medians).toEqual(
      Object.fromEntries(
        Object.entries(medians).map(([state, ms]) => [state, Math.min(ms, BUDGETS[browserName]![state as keyof typeof STATES])]),
      ),
    );
  } finally {
    await server.stop();
  }
}, 600_000);
