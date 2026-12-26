import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../test/browser";
import { manyEvents, shopEvents, signEvents } from "../../../test/time-calendar-events";
import {
  atRest,
  atTime,
  boxes,
  changes,
  drag,
  inDay,
  inside,
  leftovers,
  marked,
  newWindow,
  nextFrames,
  pieces,
  pinchAt,
  pull,
  runClock,
  soon,
  toast,
} from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";

/** Saving a change and taking it back, copies, things from outside, the menus, the keys, and changes by others meanwhile. */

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
const dayOf = (page: Page, id: string) =>
  page
    .locator(`.k2-tcal-area [data-entry="${id}"]`)
    .first()
    .evaluate((link) => link.closest<HTMLElement>("[data-day]")!.dataset.day);
const answer = (page: Page, at: number, value?: boolean) =>
  page.evaluate(({ at, value }) => window.calendarPage.changes[at]!.answer(value), { at, value });
const focused = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement).dataset.entry);
const sliding = (page: Page, id: string) =>
  page
    .locator(`.k2-tcal-area [data-entry="${id}"]`)
    .first()
    .evaluate((link) => link.getAnimations().map((animation) => animation.effect?.getTiming().duration));

test("Undo and Ctrl+Z take a change back while the message stands", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await drag(page, await inside(page, "tour"), await inDay(page, "2027-03-18"));
    await toast(page).getByRole("button", { name: "Rückgängig" }).click();
    await nextFrames(page);
    expect(await dayOf(page, "tour")).toBe("2027-03-13");
    expect(await changes(page)).toEqual(["move tour 2027-03-18T08:30 2027-03-18T09:15", "move tour 2027-03-13T08:30 2027-03-13T09:15"]);
    await drag(page, await inside(page, "offers", 60), await inDay(page, "2027-03-18"));
    await page.keyboard.press("Control+z");
    await nextFrames(page);
    expect((await changes(page)).at(-1)).toBe("move offers 2027-03-08T23:00 2027-03-10T23:00 all day");
    // nothing left to take back
    await page.waitForTimeout(400);
    await page.keyboard.press("Control+z");
    expect((await changes(page)).length).toBe(4);
  });
}, 30_000);

test("a refused change glides back with its reason, and one that was given up says nothing", async () => {
  await pages.open(scene({ edits: "wait" }), WIDE, async (page) => {
    await drag(page, await inside(page, "tour"), await inDay(page, "2027-03-18"));
    await page.evaluate(() => window.calendarPage.changes[0]!.refuse("Der Raum ist schon belegt."));
    await page.waitForFunction(() => document.querySelector(".k2-toast[data-type='error']"));
    expect(await dayOf(page, "tour")).toBe("2027-03-13");
    // the offer to take it back goes with the change
    await toast(page).filter({ hasText: "verschoben" }).waitFor({ state: "detached" });
    expect(await toast(page).innerText()).toContain("Der Raum ist schon belegt.");
    await page.waitForTimeout(200);
    await drag(page, await inside(page, "tour"), await inDay(page, "2027-03-17"));
    await answer(page, 1, false);
    expect(await sliding(page, "tour")).toEqual([150]);
    await page.waitForTimeout(400);
    expect(await dayOf(page, "tour")).toBe("2027-03-13");
    expect(await toast(page).filter({ hasText: "verschoben" }).count()).toBe(0);
    // Undo before the answer waits for it: the application hears one after the other
    await drag(page, await inside(page, "tour"), await inDay(page, "2027-03-16"));
    await page.keyboard.press("Control+z");
    expect([await dayOf(page, "tour"), (await changes(page)).length]).toEqual(["2027-03-13", 3]);
    await answer(page, 2);
    await nextFrames(page);
    expect((await changes(page)).at(-1)).toBe("move tour 2027-03-13T08:30 2027-03-13T09:15");
    await answer(page, 3);
    await nextFrames(page);
    expect([await dayOf(page, "tour"), await leftovers(page)]).toEqual(["2027-03-13", []]);
  });
}, 30_000);

