import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../test/browser";
import { shopEvents, signEvents } from "../../../test/time-calendar-events";
import { nextFrames, runClock } from "../../../test/time-calendar-hand";
import { axeFaults, type CalendarPages, calendarPages, swing } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import { dayOfKey, keyOfDay } from "./days";
import type { TimeCalendarEvent } from "./types";

/** Day and week with their hours: what they show, and how the keyboard goes through it. How they move is in `hours`. */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const scene = (rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  step: "week",
  date: "2027-03-10",
  events: shopEvents(),
  ...rest,
});
const front = (page: Page, rest: string) => page.locator(`[data-front] ${rest}`);
const step = (page: Page) => page.locator(".k2-tcal").getAttribute("data-step");
const settle = async (page: Page) => {
  await page.waitForTimeout(260);
  await settled(page);
};
/** The minute at the upper edge of the hours. */
const minuteAbove = (page: Page) =>
  page.evaluate(() => {
    const net = document.querySelector(".k2-tcal-net")!.getBoundingClientRect();
    const head = document.querySelector(".k2-tcal-hours-head")!.getBoundingClientRect();
    return Math.round(((head.bottom - net.top) / net.height) * 1440);
  });

/** Made-up events from a fixed seed: many short ones that overlap, long ones, tasks, some over midnight. */
const randomEvents = (seed: number, count: number): TimeCalendarEvent[] => {
  let state = seed;
  const next = (most: number) => {
    state = (state * 48271) % 2147483647;
    return state % most;
  };
  const two = (value: number) => String(value).padStart(2, "0");
  const first = dayOfKey("2027-03-08");
  return Array.from({ length: count }, (_, at): TimeCalendarEvent => {
    const on = first + next(7);
    const from = next(4) ? 480 + 5 * next(100) : 15 * next(96);
    const base = {
      id: `r${at}`,
      title: ["Runde", "Gespräch mit der Werkstatt", "Ein ziemlich langer Titel für zwei Zeilen"][next(3)]!,
      lines: next(2) ? ["Halle 4"] : [],
      tone: (["blue", "amber", "red", "emerald"] as const)[next(4)],
    };
    const start = `${keyOfDay(on)}T${two(Math.floor(from / 60))}:${two(from % 60)}`;
    if (next(6) === 0) return { ...base, start, kind: "task" };
    const until = from + [5, 15, 30, 45, 60, 90, 240, 500][next(8)]!;
    return { ...base, start, end: `${keyOfDay(on + Math.floor(until / 1440))}T${two(Math.floor(until / 60) % 24)}:${two(until % 60)}` };
  });
};

/** What someone sees: names, entries, "+n", labels and the time it is, with their places. */
const picture = () => {
  // The server draws the day as well as the week that stands in for it where a day has no room, and CSS shows one of them.
  const shown = [...document.querySelectorAll(".k2-tcal-hours-scroll")].find((element) => element.clientWidth > 0)!;
  const scroller = shown.getBoundingClientRect();
  const parts =
    ".k2-tcal-names > div, .k2-tcal-entry, .k2-tcal-more, .k2-tcal-hour-more, .k2-tcal-times > *, .k2-tcal-now, .k2-tcal-hour-day";
  return [...document.querySelectorAll<HTMLElement>(parts)].flatMap((element) => {
    const box = element.getBoundingClientRect();
    const beside = element.closest("[aria-hidden]") && !element.closest(".k2-tcal-times");
    if (beside || box.width < 1 || box.height < 1 || Number(getComputedStyle(element).opacity) === 0) return [];
    if (box.bottom <= scroller.top || box.top >= scroller.bottom || box.left >= scroller.right) return [];
    // a day holds the words of everything in it, in the order it was drawn
    const says = element.matches(".k2-tcal-hour-day") ? element.dataset.day : element.innerText.replace(/\s+/g, " ").trim();
    return [`${says} ${[box.left, box.top, box.width, box.height].map(Math.round).join(" ")}`];
  });
};

test("the first picture of the server stands where the browser goes on, at every size", async () => {
  const events = [...shopEvents(), ...signEvents(), ...randomEvents(5, 90)];
  const crowd = Array.from({ length: 40 }, (_, at) => ({
    id: `c${at}`,
    title: `Runde ${at}`,
    start: "2027-03-10T10:00",
    end: "2027-03-10T11:00",
  }));
  const late = ["12:00", "20:00", "23:15", "23:59"].map((time) => ({
    id: time,
    title: "Abgabe",
    start: `2027-03-10T${time}`,
    kind: "task" as const,
  }));
  const cases = [
    [1440, 900, {}],
    [1126, 820, { step: "day" }],
    [1024, 768, { locale: "en" }],
    [700, 600, {}],
    [640, 1000, { step: "day" }],
    [2100, 1300, {}],
    // the narrowest page with hours, a low one, and hours that someone stretched and rolled
    [560, 900, {}],
    [560, 700, { step: "day" }],
    [844, 390, {}],
    [844, 390, { remembers: { hourHeight: 90, minute: 600 } }],
    [1126, 820, { now: "2027-03-10T20:40:00Z" }],
    [1126, 500, { now: "2027-03-10T20:40:00Z", step: "day" }],
    [1126, 820, { date: "2027-03-28" }],
    // more side by side than there is room for
    [1440, 900, { events: crowd, step: "day" }],
    [800, 700, { events: crowd, step: "day" }],
    [2400, 900, { events: crowd }],
    [1440, 900, { events: crowd }],
    [720, 900, { events: crowd }],
    // an hour as low as it was in a lower window, with tasks that have room below their line here
    [1440, 900, { events: late, remembers: { hourHeight: 20, minute: 1440 } }],
    [1126, 820, { events: late, step: "day", remembers: { hourHeight: 16, minute: 1440 } }],
    [1440, 620, { events: late, remembers: { hourHeight: 20, minute: 1440 } }],
  ] as const;
  let next = 0;
  const work = async () => {
    for (let at = next++; at < cases.length; at = next++) {
      const [width, height, rest] = cases[at]!;
      let before: string[] = [];
      await pages.open(
        scene({ events, ...rest }),
        { width, height },
        async (page) => {
          const after = (await page.evaluate(picture)).sort();
          expect(after.length).toBeGreaterThan(15);
          expect({ width, height, rest, picture: before }).toEqual({ width, height, rest, picture: after });
        },
        {
          early: async (page) => {
            before = (await page.evaluate(picture)).sort();
          },
        },
      );
    }
  };
  await Promise.all([work(), work(), work(), work()]);
}, 60_000);

