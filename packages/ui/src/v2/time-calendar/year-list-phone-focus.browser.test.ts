import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import { dayOfKey, keyOfDay } from "./days";
import type { TimeCalendarStep } from "./types";
import { wordsFor } from "./words";

/**
 * After every change of the place a focused day is the chosen one in the picture, whatever changed it, so that the next key
 * counts for what someone sees. The month on a large screen is in the table for comparison.
 */
let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const scene = (rest: CalendarScene = {}): CalendarScene => ({ views: "real", events: shopEvents(), ...rest });
const headButton =
  (name: string, last = false) =>
  async (page: Page) => {
    const buttons = page.locator(name);
    // Pressed without taking the focus, as a page does with a button of its own.
    await (last ? buttons.last() : buttons.first()).evaluate((button: HTMLElement) => button.click());
  };
const key = (name: string) => (page: Page) => page.keyboard.press(name);
const WAYS = {
  h: key("h"),
  j: key("j"),
  k: key("k"),
  PageDown: key("PageDown"),
  Today: headButton(".k2-tcal-today"),
  next: headButton(".k2-tcal-arrow", true),
  previous: headButton(".k2-tcal-arrow"),
  page: (page: Page) =>
    page.evaluate(() => {
      const { calendarPage } = window;
      calendarPage.setPlace({ step: calendarPage.known.step, date: "2031-08-31" });
    }),
  swipe: async (page: Page) => {
    const phone = page.viewportSize()!.width < 560;
    const wheel = (await page.locator(".k2-tcal").getAttribute("data-step")) === "year" && !phone ? 120 : 700;
    await page.locator(".k2-tcal-year, .k2-tcal-band").hover();
    await page.mouse.wheel(0, wheel);
  },
};
type Way = keyof typeof WAYS;

/** Waits until nothing rolls any more. */
const rested = async (page: Page) => {
  await page.evaluate(async () => {
    const at = () =>
      [...document.querySelectorAll<HTMLElement>(".k2-tcal-year, .k2-tcal-band, .k2-tcal-list, .k2-tcal-hours-scroll")]
        .map((one) => `${one.scrollLeft} ${one.scrollTop} ${one.dataset.free}`)
        .join();
    for (let tries = 0, before = ""; tries < 20; tries++) {
      if (before === at()) return;
      before = at();
      await new Promise((done) => setTimeout(done, 300));
    }
    throw new Error(`it never rested: ${at()}`);
  });
  await settled(page);
};
/** The day with the focus, whether all of it shows, its name, and the days where the Tab key stops. */
const focus = (page: Page) =>
  page.evaluate(() => {
    const cell = document.activeElement as HTMLElement;
    const view = cell.closest(".k2-tcal-year, .k2-tcal-band")?.getBoundingClientRect();
    const box = cell.getBoundingClientRect();
    return {
      day: cell.dataset.day,
      shows: view !== undefined && box.top >= view.top - 1 && box.bottom <= view.bottom + 1,
      name: cell.ariaLabel,
      stops: [...document.querySelectorAll<HTMLElement>('.k2-tcal-area [data-day][tabindex="0"]')].map((one) => one.dataset.day),
    };
  });
/** In day and week the focus is on the chosen hour, whose day it names. */
const hourInFocus = (page: Page) =>
  page.evaluate(() => {
    const cell = document.activeElement as HTMLElement;
    const view = document.querySelector(".k2-tcal-hours-scroll")!.getBoundingClientRect();
    const box = cell.getBoundingClientRect();
    return {
      day: cell.matches("[data-hour]") ? cell.dataset.day : cell.className,
      hidden: cell.closest("[aria-hidden]") !== null,
      shows: box.left >= view.left - 1 && box.right <= view.right + 1,
    };
  });
const title = (page: Page) => page.locator(".k2-tcal-heading h2").innerText();

const words = wordsFor("de");
const month = { h: "2027-03-10", j: "2027-06-01", k: "2027-04-01", PageDown: "2027-06-30", page: "2031-08-31" };
const year = { h: "2027-03-10", j: "2029-02-28", k: "2027-02-28", PageDown: "2029-02-28", page: "2031-08-31" };
const VIEWS: { view: string; step: TimeCalendarStep; width: number; start: string; leads: Partial<Record<Way, string>> }[] = [
  { view: "year", step: "year", width: 1126, start: "2028-02-29", leads: { ...year, swipe: "2029-02-28" } },
  { view: "year on a phone", step: "year", width: 390, start: "2028-02-29", leads: year },
  { view: "month on a phone", step: "month", width: 390, start: "2027-05-31", leads: month },
  {
    view: "week on a phone",
    step: "week",
    width: 390,
    start: "2027-05-31",
    leads: { h: "2027-03-10", j: "2027-06-07", k: "2027-05-24", PageDown: "2027-06-30", page: "2031-08-31" },
  },
  { view: "month", step: "month", width: 1126, start: "2027-05-31", leads: month },
];

