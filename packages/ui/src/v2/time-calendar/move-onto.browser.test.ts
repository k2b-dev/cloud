import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../test/browser";
import { atRest, atTime, changes, finger, leftovers, nextFrames, soon } from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import type { TimeCalendarEvent } from "./types";

/** An event dropped on others again and again with the real mouse, each time from where it landed before. */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const ROUNDS = 52;
const DAYS = ["2027-03-08", "2027-03-09", "2027-03-10", "2027-03-11", "2027-03-12"];
const two = (value: number) => String(value).padStart(2, "0");
const clock = (minute: number) => `${two(Math.floor(minute / 60))}:${two(minute % 60)}`;
const lehmer = (seed: number) => {
  let state = seed;
  return (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
};

/** Where the held event stands, and whether the pointer finds it there. */
const stands = (page: Page) =>
  // settled: the press right after a drop is the subject, and it meets whatever stands there at that moment
  page.evaluate(() => {
    const all = [...document.querySelectorAll<HTMLElement>("[data-front] [data-entry='hand']")];
    const box = all[0]?.getBoundingClientRect();
    if (!box) return undefined;
    const { left, top, width, height } = box;
    const found = document.elementFromPoint(left + width / 2, top + height / 2);
    const under = found?.closest<HTMLElement>("[data-entry]")?.dataset.entry ?? found?.className;
    return { count: all.length, left, top, width, height, under };
  });

const play = async (others: number, minutes: number, seed: number) => {
  const next = lehmer(seed);
  // On every day so many stand at the same time, and a few more touch them before and after.
  const crowd = DAYS.flatMap((day, at): TimeCalendarEvent[] => [
    ...Array.from({ length: others }, (_, index) => ({
      id: `${day} ${index}`,
      title: `Termin ${index}`,
      start: `${day}T10:00`,
      end: `${day}T${clock(660 + 15 * ((index + at) % 3))}`,
      tone: "zinc" as const,
    })),
    { id: `${day} long`, title: "Langer Termin", start: `${day}T13:00`, end: `${day}T16:00`, tone: "red" },
  ]);
  const hand: TimeCalendarEvent = {
    id: "hand",
    title: "In der Hand",
    start: "2027-03-10T08:00",
    end: `2027-03-10T${clock(480 + minutes)}`,
    tone: "blue",
  };
  const scene = { views: "real", step: "week", date: "2027-03-10", events: [hand, ...crowd], edits: "apply" } satisfies CalendarScene;
  await pages.open(scene, { width: 1126, height: 820 }, async (page) => {
    let was = { day: "2027-03-10", from: 480 };
    const last: string[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      let to = was;
      while (to.day === was.day && to.from === was.from) {
        to = { day: DAYS[next(DAYS.length)]!, from: 540 + 15 * next(9) };
      }
      const box = await stands(page);
      const name = { others, minutes, seed, round, last: last.slice(-3) };
      expect({ ...name, count: box?.count, under: box?.under }).toEqual({ ...name, count: 1, under: "hand" });
      // Anywhere above the last third, which can change the length, and below the first one.
      const { left, top, width, height } = box!;
      const grab = { x: left + 3 + next(Math.max(1, Math.floor(width) - 6)), y: top + height * (0.36 + next(24) / 100) };
      const day = await atTime(page, to.day, to.from / 60, 0);
      const wide = (await atTime(page, to.day, to.from / 60)).x - day.x;
      // In the middle of the column, on its edges, and over its last part, where "+n" stands.
      const across = [wide, 1, 2 * wide - 2, 1.8 * wide][next(4)]!;
      const old = await atTime(page, was.day, was.from / 60, 0);
      const goal = { x: day.x + across, y: grab.y + day.y - old.y };
      const how = {
        from: `${was.day} ${clock(was.from)}`,
        to: `${to.day} ${clock(to.from)}`,
        steps: [1, 2, 6, 25][next(4)]!,
        news: next(4),
        wait: next(3) ? next(200) : 0,
      };
      last.push(JSON.stringify(how));
      const news = () =>
        page.evaluate((round) => {
          const { calendar, setEvents } = window.calendarPage;
          const fresh = calendar!.props.events.filter(({ id }) => id !== "news").map((event) => ({ ...event }));
          setEvents([
            ...fresh,
            { id: "news", title: "Neu dazu", start: `2027-03-1${round % 3}T10:15`, end: `2027-03-1${round % 3}T11:00` },
          ]);
        }, round);
      const told = (await changes(page)).length;
      await page.mouse.move(grab.x, grab.y);
      await page.mouse.down();
      // settled: the press took what lay there at this moment, and that is what counts
      const under = await page.evaluate(({ x, y }) => {
        const found = document.elementFromPoint(x, y);
        return found?.closest<HTMLElement>("[data-entry]")?.dataset.entry ?? found?.className;
      }, grab);
      await page.mouse.move(goal.x, goal.y, { steps: how.steps });
      if (how.news === 1) await news();
      await page.mouse.up();
      if (how.news === 2) await news();
      const expected = [`move hand ${to.day}T${clock(to.from - 60)} ${to.day}T${clock(to.from + minutes - 60)}`];
      const heard = await soon(async () => (await changes(page)).slice(told), expected);
      expect({ ...name, how, under, told: heard }).toEqual({ ...name, how, under: "hand", told: expected });
      if (how.wait) await page.waitForTimeout(how.wait);
      was = to;
    }
    await nextFrames(page);
    expect(await leftovers(page)).toEqual([]);
  });
};

for (const [others, minutes, seed] of [
  [1, 30, 101],
  [2, 60, 103],
  [3, 30, 107],
  [6, 45, 109],
  [6, 15, 113],
] as const) {
  test(
    `an event of ${minutes} minutes dropped on ${others} others stands there every time, and the next press takes it`,
    () => play(others, minutes, seed),
    90_000,
  );
}

test("a held finger drops an event on six others, and takes it again at once", async () => {
  const day = "2027-03-10";
  const others = Array.from({ length: 6 }, (_, at) => ({
    id: `other ${at}`,
    title: `Termin ${at}`,
    start: `${day}T10:00`,
    end: `${day}T11:00`,
  }));
  const events: TimeCalendarEvent[] = [
    { id: "hand", title: "In der Hand", start: `${day}T08:00`, end: `${day}T08:30`, tone: "blue" },
    ...others,
  ];
  for (const step of ["day", "week"] as const) {
    // The narrowest picture that has hours.
    await pages.open({ views: "real", step, date: day, events, edits: "apply" }, { width: 700, height: 780, touch: true }, async (page) => {
      let was = 480;
      for (const to of [600, 615, 480, 630, 600, 645, 540, 600]) {
        const box = await stands(page);
        expect({ step, to, count: box?.count, under: box?.under }).toEqual({ step, to, count: 1, under: "hand" });
        const from = { x: box!.left + box!.width / 2, y: box!.top + box!.height / 2 };
        const [old, goal] = [await atTime(page, day, was / 60), await atTime(page, day, to / 60)];
        const at = { x: goal.x, y: from.y + goal.y - old.y };
        const told = (await changes(page)).length;
        await finger(page, "pointerdown", from);
        await page.waitForTimeout(420);
        await finger(page, "pointermove", at);
        await finger(page, "pointerup", at);
        const expected = [`move hand ${day}T${clock(to - 60)} ${day}T${clock(to - 30)}`];
        expect({ step, to, told: await soon(async () => (await changes(page)).slice(told), expected) }).toEqual({
          step,
          to,
          told: expected,
        });
        was = to;
      }
      expect(await leftovers(page)).toEqual([]);
    });
  }
}, 60_000);

test("a task dropped on a full time stays in view when its own ring is clicked", async () => {
  const day = "2027-03-11";
  const events: TimeCalendarEvent[] = [
    { id: "hand", title: "Rechnung prüfen", start: "2027-03-10T08:00", kind: "task" },
    ...Array.from({ length: 5 }, (_, at) => ({ id: `other ${at}`, title: `Termin ${at}`, start: `${day}T10:00`, end: `${day}T11:00` })),
  ];
  const scene = { views: "real", step: "week", date: "2027-03-10", events, edits: "apply", checks: true } satisfies CalendarScene;
  await pages.open(scene, { width: 1126, height: 820 }, async (page) => {
    const box = (await stands(page))!;
    const [old, goal] = [await atTime(page, "2027-03-10", 8, 0), await atTime(page, day, 10, 0)];
    const from = { x: box.left + 50, y: box.top + box.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + goal.x - old.x, from.y + goal.y - old.y, { steps: 6 });
    await page.mouse.up();
    await nextFrames(page);
    const shown = () =>
      page.locator("[data-front] [data-entry]").evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.entry));
    const before = await shown();
    expect([before.includes("hand"), await page.locator("[data-front] .k2-tcal-hour-more").count()]).toEqual([true, 1]);
    // settled: the task was just put there, and nothing moves afterwards
    const ring = (await page.locator("[data-front] [data-check='hand']").boundingBox())!;
    await page.mouse.click(ring.x + ring.width / 2, ring.y + ring.height / 2);
    await nextFrames(page);
    const heard = await page.evaluate(() => window.calendarPage.checks.map(({ id, done }) => `${id} ${done}`));
    expect([heard, await shown()]).toEqual([["hand true"], before]);
    expect(await page.locator("[data-front] [data-entry='hand']").getAttribute("data-done")).toBe("");
  });
}, 20_000);

