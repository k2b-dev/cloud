import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../test/browser";
import { shopEvents, signEvents } from "../../../test/time-calendar-events";
import {
  atRest,
  atTime,
  boxes,
  changes,
  drag,
  inDay,
  inside,
  leftovers,
  newWindow,
  nextFrames,
  pageOfHours,
  pieces,
  pinchAt,
  pull,
  runClock,
  soon,
  toast,
  toastOrLeaving,
} from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";

/** Moving an entry and changing its length, in the band and in the hours. */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const scene = (rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  step: "month",
  date: "2027-03-10",
  events: shopEvents(),
  edits: "apply",
  ...rest,
});
const week = (rest: CalendarScene = {}) => scene({ step: "week", ...rest });
const ghost = (page: Page) => page.locator(".k2-tcal-ghost");
/** In which day of the band an entry begins. */
const dayOf = (page: Page, id: string) =>
  page
    .locator(`.k2-tcal-area [data-entry="${id}"]`)
    .first()
    .evaluate((link) => link.closest<HTMLElement>("[data-day]")!.dataset.day);

test("an entry in the band moves by whole days, and stands there in the same frame", async () => {
  await pages.open(scene({ edits: "wait" }), WIDE, async (page) => {
    const from = await inside(page, "tour");
    await pull(page, from, await inDay(page, "2027-03-18"));
    expect(await ghost(page).innerText()).toBe("Rundgang durch das Lager\nDo, 18. März, 09:30");
    expect(
      await page
        .locator('[data-entry="tour"]')
        .first()
        .evaluate((link) => getComputedStyle(link).opacity),
    ).toBe("0.35");
    // the area of the target lies inside of its day
    const [cell] = await boxes(page, '[data-day="2027-03-18"]');
    const [mark] = await boxes(page, ".k2-tcal-mark");
    expect([mark!.left - cell!.left, mark!.top - cell!.top, cell!.right - mark!.right, cell!.bottom - mark!.bottom]).toEqual([2, 1, 1, 1]);
    // What stands there right after letting go, before the browser draws again.
    await page.evaluate(() => {
      document.querySelector(".k2-tcal")!.addEventListener("pointerup", () => {
        const link = document.querySelector('.k2-tcal-area [data-entry="tour"]')!;
        Reflect.set(window, "after", link.closest<HTMLElement>("[data-day]")!.dataset.day);
      });
    });
    await page.mouse.up();
    expect(await page.evaluate(() => Reflect.get(window, "after"))).toBe("2027-03-18");
    expect(await leftovers(page)).toEqual([]);
    expect(await changes(page)).toEqual(["move tour 2027-03-18T08:30 2027-03-18T09:15"]);
    expect(await toast(page).innerText()).toContain("„Rundgang durch das Lager“ verschoben: Do, 18. März, 09:30–10:15");
    // no click follows
    expect(await page.locator(".k2-tcal-window").count()).toBe(0);
    // it stays while the server thinks, and others can be moved meanwhile
    await drag(page, await inside(page, "lunch"), await inDay(page, "2027-03-19"));
    expect(await dayOf(page, "tour")).toBe("2027-03-18");
    expect(await dayOf(page, "lunch")).toBe("2027-03-19");
    await page.evaluate(() => window.calendarPage.changes[1]!.answer());
    await page.evaluate(() => window.calendarPage.changes[0]!.answer());
    await nextFrames(page);
    expect([await dayOf(page, "tour"), await dayOf(page, "lunch")]).toEqual(["2027-03-18", "2027-03-19"]);
  });
}, 30_000);

