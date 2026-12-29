import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../test/browser";
import { manyEvents, shopEvents, signEvents } from "../../../test/time-calendar-events";
import { atRest, atTime, boxes, changes, inDay, inside, newWindow, nextFrames, pinchAt, runClock } from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";

/** What shows until the application has a new event, the menus, and clicks while others change something. */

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
const dayOf = (page: Page, id: string) =>
  page
    .locator(`.k2-tcal-area [data-entry="${id}"]`)
    .first()
    .evaluate((link) => link.closest<HTMLElement>("[data-day]")!.dataset.day);
const answer = (page: Page, at: number, value?: boolean) =>
  page.evaluate(({ at, value }) => window.calendarPage.changes[at]!.answer(value), { at, value });
const focused = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement).dataset.entry);

test("a new event stands there exactly once until the application's own one is there", async () => {
  const ways = [
    ["other", "yes", "own"],
    ["yes", "other", "own"],
    ["own", "other", "yes"],
  ] as const;
  for (const step of ["month", "week"] as const) {
    await pages.open(scene({ step, edits: "late" }), WIDE, async (page) => {
      /** From now on, how many entries with this title every frame shows. */
      const watch = (title: string) =>
        page.evaluate((title) => {
          const counts: number[] = [];
          Reflect.set(window, "counts", counts);
          const look = () => {
            if (Reflect.get(window, "counts") !== counts) return;
            const links = [...document.querySelectorAll<HTMLElement>(".k2-tcal-area [data-entry]")].filter(
              (link) => !link.closest("[aria-hidden='true']") && link.querySelector(".k2-tcal-title")?.textContent === title,
            );
            counts.push(new Set(links.map((link) => link.dataset.entry)).size);
            requestAnimationFrame(look);
          };
          look();
        }, title);
      const does = (what: (typeof ways)[number][number], title: string, nr: number) =>
        page.evaluate(
          ({ what, title, nr }) => {
            const { calendar, changes, setEvents } = window.calendarPage;
            const { start, end, allDay, answer } = changes.at(-1)!;
            if (what === "yes") return answer(nr % 2 ? { id: `own ${nr}` } : undefined);
            const own = { id: `own ${nr}`, title, start, end, allDay };
            const other = { id: `other ${nr}`, title: "Von nebenan", start: "2027-03-08" };
            setEvents([...calendar!.props.events, what === "own" ? own : other]);
          },
          { what, title, nr },
        );
      let nr = 0;
      for (const way of ways) {
        const day = ["2027-03-09", "2027-03-11", "2027-03-12"][nr]!;
        const to = step === "month" ? await inDay(page, `2027-03-${22 + nr}`) : await atTime(page, day, 17);
        const title = `Neu ${nr}`;
        await page.mouse.dblclick(to.x, to.y);
        await page.keyboard.type(title);
        await page.keyboard.press("Enter");
        await nextFrames(page);
        await watch(title);
        for (const what of way) {
          await does(what, title, nr);
          await nextFrames(page);
        }
        const counts = await page.evaluate(() => [...new Set(Reflect.get(window, "counts") as number[])]);
        expect({ step, way, counts }).toEqual({ step, way, counts: [1] });
        expect(await dayOf(page, `own ${nr}`)).toBeDefined();
        nr++;
      }
    });
  }
}, 60_000);

