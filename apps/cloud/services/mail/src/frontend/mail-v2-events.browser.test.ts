import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../packages/ui/test/browser";
import { MAIL_V2_NOW, pinPageClock } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";

// Events of Mail's v2 pilot: the mailbox's feed in the list's place, one section per day, its filters in the status
// row (kind, person, "Betrifft mich", reset) over the same route as v1, older days on request, and the states. The
// fixture's events are in mail-shell.browser-fixture.tsx (`eventsFixture`).
setSystemTime(new Date(MAIL_V2_NOW));
const { startMailV2Server, MAIL_V2_PATH } = await import("./mail-v2.browser-server");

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
  const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
  const errors = pageErrors(page);
  await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
  await page.goto(`${server.url}${MAIL_V2_PATH}${query}`);
  await waitForMailV2(page);
  return { page, errors };
};
const status = (page: Page) => page.locator('[data-k2-part="StatusRow"]');
const rows = (page: Page) => page.locator('[data-k2-part="Digest"] > [data-k2-part="Digest.Entry"]');

describe("Mail v2 Events", () => {
  test("the event feed keeps mailbox search without conversation tabs", async () => {
    const { page, errors } = await open("?view=events");
    try {
      expect(await status(page).textContent()).toContain("Ereignisse");
      expect(await status(page).locator('input[type="checkbox"]').count()).toBe(0);
      const head = page.locator('.k2-ws-main > [data-slot="head"]');
      expect(await head.locator('[data-k2-part="Tabs"]').count()).toBe(0);
      expect(await page.locator('.k2-ws-main input[type="search"]').count()).toBe(1);
      expect(await page.locator(".k2-digest > .k2-list-group").count()).toBeGreaterThanOrEqual(2);
      expect(await rows(page).filter({ hasText: "Antwort gesendet in Example request 1" }).count()).toBe(1);
      // nothing is filtered: no way back is offered
      expect(await status(page).getByRole("button", { name: "Zurücksetzen" }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the open conversation is archived from Events, where no row stands for it", async () => {
    const { page } = await open("?view=events&conversation=Demo01");
    try {
      await page.locator('[data-k2-part="Pane"][data-detail]').getByRole("button", { name: "Weitere Aktionen" }).first().click();
      const sent = page.waitForRequest("**/conversations/Demo01/actions");
      await page.getByRole("menuitem", { name: "Archivieren", exact: true }).click();
      expect((await sent).postData()).toContain("archive");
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
      await page.waitForFunction(
        (count) => document.querySelectorAll('[data-k2-part="Digest"] > [data-k2-part="Digest.Entry"]').length < count,
        all,
      );
      for (const text of await rows(page).allTextContents()) expect(text).toMatch(/gesendet/i);
      // the statement names what is set, without opening a menu
      await page.waitForFunction(() => document.querySelector('[data-k2-part="StatusRow"]')?.textContent?.includes("Gesendet"));
      await status(page).getByRole("button", { name: "Zurücksetzen" }).click();
      await page.waitForURL((url) => !url.searchParams.has("eventKind"));
      await page.waitForFunction(() => !document.querySelector('[data-k2-part="StatusRow"]')?.textContent?.includes("Gesendet"));
      expect(await status(page).textContent()).toContain("Ereignisse");
      await page.waitForFunction(
        (count) => document.querySelectorAll('[data-k2-part="Digest"] > [data-k2-part="Digest.Entry"]').length === count,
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
      await empty.page
        .locator('[data-k2-part="Empty"]', { hasText: "Sobald jemand zuweist, sendet oder erledigt, steht es hier." })
        .waitFor();
      expect(empty.errors).toEqual([]);
    } finally {
      await empty.page.close();
    }
    const failed = await open("?view=events&events=error");
    try {
      const state = failed.page.locator('[data-k2-part="Failed"]');
      await state.getByText("Die Ereignisse konnten nicht geladen werden. Erneut versuchen", { exact: true }).waitFor();
      expect(await state.getByRole("heading").count()).toBe(0);
      expect(await state.getByRole("button").count()).toBe(1);
      expect(failed.errors).toEqual([]);
    } finally {
      await failed.page.close();
    }
  }, 60_000);

  test("a chosen filter is shown as set while its feed loads, also a second one, the way back and a failed load", async () => {
    const { page, errors } = await open("?folder=Inbox1");
    try {
      await page.locator('.k2-ws-main > [data-slot="head"]').getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: /^Ereignisse/ }).click();
      await status(page).getByRole("button", { name: "Art" }).waitFor();
      // every load of a feed waits until the test answers it
      const held: ((fail: boolean) => Promise<void>)[] = [];
      const asked: string[] = [];
      await page.route(/\/workspace-(route|list)\?/, async (route) => {
        asked.push(new URL(route.request().url()).searchParams.get("href") ?? "");
        const fail = await new Promise<boolean>((resolve) => held.push(async (failed) => resolve(failed)));
        // a load that a newer one replaced is already cancelled
        await (fail ? route.fulfill({ status: 503, json: {} }) : route.fallback()).catch(() => undefined);
      });
      const answer = async (fail = false) => Promise.all(held.splice(0).map((release) => release(fail)));
      const concernsMe = status(page).getByRole("button", { name: "Betrifft mich" });
      const set = async (pressed: boolean) =>
        page.waitForFunction(
          (wanted) => document.querySelector('[data-k2-part="StatusRow"] [aria-pressed]')?.getAttribute("aria-pressed") === wanted,
          String(pressed),
        );
      const loading = status(page).getByText("Wird geladen");
      const loads = async (count: number) => {
        while (asked.length < count) await Bun.sleep(20);
      };

      await concernsMe.click();
      await loads(1);
      await loading.waitFor();
      await set(true);

      // another filter while the first loads keeps the first
      await status(page).getByRole("button", { name: "Art" }).click();
      await page.getByRole("menuitemradio", { name: "Gesendet" }).click();
      await loads(2);
      await set(true);
      await status(page).getByRole("button", { name: "Art: Gesendet" }).waitFor();
      expect(asked[1]).toContain("eventMine=1");
      expect(asked[1]).toContain("eventKind=sent");

      // the way back leaves the feed, and the way forward shows it as it was, without the filter that never loaded
      await page.goBack();
      await page.waitForURL((url) => url.searchParams.get("folder") === "Inbox1");
      await loads(3);
      await answer();
      await page.locator('[data-k2-part="VirtualList"]').waitFor();
      await page.goForward();
      await page.waitForURL((url) => url.searchParams.get("view") === "events");
      await loads(4);
      await answer();
      await set(false);
      await status(page).getByRole("button", { name: "Art", exact: true }).waitFor();

      // a load that fails leaves the feed and its filter as they were, with a way to try again
      await concernsMe.click();
      await set(true);
      while (held.length === 0) await Bun.sleep(20);
      await answer(true);
      const notice = page.locator("[data-k2b-toast-container] .k2b-toast");
      await notice.getByRole("button", { name: "Erneut versuchen" }).waitFor();
      await set(false);

      // switching it off again while it loads is shown at once, too
      await concernsMe.click();
      await set(true);
      await concernsMe.click();
      await set(false);
      while (held.length === 0) await Bun.sleep(20);
      await answer();
      await loading.waitFor({ state: "hidden" });
      await set(false);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Review of #4597: the feed's clock ticks every minute and presents every event anew; the sections and rows stand by
  // their keys, so a focused event keeps its element and its focus over the tick.
  test("a focused event keeps the focus when the feed's clock ticks", async () => {
    const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
    const errors = pageErrors(page);
    try {
      // The simulated minute must start after hydration, even if the build takes a while.
      await page.clock.install({ time: new Date(Date.parse(MAIL_V2_NOW) - 60_000) });
      await page.clock.pauseAt(new Date(MAIL_V2_NOW));
      await page.goto(`${server.url}${MAIL_V2_PATH}?view=events`);
      await waitForMailV2(page);
      await page.clock.resume();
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
  test("each event's link has a name of its own: what happened, with its subject", async () => {
    const { page, errors } = await open("?view=events");
    try {
      const names = await rows(page)
        .locator(".k2-row-open")
        .evaluateAll((links) => links.map((link) => link.textContent?.trim()));
      expect(names.length).toBeGreaterThan(2);
      expect(new Set(names).size).toBe(names.length);
      expect(names).toContain("Antwort gesendet in Example request 4");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
});