test("a series stays where it was put while the application asks, and offers no Undo", async () => {
  await pages.open(scene({ edits: "wait", events: [...shopEvents(), ...signEvents()] }), WIDE, async (page) => {
    await drag(page, await inside(page, "series"), await inDay(page, "2027-03-18"));
    expect([await dayOf(page, "series"), await toast(page).count()]).toEqual(["2027-03-18", 0]);
    await answer(page, 0);
    await toast(page).waitFor();
    expect(await toast(page).getByRole("button", { name: "Rückgängig" }).count()).toBe(0);
    // nobody can move what only says that someone is busy
    await drag(page, await inside(page, "busy"), await inDay(page, "2027-03-18"));
    expect((await changes(page)).length).toBe(1);
  });
}, 20_000);

test("Alt leaves the entry where it is and puts a copy down", async () => {
  await pages.open(week(), WIDE, async (page) => {
    const from = await inside(page, "costs", 30);
    const start = await atTime(page, "2027-03-10", 9.5);
    const to = await atTime(page, "2027-03-12", 14, 30);
    await pull(page, from, { x: to.x, y: to.y + from.y - start.y });
    expect(await page.locator('[data-entry="costs"]').first().getAttribute("data-carried")).toBe("move");
    await page.keyboard.down("Alt");
    await nextFrames(page);
    expect(await ghost(page).innerText()).toContain("Kopie · 14:00–15:30");
    expect(await page.locator('[data-entry="costs"]').first().getAttribute("data-carried")).toBeNull();
    await page.mouse.up();
    await page.keyboard.up("Alt");
    await nextFrames(page);
    expect(await changes(page)).toEqual(["copy costs 2027-03-12T13:00 2027-03-12T14:30"]);
    expect(await dayOf(page, "costs")).toBe("2027-03-10");
    expect(await page.locator(".k2-tcal-area [data-front] .k2-tcal-entry", { hasText: "Kalkulation" }).count()).toBe(2);
    expect(await leftovers(page)).toEqual([]);
  });
}, 20_000);

test("Alt held before the event is taken says copy from the start, and letting go of the key says move again", async () => {
  for (const [step, title, moved] of [
    ["month", "Mi, 24. März, 09:30", "move tour 2027-03-24T08:30 2027-03-24T09:15"],
    ["week", "14:00–14:45", "move tour 2027-03-12T13:00 2027-03-12T13:45"],
  ] as const) {
    await pages.open(scene({ step }), WIDE, async (page) => {
      const away = async () => {
        const from = await inside(page, "tour", 20);
        if (step === "month") return pull(page, from, await inDay(page, "2027-03-24"));
        const [taken, to] = [await atTime(page, "2027-03-13", 9.5), await atTime(page, "2027-03-12", 14)];
        return pull(page, from, { x: to.x, y: to.y + from.y - taken.y });
      };
      const seen = async () => [
        (await ghost(page).innerText()).split("\n").at(-1),
        await page.locator('.k2-tcal-area [data-entry="tour"]').first().getAttribute("data-carried"),
      ];
      await page.keyboard.down("Alt");
      await away();
      expect([step, ...(await seen())]).toEqual([step, `Kopie · ${title}`, null]);
      await page.keyboard.up("Alt");
      await nextFrames(page);
      expect([step, ...(await seen())]).toEqual([step, title, "move"]);
      await page.keyboard.down("Alt");
      await nextFrames(page);
      expect([step, ...(await seen())]).toEqual([step, `Kopie · ${title}`, null]);
      await page.mouse.up();
      await page.keyboard.up("Alt");
      await nextFrames(page);
      expect([await changes(page), await leftovers(page)]).toEqual([[moved.replace("move", "copy")], []]);
      // The page did not hear that the key was let go, because another window had the focus. The pointer knows it.
      await page.keyboard.down("Alt");
      await away();
      await page.evaluate(() =>
        window.addEventListener("keyup", (event) => event.stopImmediatePropagation(), { capture: true, once: true }),
      );
      await page.keyboard.up("Alt");
      const { x, y } = step === "month" ? await inDay(page, "2027-03-24", 0.8) : await atTime(page, "2027-03-12", 14);
      if (step === "month") await page.mouse.move(x, y);
      else await page.mouse.move(x + 6, y + (await inside(page, "tour", 20)).y - (await atTime(page, "2027-03-13", 9.5)).y);
      await nextFrames(page);
      expect([step, ...(await seen())]).toEqual([step, title, "move"]);
      await page.mouse.up();
      expect((await changes(page)).at(-1)).toBe(moved);
    });
  }
}, 30_000);