test("a bar is held at the day where it was taken, over the edge of a week as well", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    // from its fourth day, the 14th, to the 19th
    const first = (await pieces(page, "holidays"))[0]!;
    await pull(page, { x: first.right - 20, y: first.top + 10 }, await inDay(page, "2027-03-19"));
    expect(await ghost(page).innerText()).toBe("Ferien\n16.–22. März");
    expect((await boxes(page, ".k2-tcal-mark")).length).toBe(2);
    await page.mouse.up();
    expect(await changes(page)).toEqual(["move holidays 2027-03-15T23:00 2027-03-22T23:00 all day"]);
    // at its old place nothing happens
    const now = (await pieces(page, "holidays"))[0]!;
    await pull(page, { x: now.left + 20, y: now.top + 10 }, await inDay(page, "2027-03-24"));
    await page.mouse.move(now.left + 24, now.top + 60);
    await page.mouse.up();
    expect((await changes(page)).length).toBe(1);
    expect(await leftovers(page)).toEqual([]);
  });
}, 30_000);

test("an entry in the hours moves in quarters of an hour and stays in its day", async () => {
  await pages.open(week(), WIDE, async (page) => {
    const from = await inside(page, "costs", 30);
    const start = await atTime(page, "2027-03-10", 9.5);
    const to = await atTime(page, "2027-03-11", 14.3, 30);
    await pull(page, from, { x: to.x, y: to.y + from.y - start.y });
    expect(await ghost(page).innerText()).toContain("14:15–15:45");
    await page.mouse.up();
    expect(await changes(page)).toEqual(["move costs 2027-03-11T13:15 2027-03-11T14:45"]);
    const midnight = await atTime(page, "2027-03-11", 24);
    await pull(page, await inside(page, "costs", 30), { x: midnight.x, y: 815 });
    await page.waitForFunction(() => document.querySelector(".k2-tcal-ghost")?.textContent?.includes("22:30–00:00"));
    await page.mouse.up();
    expect((await changes(page)).at(-1)).toBe("move costs 2027-03-11T21:30 2027-03-11T23:00");
    // one for whole days goes by days, over the hours as well
    const bar = (await pieces(page, "offers"))[0]!;
    await drag(page, { x: bar.left + 20, y: bar.top + 10 }, await atTime(page, "2027-03-12", 12));
    expect((await changes(page)).at(-1)).toBe("move offers 2027-03-11T23:00 2027-03-13T23:00 all day");
    expect(await leftovers(page)).toEqual([]);
  });
}, 30_000);

test("Escape and a lost pointer put it back, and letting go afterwards does nothing", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const from = await inside(page, "tour");
    await pull(page, from, await inDay(page, "2027-03-18"));
    await page.keyboard.press("Escape");
    expect(await soon(() => leftovers(page), [])).toEqual([]);
    await page.mouse.up();
    expect(await changes(page)).toEqual([]);
    expect(await toastOrLeaving(page).count()).toBe(0);
    await pull(page, from, await inDay(page, "2027-03-18"));
    await page.evaluate(() =>
      document.querySelector(".k2-tcal")!.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1, bubbles: true })),
    );
    expect(await soon(() => leftovers(page), [])).toEqual([]);
    await page.mouse.up();
    expect(await changes(page)).toEqual([]);
    // the next click counts again
    await page.mouse.click(from.x, from.y);
    expect(await page.locator(".k2-tcal-window h4").innerText()).toBe("Rundgang durch das Lager");
  });
}, 30_000);