test("the hours open at seven, or so that the time it is shows, and never move by themselves", async () => {
  for (const [rest, expected] of [
    [{}, 406],
    [{ date: "2027-05-10", now: "2027-03-10T21:30:00Z" }, 406],
    [{ now: "2027-03-10T02:00:00Z" }, 406],
  ] as const) {
    await pages.open(scene(rest), WIDE, async (page) => {
      expect(await minuteAbove(page)).toBeCloseTo(expected, -0.5);
      const seven = page.locator(".k2-tcal-times > span").filter({ hasText: "07:00" });
      const head = (await page.locator(".k2-tcal-hours-head").boundingBox())!;
      expect((await seven.boundingBox())!.y).toBeGreaterThanOrEqual(head.y + head.height);
      await settle(page);
      expect(await page.evaluate(() => window.calendarPage.places)).toEqual([]);
    });
  }
  // late in the evening of today the time it is stands above the lower edge
  await pages.open(scene({ now: "2027-03-10T20:40:00Z" }), WIDE, async (page) => {
    const now = (await front(page, ".k2-tcal-now").boundingBox())!;
    expect(WIDE.height - now.y).toBeGreaterThanOrEqual(80);
    expect(WIDE.height - now.y).toBeLessThanOrEqual(100);
  });
}, 30_000);

test('"Today" leads to where the hours open, however many rows of whole days there are', async () => {
  const whole = (count: number): TimeCalendarEvent[] =>
    Array.from({ length: count }, (_, at) => ({ id: `w${at}`, title: "Messe", start: "2027-03-08", end: "2027-03-13" }));
  /** Px from the time it is to the lower edge, and the minute above. */
  const where = async (page: Page) => {
    await settle(page);
    const now = (await front(page, ".k2-tcal-now").boundingBox())!;
    return { minute: await minuteAbove(page), below: Math.round(WIDE.height - now.y) };
  };
  for (const [stepName, count, now] of [
    ["week", 4, "2027-03-10T20:40:00Z"],
    ["week", 2, "2027-03-10T20:40:00Z"],
    ["day", 4, "2027-03-10T20:40:00Z"],
    ["week", 4, "2027-03-10T09:24:00Z"],
  ] as const) {
    await pages.open(scene({ step: stepName, now, events: whole(count) }), WIDE, async (page) => {
      const opened = await where(page);
      if (now.includes("T20")) expect(Math.abs(opened.below - 90)).toBeLessThanOrEqual(1);
      else expect(opened.minute).toBeCloseTo(406, -0.5);
      const today = async (from: string) => {
        await page.locator(".k2-tcal-today").click();
        await settle(page);
        const seen = await where(page);
        const away = Math.max(Math.abs(seen.minute - opened.minute), Math.abs(seen.below - opened.below));
        expect({ stepName, count, now, from, away: away <= 1.5 ? 0 : away }).toEqual({ stepName, count, now, from, away: 0 });
      };
      await today("where it opened");
      await page.mouse.move(600, 500);
      await page.mouse.wheel(0, -2000);
      await settle(page);
      await today("midnight");
      // near enough for a glide, from heads with one row, and too far for one
      for (const date of [stepName === "week" ? "2027-03-17" : "2027-03-14", "2027-04-07"]) {
        await page.evaluate(([step, date]) => window.calendarPage.setPlace({ step, date, minute: 0 }), [stepName, date] as const);
        await settle(page);
        await today(date);
      }
    });
  }
}, 60_000);

test('"Today" ends at the right place when whole days arrive on its way', async () => {
  const today = Array.from({ length: 4 }, (_, at) => ({ id: `w${at}`, title: "Messe", start: "2027-03-10", end: "2027-03-11" }));
  for (const stepName of ["week", "day"] as const) {
    await pages.open(scene({ step: stepName, now: "2027-03-10T20:40:00Z", events: [] }), WIDE, async (page) => {
      await page.locator(".k2-tcal-arrow").first().click();
      await settle(page);
      await page.locator(".k2-tcal-today").click();
      await page.evaluate((events) => window.calendarPage.setEvents(events), today);
      await settle(page);
      await settle(page);
      const now = (await front(page, ".k2-tcal-now").boundingBox())!;
      const below = Math.round(WIDE.height - now.y);
      expect({
        stepName,
        rows: await front(page, ".k2-tcal-whole-day [data-entry]").count(),
        below: Math.abs(below - 90) <= 1 ? 90 : below,
      }).toEqual({
        stepName,
        rows: 4,
        below: 90,
      });
    });
  }
}, 20_000);