test("a new event and a copy stand there exactly once until the application's own one is there", async () => {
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
      for (const kind of ["create", "copy"] as const) {
        for (const way of ways) {
          const day = ["2027-03-09", "2027-03-11", "2027-03-12"][nr % 3]!;
          const to = step === "month" ? await inDay(page, `2027-03-${22 + nr}`) : await atTime(page, day, kind === "create" ? 17 : 14);
          const title = kind === "create" ? `Neu ${nr}` : "Rundgang durch das Lager";
          if (kind === "create") {
            await page.mouse.dblclick(to.x, to.y);
            await page.keyboard.type(title);
            await page.keyboard.press("Enter");
          } else {
            await page.keyboard.down("Alt");
            await drag(page, await inside(page, "tour", 20), to);
            await page.keyboard.up("Alt");
          }
          await nextFrames(page);
          await watch(title);
          for (const what of way) {
            await does(what, title, nr);
            await nextFrames(page);
          }
          const counts = await page.evaluate(() => [...new Set(Reflect.get(window, "counts") as number[])]);
          expect({ step, kind, way, counts }).toEqual({ step, kind, way, counts: [kind === "create" ? 1 : 2 + (nr % 3)] });
          expect(await dayOf(page, `own ${nr}`)).toBeDefined();
          nr++;
        }
      }
    });
  }
}, 60_000);

test("what is still being saved only shows, and the application never hears of an id it did not give", async () => {
  /** Tries everything that would tell the application something about an entry, and says what it heard. */
  const tried = async (page: Page, id: string) => {
    const before = (await changes(page)).length;
    await drag(page, await inside(page, id), await inDay(page, "2027-03-26"));
    await page.keyboard.press("Escape");
    const link = page.locator(`.k2-tcal-area [data-entry="${id}"]`).first();
    await link.focus();
    for (const key of ["Alt+ArrowRight", "Alt+Shift+ArrowRight", "Control+z", "Space"]) await page.keyboard.press(key);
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
        element.hasAttribute("data-movable"),
        element.hasAttribute("href"),
        element.querySelector("[data-grip]") !== null,
        element.getAttribute("aria-label")!.endsWith("wird noch gespeichert"),
      ]),
      told: await page.evaluate(() => [window.calendarPage.opened, window.calendarPage.heard]),
    };
  };
  const nothing = { changes: 0, menu: 0, open: 0, signs: [false, false, false, true], told: [[], []] };
  for (const card of [true, false]) {
    await pages.open(scene({ edits: "wait", opens: true, menus: true, card }), WIDE, async (page) => {
      await pull(page, await inside(page, "tour"), await inDay(page, "2027-03-24"));
      await page.keyboard.down("Alt");
      await page.mouse.up();
      await page.keyboard.up("Alt");
      await nextFrames(page);
      const copy = await tried(page, "k2-tcal:tour copy 1");
      expect(copy).toMatchObject(nothing);
      expect(copy.window).toEqual(card ? [expect.stringContaining("wird noch gespeichert")] : []);
      expect(await dayOf(page, "k2-tcal:tour copy 1")).toBe("2027-03-24");
      await page.keyboard.press("Escape");
      // once the application has its own one, that can be moved
      await answer(page, 0);
      await nextFrames(page);
      expect(await page.locator('[data-entry="k2-tcal:tour copy 1"], .k2-tcal-window').count()).toBe(0);
      await drag(page, await inside(page, "added 1"), await inDay(page, "2027-03-19"));
      expect((await changes(page)).at(-1)).toBe("move added 1 2027-03-19T08:30 2027-03-19T09:15");
      expect(await dayOf(page, "added 1")).toBe("2027-03-19");

      const free = await inDay(page, "2027-03-02");
      await page.mouse.dblclick(free.x, free.y);
      await page.keyboard.type("Neu");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await nextFrames(page);
      expect(await tried(page, "k2-tcal:new 2")).toMatchObject(nothing);
      expect(await dayOf(page, "k2-tcal:new 2")).toBe("2027-03-02");
    });
  }
}, 40_000);