test("over the edge of the hours an event lands in the week that shows, and that is what gets saved", async () => {
  await pages.open(week({ manual: true }), WIDE, async (page) => {
    const before = await pageOfHours(page);
    const block = (await pieces(page, "costs"))[0]!;
    const from = { x: block.left + 30, y: block.top + 12 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(WIDE.width + 60, from.y, { steps: 12 });
    await runClock(page, 50);
    await page.waitForTimeout(400);
    // nothing turns before its time has come, and then exactly one page
    expect(await pageOfHours(page)).toEqual(before);
    await runClock(page, 850);
    await page.mouse.move(from.x, from.y, { steps: 4 });
    await runClock(page, 700);
    expect(await pageOfHours(page)).toMatchObject({ from: before.from + 7, left: before.left });
    await page.mouse.up();
    await runClock(page, 50);
    expect(await changes(page)).toEqual(["move costs 2027-03-17T08:30 2027-03-17T10:00"]);
    expect([await dayOf(page, "costs"), await leftovers(page), (await pageOfHours(page)).from]).toEqual([
      "2027-03-17",
      [],
      before.from + 7,
    ]);
  });
}, 20_000);

test("the ends of a bar and of a block can be pulled, never past the shortest length", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const bar = (await pieces(page, "offers"))[0]!;
    await pull(page, { x: bar.right - 4, y: bar.top + 10 }, await inDay(page, "2027-03-18"));
    expect(await page.locator(".k2-tcal-note").innerText()).toBe("10 Tage");
    // drawn in its new length in its own lane
    const drawn = await boxes(page, ".k2-tcal-entry[data-drawn]");
    expect(drawn.map(({ top }) => top)).toEqual([bar.top, expect.any(Number)]);
    await page.mouse.up();
    expect(await changes(page)).toEqual(["resize offers 2027-03-08T23:00 2027-03-18T23:00 all day"]);
    expect(await leftovers(page)).toEqual([]);
    // a piece that goes on has no grip there
    expect(await page.locator('.k2-tcal-area [data-entry="offers"][data-after] [data-grip="end"]').count()).toBe(0);
    await drag(page, { x: bar.left + 4, y: bar.top + 10 }, await inDay(page, "2027-03-26"));
    expect((await changes(page)).at(-1)).toBe("resize offers 2027-03-17T23:00 2027-03-18T23:00 all day");
  });
  await pages.open(week(), WIDE, async (page) => {
    const block = (await pieces(page, "costs"))[0]!;
    // The end goes as far as the pointer does, from wherever its handle was taken.
    const [end, to] = [await atTime(page, "2027-03-10", 11), await atTime(page, "2027-03-10", 12.6)];
    await pull(page, { x: block.left + 40, y: block.bottom - 3 }, { x: to.x, y: block.bottom - 3 + to.y - end.y });
    expect(await page.locator(".k2-tcal-entry[data-drawn]").innerText()).toContain("09:30–12:30");
    await page.mouse.up();
    expect(await changes(page)).toEqual(["resize costs 2027-03-10T08:30 2027-03-10T11:30"]);
    const now = (await pieces(page, "costs"))[0]!;
    await drag(page, { x: now.left + 40, y: now.top + 2 }, await atTime(page, "2027-03-12", 18));
    expect((await changes(page)).at(-1)).toBe("resize costs 2027-03-10T11:15 2027-03-10T11:30");
    expect(await leftovers(page)).toEqual([]);
  });
}, 30_000);

test("an event beside the quarters of an hour keeps its times when it is put back or only trembles", async () => {
  const events = [
    { id: "call", title: "Rückruf", start: "2027-03-10T09:10", end: "2027-03-10T10:50" },
    { id: "task", title: "Ablage", kind: "task" as const, start: "2027-03-11T09:20" },
    { id: "night", title: "Nachtdienst", start: "2027-03-12T08:40", end: "2027-03-13T02:20" },
  ];
  await pages.open(week({ events }), WIDE, async (page) => {
    const tremble = async (from: { x: number; y: number }) => {
      for (const [dx, dy] of [
        [5, 0],
        [0, 5],
        [0, -5],
        [6, 0],
      ] as const) {
        await pull(page, from, { x: from.x + dx, y: from.y + dy });
        // the last one goes away and exactly back
        if (dx === 6) await page.mouse.move(from.x, from.y);
        await page.mouse.up();
        await nextFrames(page);
      }
    };
    for (const id of ["call", "task", "night"]) {
      const box = (await pieces(page, id))[0]!;
      await tremble({ x: box.left + 30, y: box.top + Math.min(box.height / 2, 30) });
    }
    const call = (await pieces(page, "call"))[0]!;
    await tremble({ x: call.left + 40, y: call.top + 3 });
    await tremble({ x: call.left + 40, y: call.bottom - 3 });
    expect([await changes(page), await toastOrLeaving(page).count(), await leftovers(page)]).toEqual([[], 0, []]);
    // sideways it keeps its time, and up or down it goes to the quarters
    const from = { x: call.left + 30, y: call.top + 30 };
    const there = await atTime(page, "2027-03-09", 9, 30);
    await drag(page, from, { x: there.x, y: from.y + 2 });
    expect(await changes(page)).toEqual(["move call 2027-03-09T08:10 2027-03-09T09:50"]);
    const now = (await pieces(page, "call"))[0]!;
    const hour = (await atTime(page, "2027-03-09", 10)).y - (await atTime(page, "2027-03-09", 9)).y;
    await drag(page, { x: now.left + 30, y: now.top + 30 }, { x: now.left + 30, y: now.top + 30 + (hour * 35) / 60 });
    expect((await changes(page)).at(-1)).toBe("move call 2027-03-09T08:45 2027-03-09T10:25");
  });
}, 30_000);