/** `counts`: rows of whole days in pages that follow each other, the first of which begins with `start`. */
const rowsOfPages = (counts: readonly number[], start: string, days: number): TimeCalendarEvent[] =>
  counts.flatMap((count, page) =>
    Array.from({ length: count }, (_, row) => ({
      id: `row ${page} ${row}`,
      title: `Zeile ${row + 1}`,
      start: keyOfDay(dayOfKey(start) + page * days),
      end: keyOfDay(dayOfKey(start) + (page + 1) * days),
    })),
  );
/** What lies over the column with the hours, from the corner down to the lower edge, and heads that are cut off. */
const overHours = (page: Page) =>
  page.evaluate(() => {
    const boxOf = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const [corner, scroller] = [boxOf(".k2-tcal-corner"), boxOf(".k2-tcal-hours-scroll")];
    const at = (x: number, y: number) => document.elementFromPoint(x, y);
    const wrong = new Set<string>();
    for (const x of [corner.left + 2, corner.left + corner.width / 2, corner.right - 2]) {
      if (!at(x, corner.top + corner.height / 2)?.closest(".k2-tcal-corner")) wrong.add("something over the corner");
      for (let y = corner.bottom + 1; y < scroller.bottom - 1; y += 3) {
        const there = at(x, y);
        if (!there?.closest(".k2-tcal-times")) wrong.add(`${there?.className} over the hours`);
      }
    }
    for (const heads of document.querySelectorAll(".k2-tcal-heads")) {
      const { left, right, bottom } = heads.getBoundingClientRect();
      const [from, to] = [Math.max(left, corner.right), Math.min(right, scroller.right)];
      if (to - from > 8 && at((from + to) / 2, bottom - 2)?.closest(".k2-tcal-heads") !== heads) wrong.add("heads that are cut off");
    }
    return [...wrong];
  });

for (const step of ["week", "day"] as const)
  test(`${step}: the hours stay in sight whatever rows of whole days the pages beside have, at rest and in the middle of a swipe`, async () => {
    const [days, start] = step === "week" ? [7, "2027-03-01"] : [1, "2027-03-09"];
    // The third page is the one that opens. The first two rounds are a higher page on the left and one on the right.
    const rounds = [
      [2, 4, 1, 0, 0],
      [0, 0, 1, 5, 2],
      [0, 6, 0, 3, 6],
      [5, 1, 3, 0, 4],
      [3, 0, 6, 2, 1],
    ];
    for (const counts of rounds) {
      const open = keyOfDay(dayOfKey(start) + 2 * days);
      const events = rowsOfPages(counts, start, days);
      await pages.open(scene({ step, date: open, events, manual: true }), { width: 1440, height: 900 }, async (page) => {
        /** Lets the page come to rest, also once the browser has told of what it scrolled. */
        const rest = async () => {
          for (let round = 0; round < 3; round++) {
            await runClock(page, 400);
            await nextFrames(page);
          }
        };
        await rest();
        const wrong: string[] = [];
        const look = async (when: string) => {
          for (const what of await overHours(page)) wrong.push(`${counts} ${when}: ${what}`);
        };
        await look("opened");
        let at = 2;
        for (const way of [-1, -1, 1, 1, 1, 1, -1, -1]) {
          // The fingers hold the page not quite half way, because the time of the calendar stands still.
          await page.evaluate((way) => {
            const scroller = document.querySelector(".k2-tcal-hours-scroll")!;
            const init = { deltaX: way * 55, clientX: 700, clientY: 600, bubbles: true, cancelable: true };
            for (let step = 0; step < 10; step++) {
              const event = new WheelEvent("wheel", init);
              // A pause tells two swipes apart, so they need the time of the calendar: a quick machine leaves no real one.
              Object.defineProperty(event, "timeStamp", { value: window.calendarPage.clock!.now() });
              scroller.dispatchEvent(event);
            }
          }, way);
          await look(`from ${at}, half way by ${way}`);
          await rest();
          at += way;
          expect(await page.evaluate(() => window.calendarPage.calendar!.from())).toBe(dayOfKey(start) + at * days);
          await look(`at ${at}`);
        }
        expect(wrong).toEqual([]);
        // Right below the corner the column can be taken as well.
        const corner = (await page.locator(".k2-tcal-corner").boundingBox())!;
        // settled: the time of the calendar stands still, so nothing moves between two runs of its clock
        const height = () => page.evaluate(() => document.querySelector(".k2-tcal-net")!.getBoundingClientRect().height / 24);
        const before = await height();
        await page.mouse.move(corner.x + 20, corner.y + corner.height + 6);
        await page.mouse.down();
        await page.mouse.move(corner.x + 20, corner.y + corner.height + 66, { steps: 4 });
        await runClock(page, 50);
        await page.mouse.up();
        await rest();
        expect(await height()).toBeGreaterThan(before + 10);
      });
    }
  }, 60_000);