test("something from outside lands on a time, and nowhere beside the calendar", async () => {
  await pages.open(week(), WIDE, async (page) => {
    await page.evaluate(() => {
      const card = document.createElement("div");
      card.id = "card";
      card.style.cssText = "position: fixed; left: 500px; top: 4px; width: 80px; height: 20px; z-index: 9";
      document.body.append(card);
      card.addEventListener("pointerdown", (event) =>
        window.calendarPage.controller!.dragIn(event, { title: "Lieferschein", kind: "task", minutes: 45 }, ({ start, end }) =>
          window.calendarPage.heard.push(`${start.toISOString()} ${end.toISOString()}`),
        ),
      );
    });
    const card = { x: 540, y: 14 };
    await pull(page, card, await atTime(page, "2027-03-12", 14.3));
    expect(await ghost(page).innerText()).toBe("Lieferschein\n14:15");
    await page.mouse.up();
    const heard = () => page.evaluate(() => window.calendarPage.heard);
    expect(await heard()).toEqual(["2027-03-12T13:15:00.000Z 2027-03-12T13:15:00.000Z"]);
    await pull(page, card, await atTime(page, "2027-03-12", 14.3));
    await page.mouse.move(card.x, card.y);
    await nextFrames(page);
    expect(await marked(page)).toEqual([]);
    await page.mouse.up();
    await pull(page, card, await atTime(page, "2027-03-12", 14.3));
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await soon(() => leftovers(page), [])).toEqual([]);
    expect((await heard()).length).toBe(1);
  });
}, 20_000);

test("new events never end a movement, unless the one in the hand is gone", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await pull(page, await inside(page, "tour"), await inDay(page, "2027-03-18"));
    await page.evaluate(() =>
      window.calendarPage.setEvents([
        ...Array.from({ length: 30 }, (_, at) => ({ id: `new ${at}`, title: "Neu", start: `2027-03-${10 + (at % 10)}` })),
        { id: "tour", title: "Rundgang", start: "2027-03-13T11:00", end: "2027-03-13T12:00" },
      ]),
    );
    await nextFrames(page);
    expect([await marked(page), await ghost(page).count()]).toEqual([["2027-03-18"], 1]);
    await page.mouse.up();
    // its newest times go along, not those from the beginning of the movement
    expect(await changes(page)).toEqual(["move tour 2027-03-18T10:00 2027-03-18T11:00"]);
    await pull(page, await inside(page, "tour"), await inDay(page, "2027-03-24"));
    await page.evaluate(() => window.calendarPage.setEvents([]));
    expect(await soon(() => leftovers(page), [])).toEqual([]);
    await page.mouse.up();
    expect((await changes(page)).length).toBe(1);
  });
}, 20_000);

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

test("a change that stands does not jump back when someone else's events arrive first", async () => {
  await pages.open(scene({ edits: "wait" }), WIDE, async (page) => {
    await drag(page, await inside(page, "tour"), await inDay(page, "2027-03-18"));
    await page.evaluate(() => {
      const { calendar, setEvents, changes } = window.calendarPage;
      setEvents([...calendar!.props.events, { id: "other", title: "Von nebenan", start: "2027-03-19" }]);
      // the application has saved it, and its own events with it come a little later
      Reflect.set(window, "later", changes[0]!.answer);
    });
    await nextFrames(page);
    const seen = await page.evaluate(async () => {
      const day = () => document.querySelector('.k2-tcal-area [data-entry="tour"]')!.closest<HTMLElement>("[data-day]")!.dataset.day;
      const days = [day()];
      Reflect.get(window, "later")();
      for (let frame = 0; frame < 4; frame++) {
        await new Promise(requestAnimationFrame);
        days.push(day());
      }
      return [...new Set(days)];
    });
    expect(seen).toEqual(["2027-03-18"]);
  });
}, 20_000);