test("an event keeps its time when the application takes the hours away during the movement", async () => {
  const events = [{ id: "call", title: "Rückruf", start: "2027-03-10T09:30", end: "2027-03-10T10:30" }];
  await pages.open(week({ events }), WIDE, async (page) => {
    const box = (await pieces(page, "call"))[0]!;
    await pull(page, { x: box.left + 30, y: box.top + 20 }, await atTime(page, "2027-03-11", 14));
    await page.evaluate(() => window.calendarPage.setSteps(["month"]));
    await page.locator(".k2-tcal-band").waitFor();
    await nextFrames(page);
    const there = await inDay(page, "2027-03-18");
    await page.mouse.move(there.x, there.y, { steps: 3 });
    await nextFrames(page);
    expect(await ghost(page).innerText()).toContain("Do, 18. März, 09:30");
    await page.mouse.up();
    await nextFrames(page);
    expect([await changes(page), await leftovers(page)]).toEqual([["move call 2027-03-18T08:30 2027-03-18T09:30"], []]);
  });
  // the same for its length and for something new: what was reached last stays
  await pages.open(week({ events }), WIDE, async (page) => {
    const box = (await pieces(page, "call"))[0]!;
    const [free, until, end] = [
      await atTime(page, "2027-03-12", 14.1),
      await atTime(page, "2027-03-12", 16),
      await atTime(page, "2027-03-10", 12),
    ];
    const goes = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await page.evaluate(() => window.calendarPage.setSteps(undefined));
      await page.evaluate(() => window.calendarPage.setPlace({ step: "week", date: "2027-03-10" }));
      await atRest(page);
      await pull(page, from, to);
      await page.evaluate(() => window.calendarPage.setSteps(["month"]));
      await page.locator(".k2-tcal-band").waitFor();
      await nextFrames(page);
      await page.mouse.up();
      await nextFrames(page);
    };
    await goes(free, until);
    expect((await newWindow(page))?.when).toBe("Fr, 12. März, 14:00–16:00");
    await page.keyboard.press("Escape");
    await goes({ x: box.left + 40, y: box.bottom - 3 }, end);
    // a length is what the person saw last, and without hours it is the one it had
    expect([await changes(page), await soon(() => leftovers(page), [])]).toEqual([[], []]);
  });
}, 30_000);