test("a click counts for the entry that lies there, also at the ring of a low block and at every height of an hour", async () => {
  const at = (id: string, start: string, end: string, done?: boolean) => ({
    id,
    title: id,
    start: `2027-03-10T${start}`,
    end: `2027-03-10T${end}`,
    done,
  });
  const events: TimeCalendarEvent[] = [
    at("low", "10:00", "10:15", false),
    at("below", "10:20", "11:50", false),
    at("half", "13:00", "13:30", false),
    at("next", "13:30", "14:00", false),
    ...randomEvents(7, 90).map((event) => ({ ...event, done: false })),
  ];
  for (const touch of [false, true]) {
    await pages.open(scene({ events, checks: true, step: "day" }), { ...WIDE, touch }, async (page) => {
      for (const [stepName, hourHeight] of [
        ["day", 16],
        ["day", 26],
        ["day", 52],
        ["week", 26],
        ["week", 52],
      ] as const) {
        await page.evaluate(([step, hourHeight]) => window.calendarPage.setPlace({ step, date: "2027-03-10", minute: 420, hourHeight }), [
          stepName,
          hourHeight,
        ] as const);
        await settle(page);
        const seen = await page.evaluate(() => {
          const head = document.querySelector(".k2-tcal-hours-head")!.getBoundingClientRect().bottom;
          const nameOf = (element: Element | null) => {
            const one = element?.closest<HTMLElement>("[data-entry], [data-check], [data-more]");
            return one ? (one.dataset.entry ?? one.dataset.check ?? "more") : "nothing";
          };
          const wrong: string[] = [];
          let points = 0;
          for (const block of document.querySelectorAll<HTMLElement>("[data-front] :is([data-look=block], .k2-tcal-hour-more)")) {
            const box = block.getBoundingClientRect();
            // beside the round corners
            for (const x of [4, 12, 23]) {
              for (const y of [1, 2, box.height / 2, box.height - 1]) {
                if (box.top + y < head || box.top + y >= innerHeight) continue;
                points++;
                const hit = nameOf(document.elementFromPoint(box.left + x, box.top + y));
                if (hit !== nameOf(block)) wrong.push(`${nameOf(block)} at ${x}, ${y}: ${hit}`);
              }
            }
          }
          const rings = [...document.querySelectorAll<HTMLElement>("[data-front] [data-check]")].map((ring) => ring.offsetHeight);
          return { wrong, enough: points > 100, rings: Math.min(...rings) >= 12 };
        });
        expect({ touch, stepName, hourHeight, ...seen }).toEqual({ touch, stepName, hourHeight, wrong: [], enough: true, rings: true });
      }
    });
  }
}, 40_000);

/** Everything that lies wrong among the entries of the days in front, and how many of each day's entries show. */
const faults = () => {
  const found: string[] = [];
  const net = document.querySelector(".k2-tcal-net")!.getBoundingClientRect();
  for (const day of document.querySelectorAll<HTMLElement>("[data-front] > .k2-tcal-hour-day")) {
    const { left, right } = day.getBoundingClientRect();
    const drawn = [...day.querySelectorAll<HTMLElement>(".k2-tcal-entry, .k2-tcal-hour-more")].map((element) => ({
      name: `${day.dataset.day} ${element.dataset.entry ?? element.innerText}`,
      due: element.dataset.look === "due",
      element,
      box: element.getBoundingClientRect(),
    }));
    for (const { name, box, element, due } of drawn) {
      if (box.left < left - 0.6 || box.right > right + 0.6 || box.top < net.top - 0.6 || box.bottom > net.bottom + 0.6)
        found.push(`${name} sticks out`);
      if (box.width < 20 || box.height < 12.5) found.push(`${name} is ${box.width} x ${box.height}`);
      // the title begins inside, and no line of it is cut in half
      const title = element.querySelector<HTMLElement>(".k2-tcal-title")?.getBoundingClientRect();
      if (title && !due && element.dataset.flat === undefined && title.bottom > box.bottom + 1.5) found.push(`${name} cuts its title`);
      for (const part of element.querySelectorAll<HTMLElement>(".k2-tcal-time, .k2-tcal-place")) {
        const line = part.getBoundingClientRect();
        if (line.height > 0 && element.dataset.flat === undefined && line.bottom > box.bottom + 1.5)
          found.push(`${name} cuts ${part.innerText}`);
      }
    }
    for (const [at, a] of drawn.entries()) {
      for (const b of drawn.slice(at + 1)) {
        const [across, down] = [
          Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left),
          Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top),
        ];
        if (across > 0.6 && down > 0.6) found.push(`${a.name} covers ${b.name} by ${across} x ${down}`);
      }
    }
  }
  return found;
};

test("events side by side never cover one another, at any width and height of an hour, and nothing gets lost", async () => {
  for (const [seed, width, hourHeight, stepName] of [
    [1, 1440, 52, "week"],
    [2, 1126, 30, "week"],
    [3, 700, 52, "week"],
    [4, 600, 168, "week"],
    [5, 1126, 16, "week"],
    [6, 2000, 90, "week"],
    [7, 1126, 52, "day"],
    [8, 660, 24, "day"],
  ] as const) {
    const events = randomEvents(seed, 130);
    await pages.open(scene({ events, step: stepName }), { width, height: 700 }, async (page) => {
      await page.evaluate(([step, hourHeight]) => window.calendarPage.setPlace({ step, date: "2027-03-10", hourHeight }), [
        stepName,
        hourHeight,
      ] as const);
      await settle(page);
      expect({ seed, faults: await page.evaluate(faults) }).toEqual({ seed, faults: [] });
      const count = await page.evaluate(
        () =>
          document.querySelectorAll("[data-front] > .k2-tcal-hour-day > .k2-tcal-entry").length +
          [...document.querySelectorAll<HTMLElement>("[data-front] .k2-tcal-hour-more")].reduce(
            (sum, one) => sum + Number(one.innerText),
            0,
          ),
      );
      const inside = (day: string) => (stepName === "day" ? day === "2027-03-10" : day >= "2027-03-08" && day <= "2027-03-14");
      const pieces = events.flatMap(({ start, end }) => {
        const [first, last] = [String(start).slice(0, 10), String(end ?? start)];
        const over = last.slice(0, 10) !== first && last.slice(11) !== "00:00" ? [last.slice(0, 10)] : [];
        return [first, ...over].filter(inside);
      });
      expect({ seed, count }).toEqual({ seed, count: pieces.length });
    });
  }
}, 60_000);