for (const { view, step, width, start, leads } of VIEWS) {
  test(`${view}: whatever leads to another place, the focus is on the chosen day in the picture, and the next key counts there`, async () => {
    await pages.open(scene({ step, date: start }), { width, height: 820 }, async (page) => {
      for (const way of Object.keys(WAYS) as Way[]) {
        await page.evaluate(
          (place) => {
            // The place it was given last is none to go to, so another one comes first.
            window.calendarPage.setPlace({ ...place, date: "2040-01-01" });
            window.calendarPage.setPlace(place);
          },
          { step, date: start },
        );
        await rested(page);
        await page.locator(`.k2-tcal-area [data-day="${start}"]`).focus();
        await WAYS[way](page);
        await rested(page);
        const same = { Today: "h", next: "j", previous: "k" } as const;
        const at = await focus(page);
        const wanted = leads[way in same ? same[way as keyof typeof same] : way] ?? at.day!;
        const stands = (day: string, seen: Awaited<ReturnType<typeof focus>>) =>
          expect({ way, ...seen, name: seen.name?.startsWith(words.date(dayOfKey(day), { weekday: "long" })) }).toEqual({
            way,
            day,
            shows: true,
            name: true,
            stops: [day],
          });
        stands(wanted, at);
        if (way === "swipe") expect(at.day).not.toBe(start);
        for (const [name, by] of [
          ["ArrowRight", 1],
          ["ArrowLeft", 0],
          ["ArrowDown", 7],
          ["ArrowUp", 0],
        ] as const) {
          await page.keyboard.press(name);
          await rested(page);
          stands(keyOfDay(dayOfKey(wanted) + by), await focus(page));
        }
        const said = words.date(dayOfKey(wanted), { weekday: "long", year: false });
        if (step === "year") {
          await page.keyboard.press("Enter");
          await settled(page);
          expect([await page.locator(".k2-tcal").getAttribute("data-step"), (await focus(page)).day]).toEqual(["month", wanted]);
          expect(await title(page)).toBe(words.month(Math.floor(Number(wanted.slice(0, 4))) * 12 + Number(wanted.slice(5, 7)) - 1));
        } else {
          await page.keyboard.press("Space");
          expect(await page.locator(width < 560 ? ".k2-tcal-chosen h3" : ".k2-tcal-window h4").innerText()).toBe(said);
          await page.keyboard.press("Escape");
        }
      }
    });
  }, 90_000);
}

for (const [step, onwards, back] of [
  ["week", "2027-06-07", "2027-05-24"],
  ["day", "2027-06-01", "2027-05-30"],
] as const) {
  test(`${step}: whatever leads to another place, the focus is on the hour of the chosen day, and the next key counts there`, async () => {
    const start = "2027-05-31";
    const leads = { h: "2027-03-10", j: onwards, k: back, PageDown: onwards, Today: "2027-03-10", next: onwards, previous: back };
    await pages.open(scene({ step, date: start }), { width: 1126, height: 820 }, async (page) => {
      for (const from of ["the hour", "an entry"] as const) {
        for (const way of [...(Object.keys(leads) as (keyof typeof leads)[]), "page", "swipe"] as const) {
          await page.evaluate(
            (place) => {
              window.calendarPage.setPlace({ ...place, date: "2040-01-01" });
              window.calendarPage.setPlace(place);
            },
            { step, date: from === "the hour" ? start : "2027-03-10" },
          );
          await rested(page);
          const element = from === "the hour" ? "[data-hour]" : ".k2-tcal-hour-page[data-front] [data-entry]";
          await page.locator(`.k2-tcal-area ${element}`).first().focus();
          if (way === "swipe") {
            await page.locator(".k2-tcal-hours-scroll").hover();
            await page.mouse.wheel(700, 0);
          } else await WAYS[way](page);
          await rested(page);
          const chosen = await page.evaluate(() => window.calendarPage.calendar!.day());
          const wanted = way === "page" ? "2031-08-31" : way === "swipe" ? onwards : leads[way];
          // From the entry it is enough that it is the chosen day, which "Today" leaves where it is.
          if (from === "the hour") expect({ way, day: keyOfDay(chosen) }).toEqual({ way, day: wanted });
          const at = await hourInFocus(page);
          const stays = from === "an entry" && (way === "h" || way === "Today");
          if (!stays) expect({ from, way, ...at }).toEqual({ from, way, day: keyOfDay(chosen), hidden: false, shows: true });
          for (const [name, by] of [
            ["ArrowRight", 1],
            ["ArrowLeft", 0],
          ] as const) {
            await page.keyboard.press(name);
            await rested(page);
            expect({ from, way, name, ...(await hourInFocus(page)) }).toEqual({
              from,
              way,
              name,
              day: keyOfDay(chosen + by),
              hidden: false,
              shows: true,
            });
          }
        }
      }
    });
  }, 60_000);
}

