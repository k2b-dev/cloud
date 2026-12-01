import { expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import type { CalendarEvent } from "./Calendar";

/** Controllable requests let both existing calendar fixtures exercise the same public loader lifecycle. */
export const overflowFixture = `
const overflowOptions = window.overflowOptions ?? {};
// The grid receives a prefix of this full day; the loader returns the same objects.
const dayTitles = ["Lagerbesprechung", "Lieferung abstimmen", "Rückruf Steuerbüro", "Versandfreigabe", "Wareneingang prüfen", "Bestand abgleichen", "Angebot besprechen", "Fotos freigeben", "Abholung planen", "Rechnung prüfen", "Transport buchen", "Werkstatt abstimmen", "Kundenrückfrage", "Liefertermin bestätigen", "Auftrag abschließen", "Tagesabschluss"];
const dayTime = (minute) => "2026-11-05T" + String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(minute % 60).padStart(2, "0") + ":00+01:00";
const overflowDayEvents = [
  { id: "all-day", title: "Messevorbereitung", start: "2026-11-03", end: "2026-11-07", allDay: true, color: "emerald", data: { overflowId: "all-day" } },
  ...dayTitles.map((title, index) => {
    const start = index < 2 ? (8 + index) * 60 : 10 * 60 + (index - 2) * 30;
    return { id: "event-" + index, title, start: dayTime(start), end: dayTime(start + (index < 2 ? 60 : 120)), color: index % 2 ? "amber" : "blue", href: "#event-" + index, data: { overflowId: "event-" + index } };
  }),
];
const overflowDaySnapshot = overflowDayEvents.slice(0, 10);
const overflowDayOmitted = { "2026-11-05": overflowDayEvents.length - overflowDaySnapshot.length };
const requests = [];
window.calendarOverflowFixture = {
  dayEvents: overflowDayEvents, snapshotEvents: overflowDaySnapshot, omittedByDay: overflowDayOmitted,
  resolveDay: (index) => requests[index].resolve(overflowDayEvents),
  limits: { month: MONTH_MAX_LANES, time: CALENDAR_TIME_MAX_LANES },
  emptySnapshot: planCalendarSnapshot({ view: "month", date: "2026-11-05", events: [], timeZone: "UTC" }),
  calls: () => requests.map(({ key, signal }) => ({ key, aborted: signal.aborted })),
  resolve: (index, events) => requests[index].resolve(events),
  reject: (index) => requests[index].reject(new Error("Offline")),
  loadDay: (key, signal) => new Promise((resolve, reject) => requests.push({ key, signal, resolve, reject })),
};
`;

declare global {
  interface Window {
    calendarOverflowFixture: {
      dayEvents: CalendarEvent[];
      snapshotEvents: CalendarEvent[];
      omittedByDay: Record<string, number>;
      resolveDay: (index: number) => void;
      limits: { month: number; time: number };
      emptySnapshot: { shownIds: string[]; omittedByDay: Record<string, number> };
      calls: () => { key: string; aborted: boolean }[];
      resolve: (index: number, events: CalendarEvent[]) => void;
      reject: (index: number) => void;
      refreshSnapshot: (title: string) => void;
    };
  }
}

/** Review images and browser tests prove the same full day, including the grid's visible prefix. */
export const assertLoadedOverflowDay = async (page: Page) => {
  const found = await page.evaluate(() => {
    const details = (element: Element) => ({
      id: element.getAttribute("data-overflow-id"),
      title: element.querySelector(".k2b-calendar-event__title")?.textContent,
      time: element.querySelector(".k2b-calendar-event__time")?.textContent ?? "",
    });
    const events = window.calendarOverflowFixture.dayEvents;
    return {
      expected: events.map((event) => ({
        id: event.id,
        title: event.title,
        time: event.allDay
          ? ""
          : new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" }).format(
              new Date(String(event.start)),
            ),
      })),
      loaded: [...document.querySelectorAll(".k2b-calendar-popover:popover-open [data-calendar-event]")].map(details),
      drawn: [...document.querySelectorAll<HTMLElement>('[data-calendar-day-key="2026-11-05"] [data-overflow-id]')]
        .filter((event) => event.getClientRects().length > 0)
        .map(details),
      omitted: window.calendarOverflowFixture.omittedByDay["2026-11-05"],
      supplied: window.calendarOverflowFixture.snapshotEvents.length,
      overflowCount: Number(
        document
          .querySelector<HTMLElement>('[data-calendar-day-key="2026-11-05"] .k2b-calendar-month__more')
          ?.innerText.match(/\+(\d+)/)?.[1],
      ),
    };
  });
  expect(found.loaded).toHaveLength(17);
  expect(found.loaded).toEqual(found.expected);
  expect(found.omitted).toBe(17 - found.supplied);
  expect(found.drawn).toEqual(found.expected.slice(1, 3));
  expect(found.overflowCount).toBe(17 - found.drawn.length - 1);
};