test('"+n" stands in one line with the titles beside it, however high its box and an hour are', async () => {
  const events = [
    ["08:00", "08:15"],
    ["10:00", "10:30"],
    ["12:00", "12:45"],
    ["14:00", "15:30"],
    ["17:00", "20:00"],
  ].flatMap(([from, to]) =>
    Array.from({ length: 12 }, (_, at) => ({ id: `${from}-${at}`, title: "Runde", start: `2027-03-09T${from}`, end: `2027-03-09T${to}` })),
  );
  await pages.open(scene({ events }), { width: 1126, height: 700 }, async (page) => {
    for (const hourHeight of [26, 40, 52, 100]) {
      await page.evaluate((hourHeight) => window.calendarPage.setPlace({ step: "week", date: "2027-03-10", hourHeight }), hourHeight);
      await settle(page);
      const seen = await page.evaluate(() => {
        const middle = (element: Element) => {
          const words = document.createRange();
          words.selectNodeContents(element);
          const { top, bottom } = words.getClientRects()[0]!;
          return (top + bottom) / 2;
        };
        const all = (name: string) => [...document.querySelectorAll<HTMLElement>(`[data-front] ${name}`)];
        const titles = all(".k2-tcal-entry").map((entry) => ({
          top: entry.getBoundingClientRect().top,
          middle: middle(entry.querySelector(".k2-tcal-title")!),
        }));
        return {
          hour: document.querySelector(".k2-tcal-net")!.getBoundingClientRect().height / 24,
          away: all(".k2-tcal-hour-more").map((more) => {
            const { top, height } = more.getBoundingClientRect();
            const beside = titles.filter((title) => Math.abs(title.top - top) < 1).map((title) => Math.abs(title.middle - middle(more)));
            return { height: Math.round(height), titles: beside.length > 0, inLine: Math.max(...beside) <= 1 };
          }),
        };
      });
      expect(seen.hour).toBe(hourHeight);
      expect({ hourHeight, count: seen.away.length }).toEqual({ hourHeight, count: 5 });
      expect({ hourHeight, wrong: seen.away.filter(({ titles, inLine }) => !titles || !inLine) }).toEqual({ hourHeight, wrong: [] });
    }
  });
}, 20_000);

test("an event that ends on the clock before it begins covers no time at which it is over", async () => {
  const event = { id: "back", title: "Nachtdienst", start: "2027-10-31T00:45:00Z", end: "2027-10-31T01:15:00Z" };
  await pages.open(
    scene({ date: "2027-10-31", step: "day", events: [event], remembers: { hourHeight: 100, minute: 0 } }),
    WIDE,
    async (page) => {
      const seen = await page.evaluate(() => {
        const net = document.querySelector(".k2-tcal-net")!.getBoundingClientRect();
        const entry = document.querySelector<HTMLElement>('[data-front] [data-entry="back"]')!;
        const box = entry.getBoundingClientRect();
        const at = (y: number) => ((y - net.top) / net.height) * 1440;
        return { from: at(box.top), to: at(box.bottom), says: entry.innerText };
      });
      expect(seen.from).toBeGreaterThan(165);
      expect(seen.to).toBeLessThan(180);
      expect(seen.says).toContain("02:45");
    },
  );
}, 20_000);

test("a block keeps the same distance to both lines, and a task is a thin line exactly at its time", async () => {
  await pages.open(scene({ events: [...shopEvents(), ...signEvents()], checks: true }), WIDE, async (page) => {
    const at = (selector: string) =>
      page.evaluate((name) => {
        const net = document.querySelector(".k2-tcal-net")!.getBoundingClientRect();
        const box = document.querySelector(`[data-front] ${name}`)!.getBoundingClientRect();
        const px = (value: number) => Math.round((value - net.top) * 10) / 10;
        return {
          top: px(box.top),
          bottom: px(box.bottom),
          border: getComputedStyle(document.querySelector(`[data-front] ${name}`)!).borderTopWidth,
        };
      }, selector);
    // from 13:00 to 15:30 with 52 px an hour: 2 px to the line above, which has 1 px itself, and to the one below
    expect(await at('[data-entry="sketch"]')).toMatchObject({ top: 13 * 52 + 3, bottom: 15.5 * 52 - 2 });
    expect(await at('[data-entry="open-task"]')).toMatchObject({ top: 14 * 52, border: "1px" });
    // its ring checks it off and does not open it
    await page.locator('[data-front] [data-check="open-task"]').click();
    expect(await page.evaluate(() => window.calendarPage.checks.map(({ id, done }) => ({ id, done })))).toEqual([
      { id: "open-task", done: true },
    ]);
    expect(await page.locator(".k2-tcal-window").count()).toBe(0);
  });
}, 20_000);