for (const step of ["week", "day"] as const) {
  test(`${step}: the hour or the event with the focus is in the picture after h, and after Alt with an arrow, also when the next key comes at once`, async () => {
    const at = (hour: number, id: string) => ({ id, title: id, start: `2027-03-10T${hour}:00`, end: `2027-03-10T${hour}:30` });
    const events = [at(22, "late"), at(10, "now"), { id: "bar", title: "bar", start: "2027-03-10" }];
    await pages.open(scene({ step, date: "2027-03-10", events, edits: "apply" }), { width: 1126, height: 620 }, async (page) => {
      /** What has the focus, and whether it shows between the heads and the lower edge. */
      const shown = () =>
        page.evaluate(() => {
          const element = document.activeElement as HTMLElement;
          const [box, corner, scroller] = [
            element,
            ...[".k2-tcal-corner", ".k2-tcal-hours-scroll"].map((one) => document.querySelector(one)!),
          ].map((one) => one!.getBoundingClientRect());
          const inHours = element.closest(".k2-tcal-net") !== null;
          return {
            hidden: element.closest("[aria-hidden]") !== null || !element.closest(".k2-tcal-hours-scroll"),
            shows: !inHours || (box!.bottom > corner!.bottom + 1 && box!.top < scroller!.bottom - 1),
          };
        });
      const cases = [
        ["hour", "h", undefined, "ArrowDown", "ArrowUp", "ArrowRight"],
        ["late", "h", undefined, "ArrowDown"],
        ["late", "Alt+ArrowRight", undefined, "ArrowDown", "ArrowRight"],
        ["late", "Alt+ArrowDown", undefined, "ArrowUp"],
        ["now", "Alt+ArrowLeft", undefined, "ArrowUp"],
        ["now", "Alt+ArrowUp", "ArrowDown", "h"],
        ["bar", "Alt+ArrowRight", undefined, "ArrowDown"],
      ] as const;
      for (const [from, key, ...then] of cases) {
        for (const next of then) {
          await page.evaluate(
            ({ events, step }) => {
              window.calendarPage.setEvents(events);
              window.calendarPage.setPlace({ step, date: "2040-01-01" });
              window.calendarPage.setPlace({ step, date: "2027-03-10", minute: 18 * 60 });
            },
            { events, step },
          );
          await rested(page);
          if (from === "hour") {
            await page.locator(".k2-tcal-area [data-hour]").focus();
            while ((await page.locator(".k2-tcal-area [data-hour]").getAttribute("data-hour")) !== "22")
              await page.keyboard.press("ArrowDown");
            await rested(page);
          } else await page.locator(`[data-front] [data-entry="${from}"]`).first().focus();
          await page.keyboard.press(key);
          if (next) {
            await page.waitForTimeout(80);
            await page.keyboard.press(next);
          }
          await rested(page);
          expect({ from, key, next, ...(await shown()) }).toEqual({ from, key, next, hidden: false, shows: true });
        }
      }
    });
  }, 60_000);
}

