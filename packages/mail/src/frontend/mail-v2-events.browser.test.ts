import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../ui/test/browser";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";

// Events of Mail's v2 pilot: the mailbox's feed in the list's place, one section per day, its filters in the status
// row (kind, person, "Betrifft mich", reset) over the same route as v1, older days on request, and the states. The
// fixture's events are in mail-shell.browser-fixture.tsx (`eventsFixture`).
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

const open = async (query: string) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = pageErrors(page);
  await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
  await page.goto(`${server.url}${MAIL_V2_PATH}${query}`);
  await page.waitForFunction(() => document.documentElement.dataset.mailV2Ready === "true", undefined, { timeout: 30_000 });
  return { page, errors };
};
const status = (page: Page) => page.locator('[data-k2-part="StatusRow"]');
const rows = (page: Page) => page.locator('[data-k2-part="List"] > [data-k2-part="Row"]');

describe("Mail v2 Events", () => {
  test("the feed stands in the list's place by day; the head is the mailbox's head, views and search as in every folder", async () => {
    const { page, errors } = await open("?view=events");
    try {
      expect(await status(page).textContent()).toContain("Ereignisse");
      expect(await status(page).locator('input[type="checkbox"]').count()).toBe(0);
      const head = page.locator('.k2-ws-main > [data-slot="head"]');
      expect(await head.locator('[data-k2-part="Tabs"]').count()).toBe(1);
      // the same head in every folder (m-mail-v2, mockup 05): the search leads on to conversations
      expect(await head.locator('input[type="search"]').count()).toBe(1);
      expect(await page.locator('[data-k2-part="Section"]').count()).toBeGreaterThanOrEqual(2);
      expect(await rows(page).filter({ hasText: "Antwort gesendet in Example request 1" }).count()).toBe(1);
      // nothing is filtered: no way back is offered
      expect(await status(page).getByRole("button", { name: "Zurücksetzen" }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a kind from the status row narrows the feed through the route, and Zurücksetzen widens it again", async () => {
    const { page, errors } = await open("?view=events");
    try {
      const all = await rows(page).count();
      await status(page).getByRole("button", { name: "Art" }).click();
      await page.getByRole("menuitemradio", { name: "Gesendet" }).click();
      await page.waitForURL((url) => url.searchParams.get("eventKind") === "sent");
      await page.waitForFunction((count) => document.querySelectorAll('[data-k2-part="List"] > [data-k2-part="Row"]').length < count, all);
      for (const text of await rows(page).allTextContents()) expect(text).toMatch(/gesendet/i);
      // the statement names what is set, without opening a menu
      await page.waitForFunction(() => document.querySelector('[data-k2-part="StatusRow"]')?.textContent?.includes("Gesendet"));
      await status(page).getByRole("button", { name: "Zurücksetzen" }).click();
      await page.waitForURL((url) => !url.searchParams.has("eventKind"));
      await page.waitForFunction(() => !document.querySelector('[data-k2-part="StatusRow"]')?.textContent?.includes("Gesendet"));
      expect(await status(page).textContent()).toContain("Ereignisse");
      await page.waitForFunction(
        (count) => document.querySelectorAll('[data-k2-part="List"] > [data-k2-part="Row"]').length === count,
        all,
      );
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("older days that fail to load say so in the feed, with Retry, and keep what is shown", async () => {
    const { page, errors } = await open("?view=events&events=more");
    try {
      let asked = 0;
      await page.route("**/api/mail/mailboxes/Box001/activity?**", async (route) => {
        asked += 1;
        await route.fulfill({ status: 503, json: { message: "Gerade nicht erreichbar" } });
      });
      const shown = await rows(page).count();
      await page.getByRole("button", { name: "Weitere laden" }).click();
      const notice = page.locator('[data-k2-part="Notice"][data-tone="bad"]');
      await notice.waitFor();
      expect(await notice.textContent()).toContain("Ältere Ereignisse konnten nicht geladen werden.");
      expect(await rows(page).count()).toBe(shown);
      const retried = page.waitForResponse((response) => response.url().includes("/activity"));
      await notice.getByRole("button", { name: "Erneut versuchen" }).click();
      await retried;
      await notice.waitFor();
      expect(asked).toBe(2);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("no events says what will stand here; a feed that cannot load offers Retry", async () => {
    const empty = await open("?view=events&events=empty");
    try {
      // the reader's empty place is an Empty too: the feed's is the one in the list's place
      await empty.page.locator('[data-k2-part="Empty"]', { hasText: "Noch keine Ereignisse" }).waitFor();
      expect(empty.errors).toEqual([]);
    } finally {
      await empty.page.close();
    }
    const failed = await open("?view=events&events=error");
    try {
      const state = failed.page.locator('[data-k2-part="Failed"]');
      expect(await state.textContent()).toContain("Ereignisse konnten nicht geladen werden.");
      expect(await state.getByRole("button").count()).toBe(1);
      expect(failed.errors).toEqual([]);
    } finally {
      await failed.page.close();
    }
  }, 60_000);

  // Review of #4597: the feed's clock ticks every minute and presents every event anew; the sections and rows stand by
  // their keys, so a focused event keeps its element and its focus over the tick.
  test("a focused event keeps the focus when the feed's clock ticks", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = pageErrors(page);
    try {
      await page.clock.install({ time: new Date(MAIL_V2_NOW) });
      await page.goto(`${server.url}${MAIL_V2_PATH}?view=events`);
      await page.waitForFunction(() => document.documentElement.dataset.mailV2Ready === "true", undefined, { timeout: 30_000 });
      const link = rows(page).nth(1).locator(".k2-row-open");
      await link.focus();
      await link.evaluate((element) => {
        element.dataset.focusedBefore = "";
      });
      await page.clock.runFor(61_000);
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      expect(
        await page.evaluate(() => document.activeElement instanceof HTMLElement && "focusedBefore" in document.activeElement.dataset),
      ).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Review of #4597: an event's link is named by more than the person, so one person's many events read apart.
  test("each event's link has a name of its own: the person and what happened", async () => {
    const { page, errors } = await open("?view=events");
    try {
      const names = await rows(page)
        .locator(".k2-row-open")
        .evaluateAll((links) =>
          links.map((link) =>
            (link.getAttribute("aria-labelledby") ?? "")
              .split(" ")
              .map((id) => document.getElementById(id)?.textContent ?? "")
              .join(" ")
              .trim(),
          ),
        );
      expect(names.length).toBeGreaterThan(2);
      expect(new Set(names).size).toBe(names.length);
      expect(names).toContain("Jonas Weber: Antwort gesendet in Example request 4");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
});