test("a task close to midnight keeps its line at its time and has its words above it", async () => {
  const times = ["22:00", "23:30", "23:59"];
  const events = times.map((time) => ({ id: time, title: "Abgabe", start: `2027-03-10T${time}`, kind: "task" as const }));
  await pages.open(scene({ events: [...events, { ...events[2]!, id: "alone", start: "2027-03-12T23:59" }] }), WIDE, async (page) => {
    for (const hourHeight of [30, 52, 100, 168]) {
      await page.evaluate((hourHeight) => {
        window.calendarPage.setPlace({ step: "week", date: "2027-03-10", minute: 1440, hourHeight });
      }, hourHeight);
      await settle(page);
      const seen = await page.evaluate(() => {
        const net = document.querySelector(".k2-tcal-net")!.getBoundingClientRect();
        return [...document.querySelectorAll<HTMLElement>("[data-front] .k2-tcal-entry")].map((entry) => {
          const [box, words, style] = [
            entry.getBoundingClientRect(),
            entry.querySelector(".k2-tcal-title")!.getBoundingClientRect(),
            getComputedStyle(entry),
          ];
          const above = style.borderBottomWidth === "1px";
          const [hours, minutes] = (entry.dataset.entry === "alone" ? "23:59" : entry.dataset.entry!).split(":").map(Number);
          const right = ((hours! * 60 + minutes!) / 1440) * net.height;
          return {
            id: entry.dataset.entry!,
            above,
            // px between its line and its time
            away: Math.abs((above ? box.bottom - 1 : box.top) - net.top - right),
            lines: [style.borderTopWidth, style.borderBottomWidth].filter((width) => width === "1px").length,
            inside: box.bottom <= net.bottom + 0.1 && words.top >= box.top - 0.1 && words.bottom <= box.bottom + 0.1,
            left: box.left,
            right: box.right,
            top: box.top,
            bottom: box.bottom,
          };
        });
      });
      expect({ hourHeight, count: seen.length }).toEqual({ hourHeight, count: 4 });
      for (const { id, above, away, lines, inside } of seen) {
        const right = { hourHeight, id, above: id !== "22:00" && (id !== "23:30" || hourHeight < 40), away: 0, lines: 1, inside: true };
        expect({ hourHeight, id, above, away: away <= 1 ? 0 : away, lines, inside }).toEqual(right);
      }
      const over = seen.filter((a) =>
        seen.some((b) => a !== b && a.left < b.right - 0.1 && b.left < a.right - 0.1 && a.top < b.bottom - 0.1 && b.top < a.bottom - 0.1),
      );
      expect({ hourHeight, over }).toEqual({ hourHeight, over: [] });
    }
  });
}, 20_000);

test("the time it is: a strong line today, a fine one over the week, and the label beside it gives way", async () => {
  const labels = (page: Page) =>
    page.evaluate(() => {
      const shown = (element: Element) => getComputedStyle(element).display !== "none" && !element.hasAttribute("data-yields");
      const now = document.querySelector<HTMLElement>(".k2-tcal-times > b")!;
      const box = now.getBoundingClientRect();
      const covered = [...document.querySelectorAll<HTMLElement>(".k2-tcal-times > span")].filter((label) => {
        const other = label.getBoundingClientRect();
        return shown(label) && other.top < box.bottom - 2 && other.bottom > box.top + 2;
      });
      return {
        now: now.hasAttribute("data-shown") ? now.innerText : "",
        gives: [...document.querySelectorAll<HTMLElement>("[data-yields]")].map((one) => one.textContent),
        covered: covered.map((one) => one.textContent),
        inside: now.scrollWidth <= document.querySelector(".k2-tcal-times")!.clientWidth,
      };
    });
  for (const [locale, now, gives, shows, hourHeight] of [
    ["de", "2027-03-10T09:24:00Z", [], "10:24", 52],
    ["de", "2027-03-10T09:05:00Z", ["10:00"], "10:05", 52],
    ["en", "2027-03-10T11:58:00Z", ["12:00 PM"], "12:58", 52],
    // flat hours name every second one only
    ["de", "2027-03-10T08:36:00Z", ["10:00"], "09:36", 24],
    ["de", "2027-03-10T08:44:00Z", ["10:00"], "09:44", 16],
  ] as const) {
    const size = { ...WIDE, height: hourHeight === 52 ? WIDE.height : 500 };
    await pages.open(scene({ locale, now, remembers: { hourHeight } }), size, async (page) => {
      const hour = await page.evaluate(() => document.querySelector(".k2-tcal-net")!.getBoundingClientRect().height / 24);
      expect(hour).toBe(hourHeight);
      const found = await labels(page);
      expect({ now: found.now.slice(0, 5), covered: found.covered, inside: found.inside }).toEqual({
        now: shows,
        covered: [],
        inside: true,
      });
      if (locale === "de") expect(found.gives as string[]).toEqual([...gives]);
      const [strong, fine] = await Promise.all([front(page, ".k2-tcal-now").boundingBox(), front(page, ".k2-tcal-now-week").boundingBox()]);
      expect(Math.round(fine!.width / strong!.width)).toBe(7);
      expect(Math.abs(fine!.y - strong!.y)).toBeLessThanOrEqual(1);
      const today = (await front(page, '.k2-tcal-hour-day[data-day="2027-03-10"]').boundingBox())!;
      expect(Math.abs(strong!.x - today.x)).toBeLessThanOrEqual(1);
      // another week has no time of its own
      await page.mouse.move(600, 400);
      await swing(page, 340);
      await settle(page);
      await settle(page);
      expect(await labels(page)).toMatchObject({ now: "", gives: [] });
      expect(await front(page, ".k2-tcal-now").count()).toBe(0);
    });
  }
}, 30_000);