export const testCalendarOverflow = (options: { browser: () => Browser; css: string; script: string; view: "month" | "week" | "day" }) => {
  const { view } = options;
  const month = view === "month";
  const trigger = (page: Page) =>
    page
      .locator(
        month ? '[data-calendar-day-key="2026-11-05"] .k2b-calendar-month__more:visible' : ".k2b-calendar-more:not([data-day-overflow])",
      )
      .first();
  const dialog = (page: Page) => page.locator(".k2b-calendar-popover:popover-open");
  const open = async (
    load: boolean,
    omittedByDay?: Record<string, number>,
    continuous = false,
    legacy = false,
    width = 1440,
    locale = "en",
    dir = "ltr",
  ) => {
    const page = await options
      .browser()
      .newPage({ viewport: { width, height: 900 }, timezoneId: "Europe/Berlin", reducedMotion: "reduce" });
    page.setDefaultTimeout(4000);
    await page.clock.install({ time: new Date("2026-11-05T07:50:00+01:00") });
    await page.setContent(
      `<!doctype html><html lang="${locale}" dir="${dir}"><head><style>${options.css}</style><style>body{margin:0}#host{height:100vh;display:flex;flex-direction:column}#host>*{flex:1}</style></head><body class="k2b-ui"><div id="host"></div><script>window.fixtureOptions=${JSON.stringify({ view })};window.overflowOptions=${JSON.stringify({ load, omittedByDay, continuous, legacy, fullDay: load })};</script><script>${options.script}</script></body></html>`,
    );
    await (legacy ? page.locator('[data-day-overflow="2026-11-05"]') : trigger(page)).waitFor();
    return page;
  };
  const calls = (page: Page, count: number) =>
    page.waitForFunction((count) => window.calendarOverflowFixture.calls().length === count, count);

  if (month)
    test("month: refreshing events keeps the open day's pending request and loaded list", async () => {
      const page = await open(true);
      try {
        await trigger(page).click();
        await calls(page, 1);
        await page.evaluate(() => window.calendarOverflowFixture.refreshSnapshot("Snapshot refreshed while pending"));
        await page
          .locator('[data-calendar-day-key="2026-11-05"]')
          .getByText("Snapshot refreshed while pending", { exact: true })
          .waitFor();
        expect(await page.evaluate(() => window.calendarOverflowFixture.calls())).toEqual([{ key: "2026-11-05", aborted: false }]);
        await page.evaluate(() => window.calendarOverflowFixture.resolveDay(0));
        await dialog(page).getByText("Lagerbesprechung", { exact: true }).waitFor();
        await page.evaluate(() => window.calendarOverflowFixture.refreshSnapshot("Snapshot refreshed after loading"));
        await page
          .locator('[data-calendar-day-key="2026-11-05"]')
          .getByText("Snapshot refreshed after loading", { exact: true })
          .waitFor();
        expect(await dialog(page).locator("[data-calendar-event]").count()).toBe(17);
        expect(await dialog(page).getByText("Lagerbesprechung", { exact: true }).count()).toBe(1);
        expect(await page.evaluate(() => window.calendarOverflowFixture.calls())).toEqual([{ key: "2026-11-05", aborted: false }]);
      } finally {
        await page.close();
      }
    });

  test(`${view}: without a loader, +N keeps its supplied list and makes no requests`, async () => {
    const page = await open(false);
    try {
      expect(await page.evaluate(() => window.calendarOverflowFixture.limits)).toEqual({ month: 16, time: 2 });
      expect(await page.evaluate(() => window.calendarOverflowFixture.emptySnapshot)).toEqual({ shownIds: [], omittedByDay: {} });
      const count = Number((await trigger(page).textContent())?.match(/\+(\d+)/)?.[1]);
      await trigger(page).click();
      await dialog(page).waitFor();
      expect(await dialog(page).locator("[data-calendar-event]").count()).toBe(month ? 10 : count);
      expect(await page.evaluate(() => window.calendarOverflowFixture.calls())).toEqual([]);
    } finally {
      await page.close();
    }
  });

  for (const continuous of month ? [false, true] : [false])
    test(`${view}${continuous ? " continuous" : ""}: +N loads the full day once per opening`, async () => {
      const page = await open(true, { "2026-11-05": 7 }, continuous);
      try {
        expect(await page.evaluate(() => window.calendarOverflowFixture.calls())).toEqual([]);
        await trigger(page).click();
        await calls(page, 1);
        await dialog(page).getByRole("status").waitFor();
        expect(await dialog(page).locator(".k2b-skeleton").count()).toBe(3);
        expect(await dialog(page).locator("[data-calendar-event]").count()).toBe(0);
        await page.evaluate(() => window.calendarOverflowFixture.resolveDay(0));
        await dialog(page).getByText("Lagerbesprechung", { exact: true }).waitFor();
        expect(await dialog(page).locator("[data-calendar-event]").count()).toBe(17);
        if (month && !continuous) await assertLoadedOverflowDay(page);
        await dialog(page).getByText("Messevorbereitung", { exact: true }).waitFor();
        expect(await dialog(page).locator('[data-overflow-id="event-0"]').getAttribute("href")).toBe("#event-0");
        expect(await dialog(page).locator('[data-overflow-id="event-0"]').getAttribute("aria-label")).toContain("09:00");
        await page.keyboard.press("Escape");
        await dialog(page).waitFor({ state: "hidden" });
        await trigger(page).click();
        await calls(page, 2);
        expect(await dialog(page).locator("[data-calendar-event]").count()).toBe(0);
        expect(await page.evaluate(() => window.calendarOverflowFixture.calls().map(({ key }) => key))).toEqual([
          "2026-11-05",
          "2026-11-05",
        ]);
      } finally {
        await page.close();
      }
    });

  for (const width of [1440, 390])
    test(`${view}, ${width}px: the full day scrolls below its title and every entry stays keyboard reachable`, async () => {
      const page = await open(true, undefined, false, false, width, "de");
      try {
        await trigger(page).click();
        await calls(page, 1);
        await page.evaluate(() => window.calendarOverflowFixture.resolveDay(0));
        const events = dialog(page).locator("[data-calendar-event]");
        await events.last().waitFor();
        expect(await events.count()).toBe(17);
        if (month) await assertLoadedOverflowDay(page);
        const bounds = () =>
          dialog(page).evaluate((popover) => {
            const box = popover.getBoundingClientRect();
            const title = popover.querySelector(".k2b-calendar-day-list__title")!.getBoundingClientRect();
            const list = popover.querySelector(".k2b-calendar-day-list__events")!;
            return {
              left: box.left,
              right: box.right,
              top: box.top,
              bottom: box.bottom,
              titleTop: title.top,
              titleBottom: title.bottom,
              scrollHeight: list.scrollHeight,
              clientHeight: list.clientHeight,
              width: innerWidth,
              height: innerHeight,
            };
          });
        await page.waitForFunction(() => {
          const box = document.querySelector(".k2b-calendar-popover:popover-open")?.getBoundingClientRect();
          return Boolean(box && box.top >= 7 && box.bottom <= innerHeight - 7);
        });
        const before = await bounds();
        expect(before.left).toBeGreaterThanOrEqual(7);
        expect(before.right).toBeLessThanOrEqual(before.width - 7);
        expect(before.bottom).toBeLessThanOrEqual(before.height - 7);
        expect(before.scrollHeight).toBeGreaterThan(before.clientHeight);
        await dialog(page)
          .locator(".k2b-calendar-day-list__events")
          .evaluate((list) => {
            list.scrollTop = list.scrollHeight;
          });
        const after = await bounds();
        expect(after.titleTop).toBe(before.titleTop);
        expect(after.titleTop).toBeGreaterThanOrEqual(after.top);
        expect(after.titleTop - after.top).toBeLessThan(16);
        expect(after.titleBottom).toBeLessThan(after.bottom);
        await events.first().focus();
        for (let index = 1; index < 17; index++) {
          await page.keyboard.press("Tab");
          expect(await events.nth(index).evaluate((event) => document.activeElement === event)).toBe(true);
        }
        expect(await events.last().getAttribute("data-overflow-id")).toBe("event-15");
        await page.waitForFunction(() => {
          const event = document.querySelector(
            ".k2b-calendar-popover:popover-open .k2b-calendar-day-list__events li:last-child [data-calendar-event]",
          );
          const list = event?.closest("ul");
          if (!event || !list) return false;
          const box = event.getBoundingClientRect();
          const viewport = list.getBoundingClientRect();
          return box.top >= viewport.top && box.bottom <= viewport.bottom + 1;
        });
        await page.keyboard.press("Escape");
        await dialog(page).waitFor({ state: "hidden" });
        expect(await trigger(page).evaluate((button) => document.activeElement === button)).toBe(true);
        if (month) {
          await page.keyboard.press("ArrowRight");
          expect(await page.evaluate(() => document.activeElement?.getAttribute("data-calendar-day-key"))).toBe("2026-11-06");
        }
      } finally {
        await page.close();
      }
    });

  test(`${view}: a loaded full list stays inside a short viewport`, async () => {
    const page = await open(true);
    try {
      await page.setViewportSize({ width: 1440, height: 390 });
      await trigger(page).click();
      await calls(page, 1);
      await page.evaluate(() =>
        window.calendarOverflowFixture.resolve(
          0,
          Array.from({ length: 40 }, (_, index) => ({
            id: `full${index}`,
            title: `Full list ${index}`,
            start: "2026-11-05",
            allDay: true,
          })),
        ),
      );
      await dialog(page).getByText("Full list 39", { exact: true }).waitFor();
      await page.waitForFunction(() => {
        const box = document.querySelector(".k2b-calendar-popover:popover-open")?.getBoundingClientRect();
        return Boolean(box && box.top >= 7 && box.bottom <= innerHeight - 7);
      });
      expect(await dialog(page).locator("[data-calendar-event]").count()).toBe(40);
    } finally {
      await page.close();
    }
  });

  test(`${view}: loading becomes an error with retry, then the loaded list`, async () => {
    const page = await open(true);
    try {
      await trigger(page).click();
      await calls(page, 1);
      await dialog(page).getByRole("status").waitFor();
      await page.evaluate(() => window.calendarOverflowFixture.reject(0));
      await dialog(page).getByRole("alert").waitFor();
      expect(await dialog(page).getByRole("alert").textContent()).toContain("Could not load");
      await dialog(page).getByRole("button", { name: "Retry", exact: true }).click();
      await calls(page, 2);
      await dialog(page).getByRole("status").waitFor();
      await page.evaluate(() => window.calendarOverflowFixture.resolveDay(1));
      await dialog(page).getByText("Lagerbesprechung", { exact: true }).waitFor();
      expect(await dialog(page).getByRole("alert").count()).toBe(0);
      expect(await dialog(page).getByRole("status").count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  test(`${view}: closing aborts, and a late answer cannot replace a reopened list`, async () => {
    const page = await open(true);
    try {
      await trigger(page).click();
      await calls(page, 1);
      expect(
        await page.evaluate(() => {
          document.querySelector<HTMLElement>(".k2b-calendar-popover:popover-open")?.hidePopover();
          return window.calendarOverflowFixture.calls()[0]?.aborted;
        }),
      ).toBe(true);
      await dialog(page).waitFor({ state: "hidden" });
      await trigger(page).click();
      await calls(page, 2);
      await page.evaluate(() => window.calendarOverflowFixture.resolveDay(1));
      await dialog(page).getByText("Lagerbesprechung", { exact: true }).waitFor();
      await page.evaluate(() =>
        window.calendarOverflowFixture.resolve(0, [{ id: "late", title: "Late answer", start: "2026-11-05", allDay: true }]),
      );
      // The resolution and its chained handlers must have run before checking the still-current list.
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
      expect(await dialog(page).getByText("Late answer", { exact: true }).count()).toBe(0);
      await dialog(page).getByText("Lagerbesprechung", { exact: true }).waitFor();
    } finally {
      await page.close();
    }
  });

  test(`${view}: an omitted-only day stays reachable and replaces another day's pending list`, async () => {
    const page = await open(true, { "2026-11-05": 7, "2026-11-08": 3 });
    try {
      await trigger(page).click();
      await calls(page, 1);
      const other = page.locator(
        month ? '[data-calendar-day-key="2026-11-08"] .k2b-calendar-month__more:visible' : '[data-day-overflow="2026-11-08"]',
      );
      expect((await other.innerText()).trim()).toMatch(/^\+3(?:\s|$)/);
      await other.click();
      await calls(page, 2);
      expect(await page.evaluate(() => window.calendarOverflowFixture.calls())).toEqual([
        { key: "2026-11-05", aborted: true },
        { key: "2026-11-08", aborted: false },
      ]);
      await page.evaluate(() => {
        window.calendarOverflowFixture.resolve(0, [{ id: "old-day", title: "Old day's answer", start: "2026-11-05", allDay: true }]);
        window.calendarOverflowFixture.resolve(1, [
          { id: "other-day", title: "Other day's appointment", start: "2026-11-08", allDay: true },
        ]);
      });
      await dialog(page).getByText("Other day's appointment", { exact: true }).waitFor();
      expect(await dialog(page).getByText("Old day's answer", { exact: true }).count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  if (!month) {
    for (const locale of ["en", "de"])
      test(`${view}, ${locale}: day and timed overflow names and titles are complete messages`, async () => {
        const page = await open(false, { "2026-11-05": 1 }, false, false, 1440, locale);
        try {
          const day = page.locator('[data-day-overflow="2026-11-05"]');
          const dayTitle = locale === "de" ? "1 weiterer Termin am Donnerstag, 5. November 2026" : "1 more on Thursday, November 5, 2026";
          expect(await day.getAttribute("aria-label")).toBe(
            locale === "de" ? "+1 weiterer Termin am Donnerstag, 5. November 2026" : "+1 more on Thursday, November 5, 2026",
          );
          await day.click();
          await dialog(page).waitFor();
          expect(await dialog(page).getAttribute("aria-label")).toBe(dayTitle);
          expect(await dialog(page).locator(".k2b-calendar-day-list__title").innerText()).toBe(dayTitle);
          await page.keyboard.press("Escape");
          await dialog(page).waitFor({ state: "hidden" });
          const timed = trigger(page);
          expect(await timed.getAttribute("aria-label")).toMatch(
            locale === "de" ? /^\+\d+ weitere(?:r Termin| Termine) ab \d{2}:\d{2}$/ : /^\+\d+ more events? from \d{2}:\d{2}$/,
          );
          await timed.click();
          await dialog(page).waitFor();
          expect(await dialog(page).locator(".k2b-calendar-day-list__title").innerText()).toMatch(
            locale === "de" ? /^\d+ weitere(?:r Termin| Termine) ab \d{2}:\d{2}$/ : /^\d+ more events? from \d{2}:\d{2}$/,
          );
        } finally {
          await page.close();
        }
      });

    test(`${view}: the hour grid also counts omitted entries and loads its overflow list`, async () => {
      const page = await open(true, { "2026-11-05": 7 }, false, true);
      try {
        const more = page.locator('[data-day-overflow="2026-11-05"]');
        expect(await more.textContent()).toBe("+7");
        await more.click();
        await calls(page, 1);
        await page.evaluate(() => window.calendarOverflowFixture.resolveDay(0));
        await dialog(page).getByText("Lagerbesprechung", { exact: true }).waitFor();
        await page.keyboard.press("Escape");
        await dialog(page).waitFor({ state: "hidden" });
        if (view === "week") {
          // The pre-existing timed-overlap list uses the same loader and still closes with its own button.
          const timed = page.locator(".k2b-calendar-time-grid__overflow").first();
          await timed.click();
          await calls(page, 2);
          const list = page.locator(".k2b-calendar-time-grid__overflow-menu");
          await list.getByRole("status").waitFor();
          await page.evaluate(() => window.calendarOverflowFixture.resolveDay(1));
          await list.getByText("Lagerbesprechung", { exact: true }).waitFor();
          await timed.click();
          await list.waitFor({ state: "hidden" });
          expect(await page.evaluate(() => window.calendarOverflowFixture.calls()[1]?.aborted)).toBe(true);
        }
      } finally {
        await page.close();
      }
    });

    if (view === "week")
      for (const width of [1440, 390])
        for (const dir of ["ltr", "rtl"])
          test(`week, ${width}px, ${dir}: day overflow stays beside its date without moving the header`, async () => {
            const baseline = await open(false, {}, false, false, width, "en", dir);
            const page = await open(false, { "2026-11-05": 7 }, false, false, width, "en", dir);
            const geometry = (target: Page) =>
              target.evaluate(() => {
                const head = document.querySelector<HTMLElement>('[data-calendar-head="2026-11-05"]')!;
                const number = head.querySelector(".k2b-calendar-week__number")!.getBoundingClientRect();
                const box = head.getBoundingClientRect();
                const more = document.querySelector('[data-day-overflow="2026-11-05"]')?.getBoundingClientRect();
                return {
                  number: { left: number.left, right: number.right, top: number.top },
                  head: { left: box.left, right: box.right, height: box.height },
                  more: more ? { left: more.left, right: more.right, top: more.top, bottom: more.bottom } : null,
                  top: box.top,
                  bottom: box.bottom,
                  heights: [...document.querySelectorAll(".k2b-calendar-week__head")].map(
                    (element) => element.getBoundingClientRect().height,
                  ),
                };
              });
            try {
              const before = await geometry(baseline);
              const after = await geometry(page);
              expect(after.number).toEqual(before.number);
              expect(after.head).toEqual(before.head);
              expect(after.heights).toEqual(before.heights);
              expect(after.more).not.toBeNull();
              const more = after.more!;
              expect(more.left).toBeGreaterThanOrEqual(after.head.left);
              expect(more.right).toBeLessThanOrEqual(after.head.right);
              expect(more.top).toBeGreaterThanOrEqual(after.top);
              expect(more.bottom).toBeLessThanOrEqual(after.bottom);
              const gap = dir === "rtl" ? after.number.left - more.right : more.left - after.number.right;
              expect(gap).toBeGreaterThanOrEqual(4);
              expect(gap).toBeLessThanOrEqual(8);
            } finally {
              await baseline.close();
              await page.close();
            }
          });

    for (const width of [1440, 390])
      test(`${view}, ${width}px: unknown-time omissions appear by the date and load the full day`, async () => {
        const page = await open(true, { "2026-11-05": 7, "2026-11-06": -1, "2026-11-07": 1.5 }, false, false, width);
        try {
          const more = page.locator('[data-day-overflow="2026-11-05"]');
          expect(await more.textContent()).toBe("+7");
          expect(await more.getAttribute("aria-label")).toContain("November 5");
          expect(await more.evaluate((button) => Boolean(button.closest("header, .k2b-calendar-week__day-head")))).toBe(true);
          expect(await page.locator('[data-day-overflow="2026-11-06"], [data-day-overflow="2026-11-07"]').count()).toBe(0);
          if (view === "week") {
            await page.locator('[data-calendar-head="2026-11-05"]').focus();
            await page.keyboard.press("ArrowDown");
            expect(await more.evaluate((button) => document.activeElement === button)).toBe(true);
            expect(await page.locator('[data-stop][tabindex="0"]').count()).toBe(1);
          }
          await more.click();
          await calls(page, 1);
          await page.evaluate(() => window.calendarOverflowFixture.resolveDay(0));
          await dialog(page).getByText("Lagerbesprechung", { exact: true }).waitFor();
          expect(await dialog(page).locator("[data-calendar-event]").count()).toBe(17);
        } finally {
          await page.close();
        }
      });
  }
};