test("an event can be taken again at once, while it still glides back or two fingers have just zoomed", async () => {
  await pages.open(week(), WIDE, async (page) => {
    const [from, to] = [await inside(page, "tour", 30), await inside(page, "lunch", 30)];
    await pull(page, from, { x: from.x - 300, y: from.y + 200 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    // right away, so it is still on its way back
    await page.mouse.move(to.x, to.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y + 90, { steps: 4 });
    await page.waitForTimeout(300);
    expect([await ghost(page).count(), await page.locator('[data-entry="lunch"][data-carried="move"]').count()]).toEqual([1, 1]);
    await page.mouse.up();
    await nextFrames(page);
    expect([(await changes(page)).length, await leftovers(page)]).toEqual([1, []]);
  });
  await pages.open(scene(), WIDE, async (page) => {
    const at = await inDay(page, "2027-03-17");
    await page.mouse.move(at.x, at.y);
    await pinchAt(page, at, 1.4, 4);
    const from = await inside(page, "tour");
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 12, from.y + 6, { steps: 3 });
    await atRest(page);
    const said = await ghost(page).innerText();
    await page.mouse.move(from.x + 14, from.y + 6);
    await nextFrames(page);
    // the picture does not turn below what is held, so it says the same for as long as the hand keeps still
    expect(await ghost(page).innerText()).toBe(said);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect([await changes(page), await soon(() => leftovers(page), [])]).toEqual([[], []]);
  });
}, 30_000);

test("the ring of a task checks it off and never drags it, and the task itself moves", async () => {
  await pages.open(scene({ events: signEvents(), checks: true }), WIDE, async (page) => {
    const [ring] = await boxes(page, '.k2-tcal-area [data-check="open-task"]');
    const at = { x: ring!.left + ring!.width / 2, y: ring!.top + ring!.height / 2 };
    const asked = () => page.evaluate(() => window.calendarPage.checks.map(({ id }) => id));
    await pull(page, at, await inDay(page, "2027-03-18"));
    expect(await leftovers(page)).toEqual([]);
    await page.mouse.up();
    await nextFrames(page);
    expect([await changes(page), await asked(), await newWindow(page)]).toEqual([[], [], undefined]);
    await page.mouse.click(at.x, at.y);
    expect(await soon(asked, ["open-task"])).toEqual(["open-task"]);
    await drag(page, await inside(page, "open-task"), await inDay(page, "2027-03-18"));
    expect(await changes(page)).toEqual(["move open-task 2027-03-18T13:00 2027-03-18T13:00"]);
  });
}, 20_000);

test("the mark of a task shows the place that it gets, also just before midnight", async () => {
  const task = { id: "late", title: "Kasse", kind: "task" as const, start: "2027-03-10T21:00" };
  for (const hour of [21.5, 23, 23.75]) {
    await pages.open(week({ events: [task] }), WIDE, async (page) => {
      await page.locator(".k2-tcal-hours-scroll").evaluate((scroll) => {
        scroll.scrollTop = scroll.scrollHeight;
      });
      await atRest(page);
      const [from, to] = [await atTime(page, "2027-03-10", 21), await atTime(page, "2027-03-11", hour)];
      await pull(page, { x: from.x, y: from.y + 6 }, { x: to.x, y: to.y + 6 });
      const [mark] = await boxes(page, ".k2-tcal-mark");
      await page.mouse.up();
      await nextFrames(page);
      expect({ hour, mark }).toEqual({ hour, mark: (await pieces(page, "late"))[0] });
    });
  }
}, 30_000);

test("who may not change anything sees no sign of it", async () => {
  await pages.open(scene({ edits: undefined, events: [...shopEvents(), ...signEvents()] }), WIDE, async (page) => {
    expect(await page.locator("[data-grip], [data-movable]").count()).toBe(0);
    await drag(page, await inside(page, "tour"), await inDay(page, "2027-03-18"));
    expect([await dayOf(page, "tour"), await page.locator(".k2-tcal-ghost").count()]).toEqual(["2027-03-13", 0]);
    await drag(page, await inDay(page, "2027-03-23"), await inDay(page, "2027-03-25"));
    await page.mouse.dblclick((await inDay(page, "2027-03-25")).x, (await inDay(page, "2027-03-25")).y);
    expect(await page.locator(".k2-tcal-plus, .k2-tcal-window").count()).toBe(0);
    expect(await leftovers(page)).toEqual([]);
  });
  // a single event can be closed to this person while the others are open
  const events = shopEvents().map((event) => (event.id === "offers" ? { ...event, can: { move: false, resize: false } } : event));
  await pages.open(scene({ events }), WIDE, async (page) => {
    const signs = (id: string) => page.locator(`.k2-tcal-area [data-entry="${id}"]:is([data-movable], :has([data-grip]))`).count();
    expect([await signs("offers"), (await signs("holidays")) > 0]).toEqual([0, true]);
    await drag(page, await inside(page, "offers", 60), await inDay(page, "2027-03-18"));
    expect([await changes(page), await leftovers(page)]).toEqual([[], []]);
  });
}, 30_000);

test("the picture rolls on at its edges, and what is held keeps its length", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const [band] = await boxes(page, ".k2-tcal-band");
    const from = await inside(page, "holidays", 20);
    await pull(page, from, { x: from.x, y: band!.bottom - 8 });
    await page.waitForFunction(() => window.calendarPage.calendar!.from() >= 20906, undefined, { timeout: 8000 });
    // it goes on without any movement of the pointer, and everything about it stays readable
    const [box] = await boxes(page, ".k2-tcal-ghost");
    expect(box!.bottom <= WIDE.height && box!.right <= WIDE.width).toBe(true);
    await page.mouse.move(from.x, band!.top + 300);
    // it comes to rest at the very week that it was rolling to
    await page.waitForFunction(
      (top) => {
        const first = [...document.querySelectorAll<HTMLElement>(".k2-tcal-band [data-day]")].find(
          (day) => Math.abs(day.getBoundingClientRect().top - top) < 1.5,
        );
        return first && Date.parse(first.dataset.day!) / 864e5 === window.calendarPage.calendar!.from();
      },
      band!.top,
      { timeout: 5000 },
    );
    const rest = await page.locator(".k2-tcal-band").evaluate((band) => {
      const row = Number.parseFloat(band.style.gridAutoRows);
      return Math.abs(band.scrollTop - Math.round(band.scrollTop / row) * row);
    });
    expect(rest).toBeLessThan(1);
    // where it stands now is where it lands: how far it rolled depends on the machine
    const day = await page.evaluate(
      ({ x, y }) =>
        document
          .elementsFromPoint(x, y)
          .map((element) => element.closest<HTMLElement>("[data-day]")?.dataset.day)
          .find(Boolean)!,
      { x: from.x, y: band!.top + 300 },
    );
    await page.mouse.up();
    const [, , start, end] = (await changes(page))[0]!.split(" ");
    expect(Date.parse(`${end}Z`) - Date.parse(`${start}Z`)).toBeGreaterThanOrEqual(7 * 864e5 - 36e5);
    const first = Date.parse(`${start!.slice(0, 10)}Z`);
    expect([first <= Date.parse(`${day}Z`), Date.parse(`${end!.slice(0, 10)}Z`) >= Date.parse(`${day}Z`)]).toEqual([true, true]);
    expect(day > "2027-03-28").toBe(true);
    expect(await leftovers(page)).toEqual([]);
  });
  await pages.open(week(), WIDE, async (page) => {
    const bar = (await pieces(page, "offers"))[0]!;
    const to = (await boxes(page, '.k2-tcal-heads[data-front] [data-day="2027-03-10"]'))[0]!.left + 40;
    await pull(page, { x: bar.left + 20, y: bar.top + 10 }, { x: WIDE.width - 4, y: bar.top + 10 });
    await page.waitForFunction(() => window.calendarPage.calendar!.from() >= 20892, undefined, { timeout: 5000 });
    await page.mouse.move(to, bar.top + 10);
    await atRest(page);
    await page.mouse.up();
    // a Wednesday of a later week: how many pages it turned depends on the machine
    const [what, id, start] = (await changes(page))[0]!.split(" ");
    expect([what, id, new Date(`${start}Z`).getUTCDay(), start! > "2027-03-16"]).toEqual(["move", "offers", 2, true]);
    expect(await leftovers(page)).toEqual([]);
  });
}, 40_000);
