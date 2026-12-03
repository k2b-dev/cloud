import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../ui/test/browser";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";

// "Später" and "Erinnere mich" of Mail's v2 reader: each opens a submenu of times (today at 17:00 while that is ahead,
// tomorrow at 8:00, the next week's Monday at 8:00) and "Datum und Uhrzeit …". A time goes through the same calls as
// before: the conversation's collaboration for "Später anzeigen", the person's reminder for "Erinnere mich". The
// fixture's clock is Friday, 10:00, in UTC, so the next week is "Montag".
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

type Sent = { method: string; path: string; body: Record<string, unknown> };

/** Opens the demo conversation and answers the collaboration and reminder calls as Mail's server does. */
const open = async (width = 1440, options: { clock?: boolean } = {}) => {
  const page = await browser.newPage({ viewport: { width, height: width < 768 ? 844 : 900 }, hasTouch: width < 768 });
  // Playwright's clock runs on as the real one until a test moves it forward (and with it every timer of the page)
  if (options.clock) await page.clock.install();
  const errors = pageErrors(page);
  const sent: Sent[] = [];
  await page.route(/\/conversations\/Demo01\/(collaboration|reminder)$/, async (route) => {
    const request = route.request();
    const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
    const path = new URL(request.url()).pathname;
    sent.push({ method: request.method(), path, body });
    const at = new Date(Date.parse(MAIL_V2_NOW)).toISOString();
    await route.fulfill({
      json: path.endsWith("/reminder")
        ? {
            id: "DemoReminder1",
            conversationId: "Demo01",
            userId: "user-mira",
            dueAt: body.dueAt,
            state: "pending",
            revision: 1,
            createdAt: at,
            updatedAt: at,
          }
        : { conversationId: "Demo01", assignees: [], workStatus: "waiting", snoozedUntil: body.snoozedUntil ?? null, revision: 2 },
    });
  });
  await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
  await page.goto(`${server.url}${MAIL_V2_PATH}?conversation=Demo01`);
  await page.waitForFunction(() => document.documentElement.dataset.mailV2Ready === "true", undefined, { timeout: 30_000 });
  return { page, errors, sent };
};

/** The reader's head (`RecordHead`), which scrolls away with the thread; its line repeats it unseen until then. */
const head = (page: Page) => page.locator('[data-k2-part="Pane"][data-detail] [data-k2-part="RecordHead"]');
/** "Später" stands in the reader's foot too, beside Antworten and Archivieren. */
const foot = (page: Page) => page.getByRole("toolbar", { name: "Antworten" });
/** The open menus, outermost first (a submenu is a menu of its own). */
const menus = (page: Page) => page.locator('[role="menu"]');
/** The calendar panel: a dialog beside its entry, not a menu. */
const panel = (page: Page) => page.getByRole("dialog", { name: "Datum und Uhrzeit …" });
/** Moves the page's clock to `at` (and on from there as the real one), without running its timers. */
const setPageNow = (page: Page, at: string) =>
  page.evaluate((ms) => {
    const start = performance.now();
    Date.now = () => ms + (performance.now() - start);
  }, Date.parse(at));
/** How many menus are open (a submenu is a menu of its own). */
const openMenus = (page: Page, count: number) =>
  page.waitForFunction((count) => document.querySelectorAll('[role="menu"]').length === count, count, { timeout: 5_000 });
/** The entries of the open menu at `level` (0 the outermost): their words, and the hint at their end. */
const entries = (page: Page, level: number) =>
  page
    .locator('[role="menu"]')
    .nth(level)
    .locator('[role="menuitem"]')
    .evaluateAll((items) =>
      items.map((item) =>
        [item.querySelector(".k2-mi-label")?.textContent, item.querySelector(".k2-mi-meta")?.textContent].filter(Boolean).join(" · "),
      ),
    );
/**
 * Waits until the menu's sheet rests: slid in all the way, its bottom on the bottom of the window, its top still for
 * five frames. A step changes the sheet's height and it glides to its new place; a tap while it moves scrolls the
 * sheet, which takes that for a swipe down and closes (seen on slow CI runners).
 */