test("at midnight the time it is goes on in the next day, and the picture stays where it is", async () => {
  const seen = (page: Page) =>
    page.evaluate(() => {
      const shown = document.querySelector(".k2-tcal-hour-page[data-front]")!;
      const line = shown.querySelector<HTMLElement>(".k2-tcal-now");
      return {
        first: shown.querySelector<HTMLElement>("[data-day]")!.dataset.day,
        today: shown.querySelector<HTMLElement>('[aria-current="date"]')?.dataset.day,
        minute: line && Math.round((Number.parseFloat(line.style.top) / 100) * 1440),
        label: document.querySelector(".k2-tcal-times > b")!.hasAttribute("data-shown"),
      };
    });
  for (const { step, now, before, after, next } of [
    {
      step: "week",
      now: "2027-03-10T22:50:00Z",
      before: { first: "2027-03-08", today: "2027-03-10", minute: 1430, label: true },
      after: { first: "2027-03-08", today: "2027-03-11", minute: 10, label: true },
    },
    {
      step: "week",
      now: "2027-03-14T22:50:00Z",
      before: { first: "2027-03-08", today: "2027-03-14", minute: 1430, label: true },
      after: { first: "2027-03-08", today: undefined, minute: null, label: false },
      next: { first: "2027-03-15", today: "2027-03-15", minute: 10, label: true },
    },
    {
      step: "day",
      now: "2027-03-14T22:50:00Z",
      before: { first: "2027-03-14", today: "2027-03-14", minute: 1430, label: true },
      after: { first: "2027-03-14", today: undefined, minute: null, label: false },
      next: { first: "2027-03-15", today: "2027-03-15", minute: 10, label: true },
    },
  ] as const) {
    await pages.open(scene({ step, now, date: before.today, manual: true }), WIDE, async (page) => {
      const run = (ms: number) => page.evaluate((ms) => window.calendarPage.clock!.run(ms), ms);
      await run(1000);
      // settled: the time of the calendar only runs when the test says so
      expect(await seen(page)).toEqual(before);
      await run(1_200_000);
      // settled: as above
      expect(await seen(page)).toEqual(after);
      if (!next) return;
      await page.locator(".k2-tcal-arrow").last().click();
      await run(1000);
      // settled: as above
      expect(await seen(page)).toEqual(next);
    });
  }
}, 30_000);

test("on days when the clocks change every event stands at its time, in every zone", async () => {
  const place = (page: Page, day: string) =>
    page.evaluate((key) => {
      const column = document.querySelector<HTMLElement>(`[data-front] > .k2-tcal-hour-day[data-day="${key}"]`)!;
      const net = document.querySelector(".k2-tcal-net")!.getBoundingClientRect();
      const hours = (element: Element) => {
        const box = element.getBoundingClientRect();
        return [box.top, box.bottom].map((y) => Math.round((((y - net.top) / net.height) * 24 + Number.EPSILON) * 4) / 4);
      };
      const change = column.querySelector<HTMLElement>(".k2-tcal-clock-change");
      return {
        change: change && { kind: change.dataset.kind, hours: hours(change), says: change.title },
        entries: Object.fromEntries(
          [...column.querySelectorAll<HTMLElement>("[data-entry]")].map((one) => [one.dataset.entry, hours(one)]),
        ),
      };
    }, day);
  const cases = [
    {
      timeZone: "Europe/Berlin",
      day: "2027-03-28",
      over: ["2027-03-28T00:30:00Z", "2027-03-28T02:00:00Z"],
      shows: [1.5, 4],
      change: { kind: "missing", hours: [2, 3], says: "Um 2 Uhr springt die Uhr auf 3 Uhr." },
    },
    {
      timeZone: "Europe/Berlin",
      day: "2027-10-31",
      over: ["2027-10-30T23:30:00Z", "2027-10-31T03:00:00Z"],
      shows: [1.5, 4],
      change: { kind: "double", hours: [2, 3], says: "Um 3 Uhr geht die Uhr auf 2 Uhr zurück. Diese Zeit gibt es zweimal." },
    },
    {
      timeZone: "America/New_York",
      day: "2027-03-14",
      over: ["2027-03-14T06:30:00Z", "2027-03-14T08:00:00Z"],
      shows: [1.5, 4],
      change: { kind: "missing", hours: [2, 3], says: "Um 2 Uhr springt die Uhr auf 3 Uhr." },
    },
    {
      timeZone: "Australia/Lord_Howe",
      day: "2027-10-03",
      over: ["2027-10-02T15:00:00Z", "2027-10-02T17:00:00Z"],
      shows: [1.5, 4],
      change: { kind: "missing", hours: [2, 2.5], says: "Um 2 Uhr springt die Uhr auf 2:30 Uhr." },
    },
  ];
  for (const { timeZone, day, over, shows, change } of cases) {
    const events: TimeCalendarEvent[] = [
      { id: "over", title: "Fahrt in der Nacht", start: over[0]!, end: over[1]! },
      { id: "noon", title: "Mittag", start: `${day}T12:00`, end: `${day}T13:00` },
    ];
    await pages.open(scene({ timeZone, date: day, events }), WIDE, async (page) => {
      expect({ timeZone, day, ...(await place(page, day)) }).toEqual({ timeZone, day, change, entries: { over: shows, noon: [12, 13] } });
    });
  }
}, 30_000);

