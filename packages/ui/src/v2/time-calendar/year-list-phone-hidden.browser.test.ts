import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../test/browser";
import { manyEvents, shopEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import type { TimeCalendarEvent, TimeCalendarLoad, TimeCalendarPlace } from "./types";

/**
 * A page hides the calendar whenever it likes, such as in a closed tab of it. Then nothing has a size and the browser
 * scrolls nowhere, so whatever changes meanwhile has to be made up for in the first picture that shows again.
 */
let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const scene = (rest: CalendarScene = {}): CalendarScene => ({ views: "real", date: "2027-03-10", events: shopEvents(), ...rest });
const hide = (page: Page) =>
  page.evaluate(() => {
    document.querySelector<HTMLElement>("#root")!.style.display = "none";
  });
/** Shows the calendar and waits for the first frame that someone sees. */
const show = (page: Page) =>
  page.evaluate(async () => {
    document.querySelector<HTMLElement>("#root")!.style.display = "";
    for (let frame = 0; frame < 2; frame++) await new Promise((done) => requestAnimationFrame(done));
  });
/** What someone sees: title and step, and every day, dot and entry on the screen with its place. */
const picture = (page: Page) =>
  page.evaluate(() => {
    const seen = [document.querySelector<HTMLElement>(".k2-tcal-heading h2")!.innerText];
    seen.push(
      `${document.querySelector<HTMLElement>(".k2-tcal")!.dataset.step} ${document.querySelector(".k2-tcal-today[data-here]") !== null}`,
    );
    const parts = ".k2-tcal-date, .k2-tcal-day, .k2-tcal-dots > i, h3, [data-entry], p";
    for (const element of document.querySelectorAll<HTMLElement>(`.k2-tcal-area :is(${parts})`)) {
      const box = element.getBoundingClientRect();
      const room = element
        .closest(".k2-tcal-year, .k2-tcal-band, .k2-tcal-chosen-list, .k2-tcal-list, .k2-tcal-area")!
        .getBoundingClientRect();
      if (box.width === 0 || box.bottom <= room.top + 1 || box.top >= room.bottom - 1) continue;
      const place = [box.left, box.top, box.width, box.height].map(Math.round).join(" ");
      const says = `${element.dataset.day ?? ""} ${element.innerText.replace(/\s+/g, " ").trim()}`;
      seen.push(`${says} ${place} ${element.dataset.busy ?? "-"} ${element.ariaSelected ?? "-"} ${element.ariaCurrent ?? "-"}`);
    }
    return seen;
  });
const heard = (page: Page) =>
  page.evaluate(() => {
    const { places, ranges, needs } = window.calendarPage;
    return [places.length, ranges.length, needs.length];
  });

type Change = {
  name: string;
  /** Done while the calendar still shows. */
  before?: (page: Page) => Promise<unknown>;
  place?: TimeCalendarPlace;
  events?: TimeCalendarEvent[];
  width?: number;
  weekStart?: 0 | 1;
  /** Hidden, changed and shown again before the browser draws a single frame. */
  atOnce?: boolean;
};
const scroll = (target: string, by: number) => (page: Page) =>
  page.locator(target).evaluate((element, way) => element.scrollBy({ top: way, behavior: "instant" }), by);

const views: { view: string; step: CalendarScene["step"]; width: number; changes: Change[] }[] = [
  {
    view: "year",
    step: "year",
    width: 1126,
    changes: [
      { name: "nothing" },
      { name: "place", place: { step: "year", date: "2029-08-15" } },
      { name: "place, far away", place: { step: "year", date: "2102-02-01" } },
      { name: "place at once", place: { step: "year", date: "2027-05-02" }, atOnce: true },
      { name: "events", events: manyEvents(300) },
      { name: "width", width: 760 },
      { name: "step", place: { step: "list", date: "2027-05-02" } },
      { name: "start of the week", weekStart: 0 },
      { name: "everything", place: { step: "year", date: "2028-11-20" }, events: shopEvents(), width: 1126, weekStart: 1 },
    ],
  },
  {
    view: "year on a phone",
    step: "year",
    width: 390,
    changes: [
      { name: "nothing" },
      { name: "nothing, but rolled", before: scroll(".k2-tcal-year", 700) },
      { name: "place", place: { step: "year", date: "2029-08-15" } },
      { name: "place in the same year", place: { step: "year", date: "2029-01-15" } },
      { name: "place at once", place: { step: "year", date: "2027-12-02" }, atOnce: true },
      { name: "events", events: manyEvents(300) },
      { name: "width", width: 340 },
      { name: "step", place: { step: "month", date: "2027-04-12" } },
      { name: "everything", place: { step: "year", date: "2028-11-20" }, events: shopEvents(), width: 390 },
    ],
  },
  {
    view: "month and week on a phone",
    step: "month",
    width: 390,
    changes: [
      { name: "nothing" },
      { name: "nothing, but rolled", before: scroll(".k2-tcal-band", 46 * 3) },
      { name: "place", place: { step: "month", date: "2029-08-15" } },
      { name: "place, far away", place: { step: "month", date: "2060-02-01" } },
      { name: "place at once", place: { step: "month", date: "2027-03-09" }, atOnce: true },
      { name: "events", events: manyEvents(1500) },
      {
        name: "another day below a list that was scrolled",
        before: scroll(".k2-tcal-chosen-list", 120),
        place: { step: "month", date: "2027-03-11" },
      },
      { name: "width", width: 340 },
      { name: "step", place: { step: "week", date: "2027-04-12" } },
      { name: "place in the week", place: { step: "week", date: "2028-06-01" } },
      { name: "start of the week", weekStart: 0 },
      { name: "everything", place: { step: "month", date: "2027-03-13" }, events: shopEvents(), width: 390, weekStart: 1 },
    ],
  },
  {
    view: "list",
    step: "list",
    width: 1126,
    changes: [
      { name: "nothing" },
      { name: "nothing, but scrolled", before: scroll(".k2-tcal-list", 300) },
      { name: "events", events: manyEvents(300) },
      { name: "place", place: { step: "list", date: "2027-08-15" } },
      { name: "width", width: 390 },
      { name: "step", place: { step: "month", date: "2027-04-12" } },
      { name: "everything", place: { step: "list", date: "2027-04-12" }, events: shopEvents(), width: 1126 },
    ],
  },
];

for (const { view, step, width, changes } of views) {
  test(`${view}: what changes while it is hidden stands in the first picture that shows, and nothing is told or asked before`, async () => {
    const load: TimeCalendarLoad[] = [{ from: "2027-03-01", to: "2027-03-08", state: "loaded" }];
    const size = { width, height: 780, reducedMotion: "reduce" } as const;
    const apply = async (page: Page, { place, events, width, weekStart }: Change) => {
      if (width) await page.setViewportSize({ width, height: 780 });
      await page.evaluate(
        ({ place, events, weekStart }) => {
          if (place) window.calendarPage.setPlace(place);
          if (events) window.calendarPage.setEvents(events);
          if (weekStart !== undefined) window.calendarPage.setWeekStart(weekStart);
        },
        { place, events, weekStart },
      );
    };
    // The same changes in a calendar that shows all the time tell what has to stand there.
    const right: string[][] = [];
    await pages.open(scene({ step, load }), size, async (page) => {
      const rest = async () => {
        await page.waitForTimeout(500);
        await settled(page);
        right.push(await picture(page));
      };
      await rest();
      for (const change of changes) {
        await change.before?.(page);
        await page.waitForTimeout(400);
        await apply(page, change);
        await rest();
      }
    });
    await pages.open(
      scene({ step, load }),
      size,
      async (page) => {
        await page.waitForTimeout(300);
        expect(await heard(page)).toEqual([0, 0, 0]);
        await show(page);
        expect(await picture(page)).toEqual(right[0]!);
        await page.waitForTimeout(500);
        for (const [at, change] of changes.entries()) {
          await change.before?.(page);
          await page.waitForTimeout(400);
          if (change.atOnce) {
            await page.evaluate(async (place) => {
              const root = document.querySelector<HTMLElement>("#root")!;
              root.style.display = "none";
              window.calendarPage.setPlace(place!);
              root.style.display = "";
              for (let frame = 0; frame < 2; frame++) await new Promise((done) => requestAnimationFrame(done));
            }, change.place);
          } else {
            await hide(page);
            const before = await heard(page);
            await apply(page, change);
            await page.waitForTimeout(400);
            expect({ change: change.name, heard: await heard(page) }).toEqual({ change: change.name, heard: before });
            await show(page);
          }
          // settled: the first frame that shows is the subject
          expect({ change: change.name, seen: await picture(page) }).toEqual({ change: change.name, seen: right[at + 1]! });
          await page.waitForTimeout(500);
          await settled(page);
          expect({ change: change.name, later: await picture(page) }).toEqual({ change: change.name, later: right[at + 1]! });
        }
      },
      { early: hide },
    );
  }, 60_000);
}

/** Something that is still on its way when the page hides the calendar. */
const movements = {
  next: (page: Page) =>
    page
      .locator(".k2-tcal-arrow")
      .last()
      .evaluate((button: HTMLElement) => button.click()),
  today: (page: Page) => page.locator(".k2-tcal-today").evaluate((button: HTMLElement) => button.click()),
  wheel: (page: Page) => page.mouse.wheel(0, 260),
  pinch: async (page: Page) => {
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 12);
    await page.keyboard.up("Control");
  },
};
for (const { view, step, width, moves } of [
  { view: "year", step: "year", width: 1126, moves: ["next", "today", "wheel", "pinch"] },
  { view: "year on a phone", step: "year", width: 390, moves: ["next", "today", "wheel"] },
  { view: "month on a phone", step: "month", width: 390, moves: ["next", "today", "wheel"] },
  { view: "list", step: "list", width: 1126, moves: ["today", "wheel"] },
] as const) {
  test(`${view}: hidden in the middle of a movement it stands where that led, and tells of no other place`, async () => {
    const from = (page: Page) => page.evaluate(() => window.calendarPage.calendar!.from());
    const top = (page: Page) => page.evaluate(() => document.querySelector(".k2-tcal-list")?.scrollTop ?? 0);
    /** Close to today, so that the button glides back instead of jumping. */
    const begin = async (page: Page, move: keyof typeof movements) => {
      const date = move !== "today" ? "2027-03-10" : step === "year" ? "2028-03-10" : "2027-04-14";
      await page.evaluate(
        (place) => {
          // The place it was given last is none to go to, so another one comes first.
          window.calendarPage.setPlace({ ...place, date: "2040-01-01" });
          window.calendarPage.setPlace(place);
        },
        { step, date },
      );
      if (step === "list") {
        await page
          .locator(".k2-tcal-list")
          .evaluate((list, to) => list.scrollTo({ top: to, behavior: "instant" }), move === "today" ? 700 : 0);
      }
      await page.waitForTimeout(600);
      await settled(page);
      await page.evaluate(() => window.calendarPage.places.splice(0));
    };
    await pages.open(scene({ step, events: manyEvents(300) }), { width, height: 780 }, async (page) => {
      await page.mouse.move(width / 2, 300);
      for (const move of moves) {
        await begin(page, move);
        const start = [await from(page), await top(page)];
        await movements[move](page);
        await page.waitForTimeout(1500);
        await settled(page);
        const [end, right] = [[await from(page), await top(page)], await picture(page)];
        for (const after of [0, 60, 200]) {
          await begin(page, move);
          await movements[move](page);
          await page.waitForTimeout(after);
          await hide(page);
          await page.waitForTimeout(500);
          const quiet = await page.evaluate(() => window.calendarPage.places.length);
          await page.waitForTimeout(300);
          expect(await page.evaluate(() => window.calendarPage.places.length)).toBe(quiet);
          await show(page);
          // settled: the first frame that shows is the subject
          const first = await picture(page);
          const which = { move, after };
          // What was asked for counts. A wheel leads only as far as it came.
          if (move === "next" || move === "today") expect({ ...which, first }).toEqual({ ...which, first: right });
          await page.waitForTimeout(1500);
          await settled(page);
          expect({ ...which, later: await picture(page) }).toEqual({ ...which, later: first });
          const stands = [await from(page), await top(page)];
          const told = await page.evaluate(() => window.calendarPage.places.map(([place]) => place.from ?? place.date));
          const inside = stands.every((at, axis) => at >= Math.min(start[axis]!, end[axis]!) && at <= Math.max(start[axis]!, end[axis]!));
          expect({ ...which, inside, stands, start, end }).toEqual({ ...which, inside: true, stands, start, end });
          const strange = told.filter((date) => date < "2027-01-01" || date > "2028-12-31");
          expect({ ...which, strange }).toEqual({ ...which, strange: [] });
        }
      }
    });
  }, 90_000);
}