test("Alt and the arrows move an entry, with Shift its end, and the focus stays on it", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await page.locator('.k2-tcal-area [data-entry="tour"]').first().focus();
    await page.keyboard.press("Alt+ArrowRight");
    await nextFrames(page);
    expect([await changes(page), await focused(page)]).toEqual([["move tour 2027-03-14T08:30 2027-03-14T09:15"], "tour"]);
    await page.keyboard.press("Alt+ArrowDown");
    await nextFrames(page);
    expect([(await changes(page)).at(-1), await focused(page)]).toEqual(["move tour 2027-03-21T08:30 2027-03-21T09:15", "tour"]);
    await page.keyboard.press("Control+z");
    await nextFrames(page);
    expect((await changes(page)).at(-1)).toBe("move tour 2027-03-14T08:30 2027-03-14T09:15");
    await page.locator('.k2-tcal-area [data-entry="offers"]').first().focus();
    await page.keyboard.press("Alt+Shift+ArrowRight");
    await nextFrames(page);
    expect((await changes(page)).at(-1)).toBe("resize offers 2027-03-08T23:00 2027-03-11T23:00 all day");
    // it says so to those who do not see it
    await page.waitForFunction(() =>
      [...document.querySelectorAll("[aria-live='polite']")].some((region) => region.textContent?.includes("„Angebote einholen“ geändert")),
    );
  });
  await pages.open(week(), WIDE, async (page) => {
    await page.locator('[data-front] [data-entry="costs"]').first().focus();
    await page.keyboard.press("Alt+ArrowDown");
    await nextFrames(page);
    await page.keyboard.press("Alt+Shift+ArrowUp");
    await nextFrames(page);
    expect(await changes(page)).toEqual(["move costs 2027-03-10T08:45 2027-03-10T10:15", "resize costs 2027-03-10T08:45 2027-03-10T10:00"]);
    expect(await focused(page)).toBe("costs");
  });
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
  // who may not write is offered nothing new
  await pages.open(scene({ edits: undefined }), WIDE, async (page) => {
    const free = await inDay(page, "2027-03-16");
    await page.mouse.click(free.x, free.y, { button: "right" });
    await page.getByRole("menu").waitFor();
    expect(await items(page)).toEqual(["Tag öffnen", "Woche öffnen"]);
  });
}, 40_000);

test("an entry can be pulled out of the list of a day", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await page.locator('[data-more="2027-03-09"]').first().click();
    const row = page.locator(".k2-tcal-window [data-entry='pallets']");
    await row.waitFor();
    const box = (await row.boundingBox())!;
    await pull(page, { x: box.x + 30, y: box.y + box.height / 2 }, await inDay(page, "2027-03-25"));
    expect([await page.locator(".k2-tcal-window").count(), await marked(page)]).toEqual([0, ["2027-03-25"]]);
    await page.mouse.up();
    expect(await changes(page)).toEqual(["move pallets 2027-03-25T12:30 2027-03-25T13:15"]);
    expect(await leftovers(page)).toEqual([]);
  });
}, 20_000);

test("a movement touches the same few elements whatever the calendar holds", async () => {
  const work = async (count: number, step: "month" | "week") => {
    let found = { added: 0, changed: 0 };
    await pages.open(scene({ step, events: manyEvents(count) }), WIDE, async (page) => {
      const link = page.locator(step === "week" ? "[data-front] [data-entry]" : ".k2-tcal-band [data-entry]");
      const boxes = await link.evaluateAll((all) =>
        all.map((element) => element.getBoundingClientRect()).map(({ left, top, bottom }) => ({ left, top, bottom })),
      );
      const start = boxes.find(({ left, top, bottom }) => left > 200 && top > 250 && bottom < 600)!;
      const at = { x: start.left + 20, y: start.top + 10 };
      await pull(page, at, { x: at.x + 10, y: at.y + 10 });
      await page.evaluate(() => {
        const seen = { added: 0, changed: 0 };
        Reflect.set(window, "work", seen);
        new MutationObserver((records) => {
          for (const { type, addedNodes } of records) {
            if (type === "attributes") seen.changed++;
            else seen.added += addedNodes.length;
          }
        }).observe(document.querySelector(".k2-tcal")!, { subtree: true, childList: true, attributes: true });
      });
      for (let nr = 1; nr <= 20; nr++) {
        await page.mouse.move(at.x + nr * 20, at.y + (nr % 5) * 8);
        await nextFrames(page);
      }
      found = await page.evaluate(() => Reflect.get(window, "work"));
      await page.keyboard.press("Escape");
      await page.mouse.up();
    });
    return found;
  };
  for (const step of ["month", "week"] as const) {
    const [few, many] = [await work(300, step), await work(3000, step)];
    // per step at most the picture at the pointer, its text, and one or two areas that mark where it lands
    for (const { added, changed } of [few, many]) expect([step, added <= 60, changed <= 60]).toEqual([step, true, true]);
    expect(Math.abs(many.added - few.added)).toBeLessThanOrEqual(4);
  }
}, 60_000);