test("days name themselves, the head opens a day, and the keys go through days and hours", async () => {
  await pages.open(scene({ opens: true }), WIDE, async (page) => {
    const now = () =>
      page.evaluate(() => {
        const { entry, hour, day } = (document.activeElement as HTMLElement).dataset;
        return entry ?? (hour === undefined ? document.activeElement!.className : `${day} ${hour}`);
      });
    const cursor = page.locator(".k2-tcal-cursor");
    expect(await cursor.getAttribute("aria-label")).toBe("Mittwoch, 10. März 2027, 09:00");
    expect(await page.getByRole("grid").count()).toBe(1);
    expect(await page.getByRole("columnheader").count()).toBe(7);
    expect(await front(page, '.k2-tcal-hour-day[data-day="2027-03-10"]').getAttribute("aria-current")).toBe("date");
    await cursor.focus();
    await page.keyboard.press("ArrowDown");
    expect(await now()).toBe("2027-03-10 10");
    // over the edge of the week, and back
    for (let at = 0; at < 5; at++) await page.keyboard.press("ArrowRight");
    expect(await now()).toBe("2027-03-15 10");
    await settle(page);
    expect(await page.locator(".k2-tcal-heading h2").innerText()).toBe("15.–21. März 2027");
    await page.keyboard.press("PageUp");
    expect(await now()).toBe("2027-03-08 10");
    // an hour outside the picture comes into it
    for (let at = 0; at < 9; at++) await page.keyboard.press("ArrowUp");
    await settle(page);
    const [box, head] = [(await cursor.boundingBox())!, (await page.locator(".k2-tcal-hours-head").boundingBox())!];
    expect(box.y).toBeGreaterThanOrEqual(head.y + head.height);
    // Tab goes on to the entries of the chosen day
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-front] [data-entry="costs"]')!.focus());
    expect(await front(page, '[data-entry="costs"]').getAttribute("tabindex")).toBe("0");
    expect(await front(page, '[data-entry="stand"]').getAttribute("tabindex")).toBe("-1");
    await page.keyboard.press("ArrowDown");
    expect(await now()).toBe("2027-03-10 2");
    await page.keyboard.press("Space");
    expect(await page.locator(".k2-tcal-window").innerText()).toContain("Kalkulation für den Herbst");
    await page.keyboard.press("Escape");
    expect(await now()).toBe("2027-03-10 2");
    // an entry goes away with its page, and the focus stays with the chosen hour in front
    for (const look of ["block", "bar"]) {
      await front(page, `[data-look="${look}"]`).first().focus();
      await page.keyboard.press("j");
      expect(await now()).toBe("2027-03-17 2");
      await page.keyboard.press("k");
      expect(await now()).toBe("2027-03-10 2");
      await settle(page);
    }
    // the name of a day opens it, and the keys go on there
    await front(page, '[data-open-day="2027-03-12"]').click();
    await settle(page);
    expect(await step(page)).toBe("day");
    expect(await now()).toStartWith("2027-03-12 ");
    await page.keyboard.press("ArrowRight");
    await settle(page);
    expect(await now()).toStartWith("2027-03-13 ");
    // the letters change the step and leave the focus in the calendar
    await page.keyboard.press("2");
    await settle(page);
    expect(await step(page)).toBe("week");
    expect(await now()).toStartWith("2027-03-13 ");
  });
}, 30_000);

test('"+n" beside events and below the heads lists the whole day', async () => {
  const crowd = Array.from({ length: 9 }, (_, at) => ({
    id: `c${at}`,
    title: `Runde ${at}`,
    start: "2027-03-09T10:00",
    end: "2027-03-09T11:30",
  }));
  const whole = Array.from({ length: 7 }, (_, at) => ({ id: `w${at}`, title: `Ganzer Tag ${at}`, start: "2027-03-11", end: "2027-03-12" }));
  await pages.open(scene({ events: [...crowd, ...whole] }), WIDE, async (page) => {
    const list = page.locator(".k2-tcal-window");
    for (const [selector, count, total] of [
      [".k2-tcal-hour-more", 7, 9],
      [".k2-tcal-more", 4, 7],
    ] as const) {
      const more = front(page, selector);
      expect(await more.count()).toBe(1);
      expect(await more.getAttribute("aria-label")).toContain(String(count));
      await more.click();
      expect(await list.locator("[data-entry]").count()).toBe(total);
      await page.keyboard.press("Escape");
      expect(await list.count()).toBe(0);
    }
  });
}, 20_000);

test("a narrow window has no hours, and a wider one gets them", async () => {
  await pages.open(scene(), { width: 540, height: 800 }, async (page) => {
    expect(await page.locator(".k2-tcal-hours").count()).toBe(0);
  });
  await pages.open(scene(), { width: 580, height: 800 }, async (page) => {
    expect(await page.locator(".k2-tcal-hours").count()).toBe(1);
    expect(await page.evaluate(faults)).toEqual([]);
  });
}, 20_000);

test("week and day pass axe, light and dark, with the small card and the list of a day", async () => {
  await pages.open(scene({ events: [...shopEvents(), ...signEvents()], checks: true, opens: true }), WIDE, async (page) => {
    const check = async (state: string) => {
      await settle(page);
      // a card that still fades in has pale words
      await page.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter((animation) => animation.timeline === document.timeline)
            .map((animation) => animation.finished.catch(() => {})),
        ),
      );
      // A short event is as low as its time, and everything is in the list of the day as well.
      const found = await axeFaults(page, ".k2-tcal-hours .k2-tcal-entry, .k2-tcal-more");
      expect({ state, found }).toEqual({ state, found: [] });
    };
    for (const theme of ["light", "dark"]) {
      await page.evaluate((name) => {
        document.body.setAttribute("data-theme", name);
        document.body.style.background = "var(--k2-surface)";
      }, theme);
      await settle(page);
      await check(`${theme}, week`);
      await front(page, '[data-entry="sketch"]').click();
      await check(`${theme}, card`);
      await page.keyboard.press("Escape");
      await front(page, '[data-open-day="2027-03-10"]').click();
      await settle(page);
      await check(`${theme}, day`);
      await page.keyboard.press("2");
      await settle(page);
    }
  });
}, 60_000);