const sheetAtRest = (page: Page) =>
  page.waitForFunction(
    () => {
      const state = window as unknown as { sheetTop?: number; sheetStill?: number };
      const sheet = document.querySelector<HTMLElement>('.k2-menu[data-presentation="sheet"]:not([data-nested])');
      const box = sheet?.getBoundingClientRect();
      const placed = !!box && sheet?.style.getPropertyValue("--drawer-progress") === "1" && Math.round(box.bottom) === window.innerHeight;
      state.sheetStill = placed && box?.top === state.sheetTop ? (state.sheetStill ?? 0) + 1 : 0;
      state.sheetTop = box?.top;
      return (state.sheetStill ?? 0) >= 5;
    },
    undefined,
    { polling: "raf", timeout: 5_000 },
  );
/** Waits until the fixture got `count` calls. */
const calls = async (sent: Sent[], count: number) => {
  for (let tries = 0; sent.length < count && tries < 100; tries += 1) await Bun.sleep(50);
  expect(sent.length).toBe(count);
};

describe("Mail v2: Später and Erinnere mich offer times", () => {
  test("Später anzeigen opens its times to the side; the keys walk in and out; a time snoozes the conversation", async () => {
    const { page, errors, sent } = await open();
    try {
      await head(page).getByRole("button", { name: "Später" }).click();
      await openMenus(page, 1);
      expect(await entries(page, 0)).toEqual(["Später anzeigen", "Erinnere mich"]);
      expect(await page.getByRole("menuitem", { name: "Später anzeigen" }).getAttribute("aria-haspopup")).toBe("menu");
      // The keys: the arrow right opens the times and enters them, the arrow left goes back to the entry.
      await page.getByRole("menuitem", { name: "Später anzeigen" }).focus();
      await page.keyboard.press("ArrowRight");
      await openMenus(page, 2);
      expect(await entries(page, 1)).toEqual([
        "Heute, 17:00",
        "Morgen, 8:00 · Sa., 28. Nov.",
        "Montag, 8:00 · 30. Nov.",
        "Datum und Uhrzeit …",
      ]);
      await page.keyboard.press("ArrowLeft");
      await openMenus(page, 1);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toContain("Später anzeigen");
      // A time chosen with the keys snoozes the conversation until then, through the same call as v1's form.
      await page.keyboard.press("ArrowRight");
      await openMenus(page, 2);
      await page.keyboard.press("ArrowDown");
      expect(await page.evaluate(() => document.activeElement?.textContent)).toContain("Morgen, 8:00");
      await page.keyboard.press("Enter");
      await openMenus(page, 0);
      await calls(sent, 1);
      expect(sent[0]).toMatchObject({ method: "PATCH", body: { snoozedUntil: "2026-11-28T08:00:00.000Z", expectedRevision: 1 } });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Datum und Uhrzeit … opens the calendar in the times' place; a past time is refused, a later one sets the reminder", async () => {
    const { page, errors, sent } = await open();
    try {
      await head(page).getByRole("button", { name: "Später" }).click();
      await page.getByRole("menuitem", { name: "Erinnere mich" }).hover();
      await page.getByRole("menuitem", { name: "Datum und Uhrzeit …" }).click();
      const calendar = page.locator('[data-k2-part="DatePicker"]');
      await calendar.waitFor();
      // in the place of the times, which give way: two layers, "Später" and the calendar beside it to the left
      expect(await menus(page).nth(1).isVisible()).toBe(false);
      const [later, beside] = await Promise.all([menus(page).nth(0), panel(page)].map((part) => part.boundingBox()));
      expect(!!later && !!beside && beside.x + beside.width <= later.x + 1).toBe(true);
      // the days before today cannot be picked (Friday, 27 November, in the fixture's UTC)
      expect(await calendar.locator('[data-value="2026-11-26"]').getAttribute("aria-disabled")).toBe("true");
      // today at 8:00 has passed: refused under the calendar, the menu stays
      await calendar.locator('[data-value="2026-11-27"]').click();
      await calendar.getByRole("button", { name: "Übernehmen" }).click();
      await calendar.getByRole("alert").getByText("Dieser Zeitpunkt ist schon vorbei.").waitFor();
      expect(sent).toEqual([]);
      // the digits of the time are the field's, not the menu's typeahead
      await calendar.locator('[data-value="2026-12-02"]').click();
      // the time is core's time input: typed digits fill the hour, then the minute
      const time = calendar.getByRole("group", { name: "Uhrzeit" });
      const hour = time.getByRole("spinbutton", { name: "Stunde" });
      const minute = time.getByRole("spinbutton", { name: "Minute" });
      await hour.focus();
      await page.keyboard.type("1430");
      expect([await hour.inputValue(), await minute.inputValue()]).toEqual(["14", "30"]);
      await minute.press("Enter");
      await openMenus(page, 0);
      await calls(sent, 1);
      expect(sent[0]).toMatchObject({ method: "PUT", body: { dueAt: "2026-12-02T14:30:00.000Z", expectedRevision: null } });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Review of #4157: the menu's keys must not reach into the calendar, and the calendar is a dialog, not a menu.
  test("the calendar is a dialog beside its entry: Tab stays in it, the arrows and Enter are its own, Escape goes back", async () => {
    const { page, errors, sent } = await open();
    try {
      await head(page).getByRole("button", { name: "Später" }).click();
      await page.getByRole("menuitem", { name: "Erinnere mich" }).focus();
      await page.keyboard.press("ArrowRight");
      await openMenus(page, 2);
      // the last of the times, "Datum und Uhrzeit …", says it opens a dialog
      await page.keyboard.press("End");
      const entry = page.getByRole("menuitem", { name: "Datum und Uhrzeit …" });
      expect(await entry.getAttribute("aria-haspopup")).toBe("dialog");
      await page.keyboard.press("ArrowRight");
      await panel(page).waitFor();
      // the focus moves into the calendar
      await page.waitForFunction(() => !!document.activeElement?.closest('[role="dialog"]'));
      // Tab walks the calendar and comes round again; the menus stay open
      for (let step = 0; step < 6; step += 1) await page.keyboard.press("Tab");
      await openMenus(page, 2);
      expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
      // the arrows move the caret in the time field, not the menu
      await panel(page).locator('[data-value="2026-12-02"]').click();
      const hour = panel(page).getByRole("group", { name: "Uhrzeit" }).getByRole("spinbutton", { name: "Stunde" });
      await hour.focus();
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowRight");
      expect(await panel(page).isVisible()).toBe(true);
      await openMenus(page, 2);
      // Escape closes only the calendar and returns to its entry
      await page.keyboard.press("Escape");
      await panel(page).waitFor({ state: "detached" });
      await openMenus(page, 2);
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Datum und Uhrzeit …");
      // Enter on "Übernehmen" applies the chosen day at 8:00
      await page.keyboard.press("ArrowRight");
      await panel(page).locator('[data-value="2026-12-02"]').click();
      await panel(page).getByRole("button", { name: "Übernehmen" }).focus();
      await page.keyboard.press("Enter");
      await openMenus(page, 0);
      await calls(sent, 1);
      expect(sent[0]).toMatchObject({ method: "PUT", body: { dueAt: "2026-12-02T08:00:00.000Z" } });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Space on Übernehmen applies too", async () => {
    const { page, errors, sent } = await open();
    try {
      await head(page).getByRole("button", { name: "Später" }).click();
      await page.getByRole("menuitem", { name: "Erinnere mich" }).hover();
      await page.getByRole("menuitem", { name: "Datum und Uhrzeit …" }).click();
      await panel(page).locator('[data-value="2026-12-03"]').click();
      await panel(page).getByRole("button", { name: "Übernehmen" }).focus();
      await page.keyboard.press(" ");
      await calls(sent, 1);
      expect(sent[0]).toMatchObject({ method: "PUT", body: { dueAt: "2026-12-03T08:00:00.000Z" } });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("an open calendar keeps its day, its typed time and the focus while the clock moves on", async () => {
    const { page, errors } = await open(1440, { clock: true });
    try {
      await head(page).getByRole("button", { name: "Später" }).click();
      await page.getByRole("menuitem", { name: "Erinnere mich" }).hover();
      await page.getByRole("menuitem", { name: "Datum und Uhrzeit …" }).click();
      await panel(page).locator('[data-value="2026-12-02"]').click();
      const time = panel(page).getByRole("group", { name: "Uhrzeit" });
      const hour = time.getByRole("spinbutton", { name: "Stunde" });
      const minute = time.getByRole("spinbutton", { name: "Minute" });
      await hour.focus();
      await page.keyboard.type("1430");
      const element = await minute.elementHandle();
      await page.clock.fastForward(125_000);
      await page.clock.fastForward(125_000);
      expect(await page.evaluate((input) => input?.isConnected, element)).toBe(true);
      expect([await hour.inputValue(), await minute.inputValue()]).toEqual(["14", "30"]);
      expect(await panel(page).locator('[data-value="2026-12-02"]').getAttribute("aria-selected")).toBe("true");
      expect(await page.evaluate((input) => document.activeElement === input, element)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the times are those of the moment the submenu opens, and a time that passed meanwhile is not sent", async () => {
    const { page, errors, sent } = await open();
    try {
      // opened after 17:00: today is no longer offered, though the page was loaded in the morning
      await setPageNow(page, "2026-11-27T17:00:05.000Z");
      await head(page).getByRole("button", { name: "Später" }).click();
      await page.getByRole("menuitem", { name: "Erinnere mich" }).hover();
      await openMenus(page, 2);
      expect(await entries(page, 1)).toEqual(["Morgen, 8:00 · Sa., 28. Nov.", "Montag, 8:00 · 30. Nov.", "Datum und Uhrzeit …"]);
      // Escape until no menu is open (one more would close the conversation)
      for (let step = 0; step < 2 && (await menus(page).count()) > 0; step += 1) await page.keyboard.press("Escape");
      await openMenus(page, 0);
      // opened just before 17:00 and chosen just after: nothing is sent, the person reads why
      await setPageNow(page, "2026-11-27T16:59:58.000Z");
      await head(page).getByRole("button", { name: "Später" }).click();
      await page.getByRole("menuitem", { name: "Erinnere mich" }).hover();
      await page.getByRole("menuitem", { name: "Heute, 17:00" }).waitFor();
      await setPageNow(page, "2026-11-27T17:00:05.000Z");
      await page.getByRole("menuitem", { name: "Heute, 17:00" }).click();
      await page.getByText("Dieser Zeitpunkt ist schon vorbei.").first().waitFor();
      await Bun.sleep(300);
      expect(sent).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Design check of #4157: what is set shows where it is changed. The entry names the time at its end in the app's
  // colour, the offered time that is it carries the tick, and the reminder's entries say that only you get it.
  // Review of #4157 (r2): with a time set, the offered times are one choice. Another time closes the menu and sends
  // it once; the ticked time closes the menu and sends nothing.
  test("with a reminder set, another offered time replaces it at once; the ticked one sends nothing", async () => {
    const { page, errors, sent } = await open();
    try {
      await head(page).getByRole("button", { name: "Später" }).click();
      await page.getByRole("menuitem", { name: "Erinnere mich" }).hover();
      await page.getByRole("menuitem", { name: /^Morgen, 8:00/ }).click();
      await openMenus(page, 0);
      await calls(sent, 1);
      // another time: the menu closes and the new time is sent once
      await head(page).getByRole("button", { name: "Später" }).click();
      await page.getByRole("menuitem", { name: /^Erinnerung ändern/ }).hover();
      const monday = page.getByRole("menuitemradio", { name: /^Montag, 8:00/ });
      expect(await page.getByRole("menuitemradio", { name: /^Morgen, 8:00/ }).getAttribute("aria-checked")).toBe("true");
      expect(await monday.getAttribute("aria-checked")).toBe("false");
      await monday.click();
      await openMenus(page, 0);
      await calls(sent, 2);
      expect(sent[1]).toMatchObject({ method: "PUT", body: { dueAt: "2026-11-30T08:00:00.000Z" } });
      // the ticked time: the menu closes, nothing is sent again
      await head(page).getByRole("button", { name: "Später" }).click();
      await page.getByRole("menuitem", { name: /^Erinnerung ändern/ }).hover();
      await page.getByRole("menuitemradio", { name: /^Montag, 8:00/ }).click();
      await openMenus(page, 0);
      await Bun.sleep(300);
      expect(sent.length).toBe(2);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test('a reminder that is set shows at its entry, its offered time carries the tick, under "only you"', async () => {
    const { page, errors, sent } = await open();
    try {
      await head(page).getByRole("button", { name: "Später" }).click();
      expect(await page.getByRole("group", { name: "Nur du bekommst die Erinnerung." }).count()).toBe(1);
      await page.getByRole("menuitem", { name: "Erinnere mich" }).hover();
      await page.getByRole("menuitem", { name: /^Morgen, 8:00/ }).click();
      await openMenus(page, 0);
      await calls(sent, 1);
      await head(page).getByRole("button", { name: "Später" }).click();
      const change = page.getByRole("menuitem", { name: /^Erinnerung ändern/ });
      const value = change.locator(".k2-mi-meta[data-set]");
      expect((await value.textContent())?.replace(/\u202f/g, " ")).toBe("Sa., 28. Nov., 8:00");
      await change.hover();
      expect(await page.getByRole("menuitemradio", { name: /^Morgen, 8:00/ }).getAttribute("aria-checked")).toBe("true");
      expect(await page.getByRole("menuitemradio", { name: /^Montag, 8:00/ }).getAttribute("aria-checked")).toBe("false");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("on the phone the calendar's sheet names its step and leads back to the times", async () => {
    const { page, errors } = await open(390);
    try {
      await foot(page).getByRole("button", { name: "Später" }).tap();
      await sheetAtRest(page);
      await page.getByRole("menuitem", { name: "Erinnere mich" }).tap();
      await page.getByRole("menuitem", { name: /^Montag, 8:00/ }).waitFor();
      await sheetAtRest(page);
      await page.getByRole("menuitem", { name: "Datum und Uhrzeit …" }).tap();
      await panel(page).waitFor();
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLElement>('.k2-pop[data-presentation="sheet"]')?.style.getPropertyValue("--drawer-progress") === "1",
      );
      const back = panel(page).getByRole("button", { name: "Datum und Uhrzeit …" });
      const box = await back.boundingBox();
      expect(box && box.height >= 44).toBe(true);
      await back.tap();
      await panel(page).waitFor({ state: "detached" });
      await sheetAtRest(page);
      expect(await page.getByRole("menuitem", { name: /^Montag, 8:00/ }).isVisible()).toBe(true);
      // the phone's head keeps "Später" as its symbol (RecordHead keeps every deed), with the same times
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await openMenus(page, 0);
      await head(page).getByRole("button", { name: "Später" }).tap();
      await sheetAtRest(page);
      expect(await page.getByRole("menuitem", { name: "Erinnere mich" }).isVisible()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Design review of #4157: the calendar starts at an offered time, so its month shows what matters and "Übernehmen"
  // works at once; its head leads back to the times on a wide screen too.
  test("the calendar starts at tomorrow's 8:00, ready to apply; its head leads back to the times", async () => {
    const { page, errors, sent } = await open();
    try {
      await head(page).getByRole("button", { name: "Später" }).click();
      await page.getByRole("menuitem", { name: "Erinnere mich" }).hover();
      await page.getByRole("menuitem", { name: "Datum und Uhrzeit …" }).click();
      await panel(page).waitFor();
      expect(await panel(page).locator('[data-value="2026-11-28"]').getAttribute("aria-selected")).toBe("true");
      // the time is core's time input: an hour and a minute
      const time = panel(page).getByRole("group", { name: "Uhrzeit" });
      expect([
        await time.getByRole("spinbutton", { name: "Stunde" }).inputValue(),
        await time.getByRole("spinbutton", { name: "Minute" }).inputValue(),
      ]).toEqual(["08", "00"]);
      // back: the calendar gives the place back to the times
      await panel(page).getByRole("button", { name: "Zurück zu Datum und Uhrzeit …" }).click();
      await panel(page).waitFor({ state: "detached" });
      expect(await menus(page).nth(1).isVisible()).toBe(true);
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Datum und Uhrzeit …");
      // again, and "Übernehmen" applies the offered time as it stands
      await page.keyboard.press("Enter");
      await panel(page).getByRole("button", { name: "Übernehmen" }).click();
      await openMenus(page, 0);
      await calls(sent, 1);
      expect(sent[0]).toMatchObject({ method: "PUT", body: { dueAt: "2026-11-28T08:00:00.000Z" } });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("on the phone the times are the sheet's next step, and one sets the reminder", async () => {
    const { page, errors, sent } = await open(390);
    try {
      await foot(page).getByRole("button", { name: "Später" }).tap();
      const sheet = page.locator('[role="menu"]:not([data-nested])');
      await sheet.waitFor();
      expect(await sheet.getAttribute("data-presentation")).toBe("sheet");
      await sheetAtRest(page);
      await page.getByRole("menuitem", { name: "Erinnere mich" }).tap();
      await page.getByRole("menuitem", { name: /^Montag, 8:00/ }).waitFor();
      await sheetAtRest(page);
      // the step stands on screen in the sheet's place; the entry it came from leads back
      const step = await page.locator('[role="menu"][data-nested]').boundingBox();
      expect(step && step.x >= 0 && step.x + step.width <= 390).toBe(true);
      expect(await page.getByRole("menuitem", { name: "Später anzeigen" }).isVisible()).toBe(false);
      expect(await entries(page, 1)).toEqual([
        "Heute, 17:00",
        "Morgen, 8:00 · Sa., 28. Nov.",
        "Montag, 8:00 · 30. Nov.",
        "Datum und Uhrzeit …",
      ]);
      // the calendar is a sheet of its own over the times, on screen, with days a finger can hit
      await page.getByRole("menuitem", { name: "Datum und Uhrzeit …" }).tap();
      const day = page.locator('[data-k2-part="DatePicker"] [data-value="2026-12-02"]');
      await day.waitFor();
      expect(await panel(page).getAttribute("data-presentation")).toBe("sheet");
      await page.waitForFunction(() => {
        const sheet = document.querySelector<HTMLElement>('.k2-pop[data-presentation="sheet"]');
        return sheet?.style.getPropertyValue("--drawer-progress") === "1";
      });
      const cell = await day.boundingBox();
      expect(cell && cell.x >= 0 && cell.x + cell.width <= 390 && cell.height >= 44).toBe(true);
      // Escape (Android's back) closes the calendar and leaves the times
      await page.keyboard.press("Escape");
      await day.waitFor({ state: "detached" });
      await sheetAtRest(page);
      await page.getByRole("menuitem", { name: /^Montag, 8:00/ }).tap();
      await openMenus(page, 0);
      await calls(sent, 1);
      expect(sent[0]).toMatchObject({ method: "PUT", body: { dueAt: "2026-11-30T08:00:00.000Z", expectedRevision: null } });
      // the reminder is set: the menu offers to change and remove it
      await foot(page).getByRole("button", { name: "Später" }).tap();
      await page.getByRole("menuitem", { name: "Erinnerung ändern" }).waitFor();
      await sheetAtRest(page);
      await page.getByRole("menuitem", { name: "Erinnerung entfernen" }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
});