test("a hidden list draws a few days and asks for nothing, however much there is", async () => {
  const drawn = (page: Page) => page.locator("[data-list-day]").count();
  await pages.open(
    scene({ step: "list", events: manyEvents(3000) }),
    { width: 1126 },
    async (page) => {
      await page.waitForTimeout(300);
      expect(await drawn(page)).toBeLessThanOrEqual(12);
    },
    { early: hide },
  );
  // an application with something on every day for years, which answers whatever it is asked
  await pages.open(scene({ step: "list", events: [], load: [] }), { width: 1126 }, async (page) => {
    await page.evaluate(() => {
      const { calendarPage } = window;
      const state = { load: [] as TimeCalendarLoad[], seen: 0 };
      const events: TimeCalendarEvent[] = [];
      const answer = () => {
        const asked = calendarPage.needs.slice(state.seen);
        state.seen = calendarPage.needs.length;
        for (const { range } of asked) {
          const [from, to] = range.split(" ") as [string, string];
          state.load.push({ from, to, state: "loaded" });
          for (let day = Date.parse(from); day < Date.parse(to); day += 86_400_000) {
            const date = new Date(day).toISOString().slice(0, 10);
            events.push({ id: `${date} ${events.length}`, title: "Runde", start: `${date}T10:00`, end: `${date}T11:00` });
          }
        }
        if (asked.length > 0) {
          calendarPage.setEvents([...events]);
          calendarPage.setLoad([...state.load]);
        }
        setTimeout(answer, 20);
      };
      answer();
      Object.assign(window, {
        forget: () => {
          state.load = [];
          calendarPage.setLoad([]);
        },
      });
    });
    await page.waitForFunction(() => document.querySelectorAll("[data-list-day]").length > 10);
    await page.waitForTimeout(600);
    const [asked, days] = [(await heard(page))[2]!, await drawn(page)];
    await hide(page);
    // it reads its events again
    await page.evaluate(() => (window as unknown as { forget: () => void }).forget());
    await page.waitForTimeout(1200);
    expect([(await heard(page))[2], await drawn(page)]).toEqual([asked, days]);
    await show(page);
    await page.waitForFunction((before) => window.calendarPage.needs.length > before, asked);
    await page.waitForTimeout(1000);
    expect((await heard(page))[2]! - asked).toBeLessThanOrEqual(2);
    expect(await page.locator(".k2-tcal-list").getByRole("status").count()).toBe(0);
  });
}, 30_000);