test("what is still being saved only shows, and the application never hears of an id it did not give", async () => {
  /** Tries everything that would tell the application something about an entry, and says what it heard. */
  const tried = async (page: Page, id: string) => {
    const before = (await changes(page)).length;
    const link = page.locator(`.k2-tcal-area [data-entry="${id}"]`).first();
    await link.focus();
    await page.keyboard.press("Space");
    await nextFrames(page);
    await page.keyboard.press("Escape");
    const { x, y } = await inside(page, id);
    await page.mouse.click(x, y, { button: "right" });
    await nextFrames(page);
    const menu = await page.getByRole("menu").count();
    await page.keyboard.press("Escape");
    await page.mouse.click(x, y, { button: "middle" });
    await page.mouse.click(x, y);
    await nextFrames(page);
    return {
      changes: (await changes(page)).length - before,
      menu,
      window: await page.locator(".k2-tcal-window").allInnerTexts(),
      open: await page.locator(".k2-tcal-window a, .k2-tcal-window button").count(),
      signs: await link.evaluate((element) => [
        element.hasAttribute("href"),
        element.getAttribute("aria-label")!.endsWith("wird noch gespeichert"),
      ]),
      told: await page.evaluate(() => [window.calendarPage.opened, window.calendarPage.heard]),
    };
  };
  const nothing = { changes: 0, menu: 0, open: 0, signs: [false, true], told: [[], []] };
  for (const card of [true, false]) {
    await pages.open(scene({ edits: "wait", opens: true, menus: true, card }), WIDE, async (page) => {
      const free = await inDay(page, "2027-03-02");
      await page.mouse.dblclick(free.x, free.y);
      await page.keyboard.type("Neu");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await nextFrames(page);
      const fresh = await tried(page, "k2-tcal:new 1");
      expect(fresh).toMatchObject(nothing);
      expect(fresh.window).toEqual(card ? [expect.stringContaining("wird noch gespeichert")] : []);
      expect(await dayOf(page, "k2-tcal:new 1")).toBe("2027-03-02");
      await page.keyboard.press("Escape");
      // once the application has its own one, that has a menu like every other
      await answer(page, 0);
      await nextFrames(page);
      expect(await page.locator('[data-entry="k2-tcal:new 1"], .k2-tcal-window').count()).toBe(0);
      const { x, y } = await inside(page, "added 1");
      await page.mouse.click(x, y, { button: "right" });
      await page.getByRole("menuitem", { name: "Duplizieren" }).click();
      expect(await page.evaluate(() => window.calendarPage.heard)).toEqual(["duplicate added 1"]);
    });
  }
}, 40_000);

test("a click counts when new events arrive between pressing and letting go", async () => {
  for (const step of ["month", "week"] as const) {
    await pages.open(scene({ step, events: manyEvents(300) }), WIDE, async (page) => {
      const id = await page.evaluate(() => {
        const day = document.querySelector<HTMLElement>('[data-front] [data-day="2027-03-10"], .k2-tcal-week [data-day="2027-03-10"]')!;
        const links = [...document.querySelectorAll<HTMLElement>(".k2-tcal-area [data-entry]")];
        const { left, right } = day.getBoundingClientRect();
        return links.find((link) => {
          const box = link.getBoundingClientRect();
          return box.left >= left && box.right <= right + 1 && box.top > 200 && box.bottom < 800;
        })!.dataset.entry!;
      });
      const at = await inside(page, id, 12);
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      // as an application sends them after loading more: all of them again, and some before the one below the pointer
      await page.evaluate((id) => {
        const { calendar, setEvents } = window.calendarPage;
        const all = calendar!.props.events.map((event) => ({ ...event }));
        setEvents([
          ...Array.from({ length: 5 }, (_, nr) => ({
            id: `early ${nr}`,
            title: "Früh",
            start: "2027-03-10T06:00",
            end: "2027-03-10T06:30",
          })),
          ...all.map((event) => (event.id === id ? { ...event, title: `${event.title}!` } : event)),
        ]);
      }, id);
      await nextFrames(page);
      await page.mouse.up();
      await nextFrames(page);
      expect([step, await page.locator(".k2-tcal-window h4").innerText()]).toEqual([step, `Termin ${id.slice(1)}!`]);
      expect(await changes(page)).toEqual([]);
    });
  }
}, 30_000);

test("a click right after zooming opens a card or a list that stays when the zoom comes to rest", async () => {
  for (const [target, kind] of [
    ['[data-entry="costs"]', "card"],
    ["[data-more]", "day"],
  ] as const) {
    const events = [...shopEvents(), ...manyEvents(300)];
    await pages.open(
      scene({ step: "3weeks", steps: ["2weeks", "3weeks", "4weeks", "month"], events, manual: true }),
      WIDE,
      async (page) => {
        await runClock(page, 1000);
        await pinchAt(page, { x: 500, y: 300 }, 0.75, 4);
        await runClock(page, 32);
        const at = await page.locator(`.k2-tcal-band ${target}`).evaluateAll((all) =>
          all
            .map((element) => element.getBoundingClientRect())
            .filter(({ top, bottom }) => top > 110 && bottom < 800)
            .map(({ left, top, height }) => ({ x: left + 12, y: top + height / 2 })),
        );
        await page.mouse.click(at[0]!.x, at[0]!.y);
        await runClock(page, 1000);
        await nextFrames(page);
        const shown = () =>
          page.evaluate(() => [window.calendarPage.calendar!.step(), document.querySelector<HTMLElement>(".k2-tcal-window")?.dataset.kind]);
        expect(await shown()).toEqual(["4weeks", kind]);
      },
    );
  }
}, 30_000);