for (const step of ["week", "day"] as const) {
  test(`${step}: a page that was turned glides on when an arrow comes at once, and the focus is right`, async () => {
    for (const turn of ["j", "k", "next"] as const)
      for (const arrow of ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft"]) {
        await pages.open(scene({ step, date: "2027-03-10", manual: true }), { width: 1440, height: 900 }, async (page) => {
          const run = (ms: number) => page.evaluate((ms) => window.calendarPage.clock!.run(ms), ms);
          const left = () => page.evaluate(() => document.querySelector(".k2-tcal-hours-scroll")!.scrollLeft);
          await run(2000);
          await page.locator(".k2-tcal-area [data-hour]").focus();
          await WAYS[turn](page);
          await run(40);
          const before = await left();
          await page.keyboard.press(arrow);
          const places = [before, await left()];
          for (let frame = 0; frame < 16; frame++) {
            await run(16);
            places.push(await left());
          }
          const ways = places.slice(1).map((place, at) => Math.abs(place - places[at]!));
          const day = dayOfKey("2027-03-10") + (step === "week" ? 7 : 1) * (turn === "k" ? -1 : 1);
          // An arrow that leaves the page leads to the next one at once, as ever.
          const by = arrow === "ArrowRight" ? 1 : arrow === "ArrowLeft" ? -1 : 0;
          if (step === "week" || !by) {
            // The arrow itself moves nothing sideways, and the glide goes on after it.
            expect({ turn, arrow, jumps: ways[0]! > 1, glides: ways.filter((way) => way > 1).length > 5 }).toEqual({
              turn,
              arrow,
              jumps: false,
              glides: true,
            });
          }
          const focus = await page.evaluate(() => {
            const element = document.activeElement!;
            return { day: element.closest<HTMLElement>("[data-day]")?.dataset.day, hidden: element.closest("[aria-hidden]") !== null };
          });
          expect({ turn, arrow, ...focus }).toEqual({ turn, arrow, day: keyOfDay(day + by), hidden: false });
        });
      }
  }, 60_000);
}

test("after something new was begun and given up, the focus is on the chosen day, also when the place changed meanwhile", async () => {
  for (const [step, width] of [
    ["month", 390],
    ["week", 390],
    ["week", 1126],
    ["month", 1126],
  ] as const) {
    await pages.open(scene({ step, date: "2027-05-31", edits: "apply" }), { width, height: 820 }, async (page) => {
      await page.locator('.k2-tcal-area [data-day="2027-05-31"][tabindex="0"]').focus();
      for (const way of [undefined, "j", "page"] as const) {
        if (way === "j") await WAYS.j(page);
        await rested(page);
        await page.keyboard.press("n");
        await page.locator(".k2-tcal-window").waitFor();
        if (way === "page") await WAYS.page(page);
        await page.keyboard.press("Escape");
        await page.locator(".k2-tcal-window").waitFor({ state: "detached" });
        await rested(page);
        const chosen = keyOfDay(await page.evaluate(() => window.calendarPage.calendar!.day()));
        expect({ step, width, way, day: (await focus(page)).day }).toEqual({ step, width, way, day: chosen });
      }
    });
  }
}, 40_000);

test("list: back at its first day the focus is there too, and it goes along into another step", async () => {
  await pages.open(scene({ step: "list", date: "2027-03-10" }), { width: 1126, height: 420 }, async (page) => {
    const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset);
    const down = page.locator('[data-open-day="2027-04-05"]');
    for (const way of ["h", "Today"] as const) {
      await down.focus();
      await rested(page);
      expect(await page.locator(".k2-tcal-list").evaluate((list) => list.scrollTop)).toBeGreaterThan(0);
      await WAYS[way](page);
      await rested(page);
      expect({ way, day: (await focused()).openDay }).toEqual({ way, day: "2027-03-10" });
      expect(await page.locator(".k2-tcal-list").evaluate((list) => list.scrollTop)).toBe(0);
    }
    await page.evaluate(() => window.calendarPage.setPlace({ step: "month", date: "2027-06-15" }));
    await rested(page);
    expect((await focus(page)).day).toBe("2027-06-15");
    await page.evaluate(() => window.calendarPage.setPlace({ step: "list", date: "2027-06-15" }));
    await rested(page);
    expect((await focused()).openDay).toBe("2027-03-10");
    await page.keyboard.press("Enter");
    await settled(page);
    expect((await focus(page)).day).toBe("2027-03-10");
  });
}, 30_000);

test("a focus that is not on a day stays where it is", async () => {
  for (const [step, width] of [
    ["year", 1126],
    ["month", 390],
  ] as const) {
    await pages.open(scene({ step, date: "2028-05-31" }), { width, height: 820 }, async (page) => {
      const next = page.locator(".k2-tcal-arrow").last();
      await next.focus();
      await page.keyboard.press("Enter");
      await rested(page);
      expect(await next.evaluate((button) => button === document.activeElement)).toBe(true);
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      await WAYS.page(page);
      await rested(page);
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
      expect((await focus(page)).stops).toEqual(["2031-08-31"]);
    });
  }
}, 20_000);