test("the edges that change a length take at most a third of the height, at every height of the hours", async () => {
  const day = "2027-03-10";
  // Each begins a little later in its hour, so that they lie differently between the pixels.
  const lengths = [15, 20, 30, 40, 45, 50, 60, 75, 90];
  const events = lengths.flatMap((length, at): TimeCalendarEvent[] =>
    ["2027-03-09", day, "2027-03-11"].map((date, nr) => {
      const from = at * 120 + 5 + nr * 10;
      return { id: `${length} ${date}`, title: "Termin", start: `${date}T${clock(from)}`, end: `${date}T${clock(from + length)}` };
    }),
  );
  await pages.open({ views: "real", step: "week", date: day, events, edits: "apply" }, { width: 1126, height: 820 }, async (page) => {
    for (const hourHeight of [undefined, 16, 21, 27, 33, 38.5, 47, 60.3, 90, 168]) {
      if (hourHeight) {
        await page.evaluate(({ date, hourHeight }) => window.calendarPage.setPlace({ step: "week", date, hourHeight, minute: 0 }), {
          date: day,
          hourHeight,
        });
        await atRest(page);
      }
      const found = await page.evaluate(() => {
        const wrong: string[] = [];
        let [seen, pulled] = [0, 0];
        const scroller = document.querySelector<HTMLElement>(".k2-tcal-hours-scroll")!;
        for (const entry of document.querySelectorAll<HTMLElement>("[data-front] [data-entry]")) {
          entry.scrollIntoView({ block: "center" });
          const { left, top, bottom, width, height } = entry.getBoundingClientRect();
          for (const step of [1, 0.25]) {
            const rows = { all: 0, start: 0, end: 0 };
            for (let y = Math.floor(top) - 2; y < bottom + 2; y += step) {
              const at = document.elementFromPoint(left + width / 2, y);
              if (at?.closest("[data-entry]") !== entry) continue;
              rows.all++;
              const grip = at.closest<HTMLElement>("[data-grip]")?.dataset.grip;
              if (grip === "start" || grip === "end") rows[grip]++;
            }
            seen++;
            if (rows.end > 0) pulled++;
            const edges = (rows.start + rows.end) * 3 > rows.all;
            // From 30 px on both ends can be pulled, from 15 px on the lower one, and none below that.
            const there = [rows.start > 0, rows.end > 0].join() === [height >= 30, height >= 15].join();
            if (edges || !there) wrong.push(`${entry.dataset.entry} ${height} px, step ${step}: ${JSON.stringify(rows)}`);
          }
        }
        scroller.scrollTop = 0;
        return { wrong, seen, pulled: pulled > 0 };
      });
      expect({ hourHeight, ...found }).toEqual({ hourHeight, wrong: [], seen: 54, pulled: true });
    }
  });
}, 60_000);