test("the menu shows what the application offers on an entry, and what a free place can do", async () => {
  const items = (page: Page) => page.getByRole("menuitem").allInnerTexts();
  await pages.open(scene({ menus: true, events: [...shopEvents(), ...signEvents()] }), WIDE, async (page) => {
    const tour = await inside(page, "tour");
    await page.mouse.click(tour.x, tour.y, { button: "right" });
    await page.getByRole("menu").waitFor();
    expect(await items(page)).toEqual(["Duplizieren", "Löschen"]);
    const [box] = await boxes(page, ".k2-menu");
    expect(Math.abs(box!.left - tour.x) < 14 && Math.abs(box!.top - tour.y) < 16).toBe(true);
    await page.getByRole("menuitem", { name: "Duplizieren" }).click();
    expect(await page.evaluate(() => window.calendarPage.heard)).toEqual(["duplicate tour"]);
    await page.getByRole("menu").waitFor({ state: "detached" });
    const free = await inDay(page, "2027-03-16");
    await page.mouse.click(free.x, free.y, { button: "right" });
    await page.getByRole("menu").waitFor();
    expect(await items(page)).toEqual(["Neuer Termin am 16. März", "Tag öffnen", "Woche öffnen", "Raum buchen"]);
    // rolling closes it, and so does a click beside it, which does nothing else
    await page.waitForTimeout(300);
    await page.mouse.move(free.x - 200, free.y);
    await page.mouse.wheel(0, 90);
    await page.getByRole("menu").waitFor({ state: "detached" });
    await atRest(page);
    await page.mouse.click(free.x, free.y, { button: "right" });
    await page.getByRole("menu").waitFor();
    await page.mouse.click(tour.x, tour.y);
    await page.getByRole("menu").waitFor({ state: "detached" });
    expect(await page.locator(".k2-tcal-window").count()).toBe(0);
    const rolled = await inDay(page, "2027-03-16");
    await page.mouse.click(rolled.x, rolled.y, { button: "right" });
    await page.getByRole("menuitem").first().click();
    await page.locator(".k2-tcal-window").waitFor();
    expect(await newWindow(page)).toEqual({ text: "", when: "Di, 16. März", ready: false, typing: true });
    await page.keyboard.press("Escape");
    await page.locator('.k2-tcal-area [data-entry="tour"]').first().focus();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menu").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "detached" });
    expect(await focused(page)).toBe("tour");
    await page.mouse.click(rolled.x, rolled.y, { button: "right" });
    await page.getByRole("menuitem", { name: "Woche öffnen" }).click();
    await atRest(page);
    expect(await page.evaluate(() => window.calendarPage.calendar!.step())).toBe("week");
    const hour = await atTime(page, "2027-03-19", 14.7);
    await page.mouse.click(hour.x, hour.y, { button: "right" });
    await page.getByRole("menu").waitFor();
    expect((await items(page)).slice(0, 2)).toEqual(["Neuer Termin um 14:30", "Tag öffnen"]);
  });
  // the ring of a task belongs to it
  for (const step of ["month", "week"] as const) {
    await pages.open(scene({ step, menus: true, checks: true, events: signEvents() }), WIDE, async (page) => {
      const ring = page.locator(".k2-tcal-area [data-check='open-task']").first();
      await ring.click({ button: "right" });
      await page.getByRole("menu").waitFor();
      expect([step, await items(page)]).toEqual([step, ["Duplizieren", "Löschen"]]);
      expect(await page.locator("[data-menu-open]").getAttribute("data-entry")).toBe("open-task");
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      await ring.focus();
      await page.keyboard.press("Shift+F10");
      await page.getByRole("menuitem", { name: "Duplizieren" }).click();
      expect([step, await page.evaluate(() => window.calendarPage.heard)]).toEqual([step, ["duplicate open-task"]]);
    });
  }
  const crowd = Array.from({ length: 9 }, (_, nr) => ({
    id: `task ${nr}`,
    title: `Aufgabe ${nr}`,
    start: "2027-03-16",
    kind: "task" as const,
  }));
  await pages.open(scene({ menus: true, checks: true, events: crowd }), WIDE, async (page) => {
    await page.locator(".k2-tcal-area [data-more]").first().click();
    await page.locator(".k2-tcal-window [data-check='task 8']").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Duplizieren" }).click();
    expect(await page.evaluate(() => window.calendarPage.heard)).toEqual(["duplicate task 8"]);
  });
  // who may not write is offered nothing new
  await pages.open(scene({ edits: undefined }), WIDE, async (page) => {
    const free = await inDay(page, "2027-03-16");
    await page.mouse.click(free.x, free.y, { button: "right" });
    await page.getByRole("menu").waitFor();
    expect(await items(page)).toEqual(["Tag öffnen", "Woche öffnen"]);
  });
}, 40_000);
