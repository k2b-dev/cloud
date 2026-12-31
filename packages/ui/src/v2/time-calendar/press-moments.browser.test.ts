import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, launchHookMs } from "../../../test/browser";
import { manyEvents, openingEvents } from "../../../test/time-calendar-events";
import { type At, atRest, atTime, inDay, newWindow, nextFrames, runClock, soon, standing } from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import { dayOfKey, keyOfDay } from "./days";

/** Presses with a held key, on a page that glides away, and while another view comes in: what was pressed counts. */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1440, height: 900 };
const scene = (rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  step: "month",
  date: "2027-03-10",
  events: [],
  edits: "wait",
  opens: true,
  ...rest,
});
const KEYS = ["Shift", "Alt", "Control", "Meta"] as const;
const opened = (page: Page) => page.evaluate(() => window.calendarPage.opened.splice(0));

test("an event without an address opens with any held key, and one with an address leaves the key to the browser", async () => {
  /** Notes the clicks that the browser gets, and keeps it from opening a tab. */
  const listen = (page: Page) =>
    page.evaluate(() => {
      const left: string[] = [];
      Reflect.set(window, "leftClicks", left);
      window.addEventListener("click", (event) => {
        if (event.defaultPrevented || !(event.target as Element).closest("a[href]")) return;
        event.preventDefault();
        left.push((event.target as Element).closest("a")!.hash);
      });
    });
  const left = (page: Page) => page.evaluate(() => (Reflect.get(window, "leftClicks") as string[]).splice(0));
  const PLAIN = "[data-entry='full 1']";
  const LINKED = "[data-entry='address']";
  /** What the application opens, and what the browser gets. */
  const outcomes: [string, [string[], string[]]][] = [
    [PLAIN, [["full 1"], []]],
    [LINKED, [[], ["#address"]]],
  ];
  const events = [...openingEvents(), { id: "address", title: "Adresse", start: "2027-03-16", href: "#address" }];
  const listOf = (page: Page) => page.locator('.k2-tcal-area [data-day="2027-03-16"][tabindex]').first().press(" ");
  const places: { name: string; rest: CalendarScene; size?: { width: number; height: number }; area: string }[] = [
    { name: "weeks", rest: { step: "2weeks", date: "2027-03-16" }, area: ".k2-tcal-area" },
    { name: "whole days of the week", rest: { step: "week", date: "2027-03-16" }, area: ".k2-tcal-area [data-front]" },
    { name: "list", rest: { step: "list", now: "2027-03-15T09:24:00Z" }, area: ".k2-tcal-area" },
    { name: "phone", rest: { step: "month", date: "2027-03-16" }, size: { width: 390, height: 844 }, area: ".k2-tcal-area" },
    { name: "list of a day", rest: { step: "month", date: "2027-03-16" }, area: ".k2-tcal-window[data-kind='day']" },
  ];
  const [first] = places;
  // in the hours an event for some time is another element than one for a whole day
  const timed = events.map((event) =>
    event.id === "full 1"
      ? { ...event, start: "2027-03-16T09:00", end: "2027-03-16T11:00" }
      : event.id === "address"
        ? { ...event, start: "2027-03-16T13:00", end: "2027-03-16T15:00" }
        : event,
  );
  places.push({ name: "hours", rest: { step: "day", date: "2027-03-16", events: timed }, area: ".k2-tcal-area [data-front]" });
  // only these two, so that both have room in every picture
  const few = events.filter(({ id }) => id === "full 1" || id === "address");
  await Promise.all(
    places.map(({ name, rest, size, area }) =>
      pages.open(scene({ events: few, card: false, ...rest }), size ?? WIDE, async (page) => {
        await listen(page);
        for (const key of KEYS) {
          for (const way of ["click", "Enter"] as const) {
            for (const [id, right] of outcomes) {
              // Alt and Enter are no way to open a link
              if (way === "Enter" && id === LINKED) continue;
              if (name === "list of a day" && !(await page.locator(area).count())) await listOf(page);
              const event = page.locator(`${area} ${id}`).first();
              if (way === "click") await event.click({ modifiers: [key], position: { x: 30, y: 8 } });
              else {
                await event.focus();
                await page.keyboard.press(`${key}+Enter`);
              }
              expect([name, key, way, id, await opened(page), await left(page)]).toEqual([name, key, way, id, ...right]);
            }
          }
        }
      }),
    ),
  );
  // "Open" in the card, with the mouse and with Enter
  await pages.open(scene({ events: few, ...first!.rest }), WIDE, async (page) => {
    await listen(page);
    const open = page.locator("[data-opens] :is(a, button)");
    for (const key of KEYS) {
      for (const [id, right] of outcomes) {
        // the click on the event shows its card, unless the browser has an address for the key
        await page
          .locator(`.k2-tcal-area ${id}`)
          .first()
          .click({ modifiers: id === PLAIN ? [key] : [] });
        await open.click({ modifiers: [key] });
        expect([key, id, await opened(page), await left(page)]).toEqual([key, id, ...right]);
        await page.keyboard.press("Escape");
      }
      // the card of an event in the picture, and of one in the list of a day; it has the focus on "Open" by itself
      for (const from of ["picture", "list of a day"]) {
        if (from !== "picture") await listOf(page);
        await page
          .locator(`${from === "picture" ? ".k2-tcal-area" : ".k2-tcal-window[data-kind='day']"} ${PLAIN}`)
          .first()
          .focus();
        await page.keyboard.press("Enter");
        await open.waitFor();
        expect([key, from, await opened(page)]).toEqual([key, from, []]);
        await page.keyboard.press(`${key}+Enter`);
        expect([key, from, await opened(page), await left(page)]).toEqual([key, from, ["full 1"], []]);
        await page.keyboard.press("Escape");
      }
    }
    // A real keyboard sends a sign along, a line feed at most with a held key. With some the browser presses the button by itself.
    if (browserName === "chromium") {
      const keyboard = await page.context().newCDPSession(page);
      const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
      for (const [key, modifiers] of [
        ["none", 0],
        ["Alt", 1],
        ["Control", 2],
        ["Meta", 4],
        ["Shift", 8],
      ] as const) {
        for (const text of key === "none" || key === "Shift" ? ["\r"] : ["\r", "\n"]) {
          await page.locator(`.k2-tcal-area ${PLAIN}`).first().focus();
          await page.keyboard.press("Enter");
          await open.waitFor();
          await keyboard.send("Input.dispatchKeyEvent", { type: "keyDown", modifiers, text, ...enter });
          await keyboard.send("Input.dispatchKeyEvent", { type: "keyUp", modifiers, ...enter });
          await nextFrames(page);
          expect([key, text, await opened(page)]).toEqual([key, text, ["full 1"]]);
          await page.keyboard.press("Escape");
        }
      }
    }
    // keys that stay down open the card, and not the event right after it
    await page.locator(`.k2-tcal-area ${PLAIN}`).first().focus();
    await page.keyboard.down("Control");
    for (let times = 0; times < 3; times++) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await page.keyboard.up("Control");
    expect([await opened(page), (await standing(page)).shown]).toEqual([[], ["card"]]);
  });
}, 60_000);

test("Enter on an event shows its card in front of a typed text, with an address and without", async () => {
  const events = [
    { id: "plain", title: "Lieferung", start: "2027-03-11" },
    { id: "address", title: "Adresse", start: "2027-03-12", href: "#address" },
  ];
  await pages.open(scene({ events }), WIDE, async (page) => {
    await page.locator(".k2-tcal-week [data-day][tabindex='0']").focus();
    await page.keyboard.press("n");
    await page.keyboard.type("Regale");
    for (const id of ["plain", "address"]) {
      await page.locator(`.k2-tcal-area [data-entry='${id}']`).first().focus();
      await page.keyboard.press("Enter");
      expect([id, await soon(async () => (await standing(page)).shown, ["card", "new"])]).toEqual([id, ["card", "new"]]);
      await page.keyboard.press("Escape");
      expect([id, await standing(page)]).toEqual([id, { shown: ["new"], text: "Regale", typing: true }]);
    }
  });
}, 20_000);

test("Enter with any held key presses every button of the calendar and of its windows once", async () => {
  const some: CalendarScene["events"] = [
    ...openingEvents(),
    { id: "todo", title: "Rechnung", start: "2027-03-10", kind: "task" },
    { id: "listed", title: "Mahnung", start: "2027-03-16", kind: "task" },
    { id: "plain", title: "Lieferung", start: "2027-03-12" },
  ];
  const PHONE = { width: 390, height: 844 };
  const focusDay = (page: Page) => page.locator(".k2-tcal-area [data-day][tabindex='0']").first().focus();
  /** What is open, and a button that has to be among those that are pressed there. */
  const places: { name: string; rest: CalendarScene; size?: typeof WIDE; open?: (page: Page) => Promise<void>; has: string }[] = [
    { name: "month", rest: { step: "month" }, has: "[data-more]" },
    { name: "weeks", rest: { step: "2weeks" }, has: "[data-check]" },
    { name: "week", rest: { step: "week" }, has: ".k2-tcal-arrow" },
    { name: "year", rest: { step: "year" }, has: "[data-open-month]" },
    { name: "list", rest: { step: "list" }, has: ".k2-tcal-list-button" },
    { name: "phone", rest: { step: "month" }, size: PHONE, has: ".k2-tcal-today" },
    {
      name: "card",
      rest: { step: "month" },
      open: (page) => page.locator(".k2-tcal-area [data-entry='plain']").first().click(),
      has: ".k2-tcal-window [data-opens] button",
    },
    {
      name: "list of a day",
      rest: { step: "month" },
      open: (page) => page.locator(".k2-tcal-area [data-more='2027-03-16']").click(),
      has: ".k2-tcal-window[data-kind='day'] [data-check='listed']",
    },
    {
      name: "new event",
      rest: { step: "month" },
      async open(page) {
        await focusDay(page);
        await page.keyboard.press("n");
        await page.keyboard.type("Regale");
      },
      has: ".k2-tcal-window button[type='submit']",
    },
  ];
  await Promise.all(
    places.map(({ name, rest, size, open, has }) =>
      pages.open(scene({ events: some, checks: true, more: true, ...rest }), size ?? WIDE, async (page) => {
        await atRest(page);
        await open?.(page);
        await nextFrames(page);
        // one of every kind; the click is noted and goes no further, so that all of them stay
        const kinds = await page.evaluate(() => {
          const pressed: string[] = [];
          Reflect.set(window, "pressed", pressed);
          window.addEventListener(
            "click",
            (event) => {
              event.preventDefault();
              event.stopImmediatePropagation();
              pressed.push((event.target as HTMLElement).dataset.kindOfButton ?? "something else");
            },
            true,
          );
          const kinds = new Set<string>();
          for (const button of document.querySelectorAll<HTMLButtonElement>(".k2-tcal button:not(:disabled)")) {
            if (button.closest("[aria-hidden='true'], [inert]") || !button.checkVisibility({ visibilityProperty: true })) continue;
            const inside = button.closest<HTMLElement>(".k2-tcal-window")?.dataset.kind ?? "";
            const kind = [inside, button.className, button.type, ...Object.keys(button.dataset).sort()].join(" ");
            if (kinds.has(kind)) continue;
            kinds.add(kind);
            button.dataset.kindOfButton = kind;
          }
          return [...kinds];
        });
        expect([name, await page.locator(has).count()]).not.toEqual([name, 0]);
        for (const kind of kinds) {
          for (const key of KEYS) {
            await page.evaluate((kind) => {
              const all = [...document.querySelectorAll<HTMLElement>("[data-kind-of-button]")];
              all.find((one) => one.dataset.kindOfButton === kind)!.focus({ preventScroll: true });
            }, kind);
            await page.keyboard.press(`${key}+Enter`);
            const pressed = await page.evaluate(() => (Reflect.get(window, "pressed") as string[]).splice(0));
            expect([name, key, pressed]).toEqual([name, key, [kind]]);
          }
        }
      }),
    ),
  );
}, 60_000);

test("a press with a held key counts as well when new events draw its event again before the button is let go", async () => {
  for (const href of [undefined, "#address"]) {
    await pages.open(scene({ card: false, events: [{ id: "one", title: "Lieferung", start: "2027-03-10", href }] }), WIDE, async (page) => {
      await page.evaluate(() => {
        Reflect.set(window, "keys", []);
        window.addEventListener("click", (event) => {
          if (event.defaultPrevented) return;
          event.preventDefault();
          Reflect.get(window, "keys").push([event.ctrlKey, event.shiftKey]);
        });
      });
      for (const key of ["Control", "Shift"] as const) {
        const box = (await page.locator(".k2-tcal-area [data-entry='one']").boundingBox())!;
        await page.mouse.move(box.x + 30, box.y + 8);
        await page.keyboard.down(key);
        await page.mouse.down();
        await page.evaluate((href) => {
          const { setEvents } = window.calendarPage;
          setEvents([]);
          setEvents([
            { id: "early", title: "Früh", start: "2027-03-10", href: "#early" },
            { id: "one", title: "Lieferung", start: "2027-03-10T10:00", href },
          ]);
        }, href);
        await nextFrames(page);
        await page.mouse.up();
        await page.keyboard.up(key);
        await nextFrames(page);
        const keys = await page.evaluate(() => (Reflect.get(window, "keys") as boolean[][]).splice(0));
        expect([href, key, await opened(page), keys]).toEqual([
          href,
          key,
          href ? [] : ["one"],
          href ? [[key === "Control", key === "Shift"]] : [],
        ]);
        await page.evaluate((href) => window.calendarPage.setEvents([{ id: "one", title: "Lieferung", start: "2027-03-10", href }]), href);
      }
    });
  }
}, 20_000);

/** Where the keyboard stands, and whether that is in the picture. */
const stands = (page: Page) =>
  page.evaluate(() => {
    const { calendar } = window.calendarPage;
    const element = document.activeElement as HTMLElement;
    const { left, right, top, bottom } = element.getBoundingClientRect();
    const area = document.querySelector(".k2-tcal-area")!.getBoundingClientRect();
    const [x, y] = [(left + right) / 2, (top + bottom) / 2];
    const { from, to } = calendar!.visible();
    return {
      day: element.dataset.day,
      hour: element.dataset.hour,
      entry: element.dataset.entry,
      chosen: calendar!.day(),
      shows: calendar!.day() >= from && calendar!.day() < to,
      inside: !element.closest("[aria-hidden]") && x > area.left && x < area.right && y > area.top && y < area.bottom,
    };
  });
/** The button of the head that sets the picture in motion. */
const go = (page: Page, button: "on" | "back" | "today") =>
  page
    .locator({ on: ".k2-tcal-arrow >> nth=1", back: ".k2-tcal-arrow >> nth=0", today: ".k2-tcal-today" }[button])
    .evaluate((element: HTMLElement) => element.click());

test("a click on free time of a page that glides away leaves the keys on the same weekday and hour of the page that shows", async () => {
  const cases = [
    { step: "week", date: "2027-03-10", press: "2027-03-08", button: "on", to: "2027-03-15" },
    { step: "week", date: "2027-03-10", press: "2027-03-12", button: "back", to: "2027-03-05" },
    { step: "week", date: "2027-03-17", press: "2027-03-19", button: "today", to: "2027-03-12" },
    { step: "day", date: "2027-03-10", press: "2027-03-10", button: "on", to: "2027-03-11" },
    { step: "day", date: "2027-03-11", press: "2027-03-11", button: "today", to: "2027-03-10" },
  ] as const;
  await Promise.all(
    cases.map(({ step, date, press, button, to }) =>
      pages.open(scene({ step, date, manual: true }), WIDE, async (page) => {
        for (const ms of [0, 17, 50, 90]) {
          for (const upLater of [false, true]) {
            await page.evaluate(([day]) => window.calendarPage.calendar!.goTo(day!), [dayOfKey(date)]);
            await runClock(page, 1000);
            await page.mouse.move(2, 2);
            await go(page, button);
            await runClock(page, ms);
            // the page that leaves is still there at one of its sides
            // settled: the page that still glides is the subject, and the clock of the test holds it there
            const at = await page.evaluate((press) => {
              const area = document.querySelector(".k2-tcal-area")!.getBoundingClientRect();
              const column = document.querySelector(`.k2-tcal-hour-page > [data-day="${press}"]`)!.getBoundingClientRect();
              const left = Math.max(column.left, document.querySelector(".k2-tcal-times")!.getBoundingClientRect().right);
              const right = Math.min(column.right, area.right);
              return right - left > 12 ? { x: (left + right) / 2, y: area.top + area.height * 0.6 } : undefined;
            }, press);
            if (!at) continue;
            // settled: the page that still glides is the subject, and the clock of the test holds it there
            const hour = await page.evaluate(({ x, y }) => {
              const column = document.elementFromPoint(x, y)!.closest(".k2-tcal-hour-day")!.getBoundingClientRect();
              return String(Math.floor(((y - column.top) / column.height) * 24));
            }, at);
            await page.mouse.move(at.x, at.y);
            await page.mouse.down();
            if (upLater) await runClock(page, 1000);
            await page.mouse.up();
            await nextFrames(page);
            await runClock(page, 1000);
            const what = { step, button, ms, upLater };
            const right = { day: to, hour, entry: undefined, chosen: dayOfKey(to), shows: true, inside: true };
            // settled: the clock of the test has run past the end of the glide
            expect({ ...what, ...(await stands(page)) }).toEqual({ ...what, ...right });
            await page.keyboard.press("ArrowDown");
            // settled: the clock of the test has run past the end of the glide
            expect({ ...what, ...(await stands(page)) }).toEqual({ ...what, ...right, hour: String(Number(hour) + 1) });
          }
        }
      }),
    ),
  );
}, 60_000);

test("a click on something of a page that glides away never leaves the keys outside of the picture, in every view", async () => {
  const every = Array.from({ length: 120 }, (_, at) => {
    const day = keyOfDay(dayOfKey("2027-01-20") + at);
    return { id: day, title: `Tag ${day}`, start: `${day}T08:00`, end: `${day}T20:00` };
  });
  const cases = [
    { step: "week", date: "2027-03-10" },
    { step: "day", date: "2027-03-10" },
    { step: "2weeks", date: "2027-03-10" },
    { step: "month", date: "2027-03-10" },
    { step: "month", date: "2027-03-10", size: { width: 390, height: 844 } },
  ] as const;
  await Promise.all(
    cases.map(({ step, date, ...rest }) =>
      pages.open(scene({ step, date, events: every }), "size" in rest ? rest.size : WIDE, async (page) => {
        const area = (await page.locator(".k2-tcal-area").boundingBox())!;
        for (const [place, share] of [
          ["an event", 0.45],
          ["a free place", 0.02],
        ] as const) {
          for (const button of ["on", "back"] as const) {
            for (const ms of [0, 60, 120]) {
              await page.evaluate((day) => window.calendarPage.calendar!.goTo(day), dayOfKey(date));
              await atRest(page);
              const at: At = { x: area.x + area.width * 0.4, y: area.y + 130 + (area.height - 130) * (step === "day" ? 0.5 : share) };
              await page.mouse.move(at.x, at.y);
              await go(page, button);
              if (ms) await page.waitForTimeout(ms);
              await page.mouse.click(at.x, at.y);
              await atRest(page);
              if ((await standing(page)).shown.length) await page.keyboard.press("Escape");
              await nextFrames(page);
              const what = { step, phone: "size" in rest, place, button, ms };
              // settled: `atRest` has waited for the glide
              const now = await stands(page);
              expect({ ...what, ...now }).toEqual({ ...what, ...now, inside: true });
              await page.keyboard.press("ArrowRight");
              await atRest(page);
              // settled: `atRest` has waited for the glide
              const next = await stands(page);
              expect({ ...what, ...next }).toEqual({ ...what, ...next, shows: true, inside: true });
            }
          }
        }
      }),
    ),
  );
}, 120_000);

/** What a point of the picture means as it shows right now: the day, and in the hours the half hour. */
const meant = (page: Page, at: At) =>
  page.evaluate(({ x, y }) => {
    const cells = ".k2-tcal-hour-day, .k2-tcal-week [data-day]";
    const cell = document
      .elementsFromPoint(x, y)
      .map((element) => element.closest<HTMLElement>(cells))
      .find((one) => one)!;
    const { top, height } = cell.getBoundingClientRect();
    const half = Math.floor(((y - top) / height) * 48);
    const hours = cell.matches(".k2-tcal-hour-day");
    return { day: Number(cell.dataset.day!.slice(8)), time: hours && `${String(half >> 1).padStart(2, "0")}:${half % 2 ? "30" : "00"}` };
  }, at);
/** Another view comes in and stands still at one moment of that. */
const comesIn = (page: Page, step: "month" | "week" | "day", ms: number) =>
  page.evaluate(
    async ({ step, ms }) => {
      window.calendarPage.calendar!.open(step);
      const [comes] = document.querySelector(".k2-tcal-area")!.getAnimations();
      if (!comes) throw new Error("no other view comes in");
      comes.pause();
      comes.currentTime = ms;
      await comes.ready;
    },
    { step, ms },
  );
const stay = (page: Page) =>
  page.evaluate(() => {
    for (const comes of document.querySelector(".k2-tcal-area")!.getAnimations()) comes.finish();
  });

test("a double click while another view comes in takes the day and the half hour that a person pressed, at every moment", async () => {
  const ways = [
    ["2weeks", "week"],
    ["month", "day"],
    ["day", "week"],
    ["year", "month"],
  ] as const;
  await Promise.all(
    ways.map(([before, step]) =>
      pages.open(scene({ step: before }), WIDE, async (page) => {
        let near = 0;
        for (const ms of [0, 20, 60, 110, 160]) {
          for (const [across, down] of [
            [0.12, 0.2],
            [0.97, 0.62],
            [0.55, 0.97],
          ] as const) {
            await page.mouse.move(2, 2);
            await page.evaluate((step) => window.calendarPage.calendar!.open(step), before);
            await stay(page);
            await nextFrames(page);
            await comesIn(page, step, ms);
            // right below and above the line of the next half hour, or of the next week
            // settled: the view stands still in the middle of coming in, and that moment is the subject
            const area = (await page.locator(".k2-tcal-area").boundingBox())!;
            const x = area.x + area.width * across;
            // settled: the view stands still in the middle of coming in, and that moment is the subject
            const line = await page.evaluate(
              ({ x, y }) => {
                const cell = document
                  .elementsFromPoint(x, y)
                  .map((element) => element.closest<HTMLElement>(".k2-tcal-hour-day, .k2-tcal-week [data-day]"))
                  .find((one) => one)!;
                const { top, height } = cell.getBoundingClientRect();
                const part = cell.matches(".k2-tcal-hour-day") ? height / 48 : height;
                return top + Math.floor((y - top) / part) * part;
              },
              { x, y: area.y + area.height * down },
            );
            for (const beside of [2, -3]) {
              const at = { x, y: Math.round(line) + beside };
              if (at.y < area.y + 110) continue;
              // settled: the view stands still in the middle of coming in, and that moment is the subject
              const { day, time } = await meant(page, at);
              await page.mouse.dblclick(at.x, at.y);
              const when = await soon(async () => (await newWindow(page))?.when !== undefined, true).then(
                async () => (await newWindow(page))?.when ?? "no window",
              );
              const what = { before, step, ms, across, down, beside };
              const right = time === false ? `, ${day}. ` : `, ${day}. März, ${time}`;
              expect({ ...what, when: when.includes(right) ? right : when }).toEqual({ ...what, when: right });
              near++;
              await page.keyboard.press("Escape");
            }
            await stay(page);
          }
        }
        expect(near).toBeGreaterThan(20);
      }),
    ),
  );
}, 90_000);

test("the mark of something new stands on its day while another view comes in and once that rests", async () => {
  /** How far the edges of the mark are from those of its day, in px. */
  const beside = (page: Page, day: string) =>
    page.evaluate((day) => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const [mark, cell] = [box(".k2-tcal-week .k2-tcal-mark"), box(`.k2-tcal-week > [data-day="${day}"]`)];
      return Math.max(...(["left", "right", "top", "bottom"] as const).map((edge) => Math.abs(mark[edge] - cell[edge])));
    }, day);
  await pages.open(scene({ step: "year" }), WIDE, async (page) => {
    // in the last column and row, where a different scale moves it the most
    for (const day of ["2027-03-07", "2027-04-11"]) {
      await page.evaluate(() => window.calendarPage.calendar!.open("year"));
      await stay(page);
      await nextFrames(page);
      await comesIn(page, "month", 0);
      const cell = (await page.locator(`.k2-tcal-week > [data-day="${day}"]`).boundingBox())!;
      await page.mouse.dblclick(cell.x + cell.width / 2, cell.y + cell.height * 0.7);
      await page.locator(".k2-tcal-week .k2-tcal-mark").waitFor();
      expect([day, await soon(async () => (await beside(page, day)) < 4, true)]).toEqual([day, true]);
      await stay(page);
      expect([day, await soon(async () => (await beside(page, day)) < 4, true)]).toEqual([day, true]);
      await page.keyboard.press("Escape");
    }
  });
}, 20_000);

test('the "+" that passes below a resting pointer takes no click, and one that stands there does', async () => {
  await Promise.all(
    (["week", "day"] as const).map((step) =>
      pages.open(scene({ step, manual: true }), WIDE, async (page) => {
        const area = (await page.locator(".k2-tcal-area").boundingBox())!;
        const y = (await atTime(page, "2027-03-10", 14.1)).y + 10;
        let passed = 0;
        for (let x = area.x + 80; x < area.x + area.width - 4; x += step === "week" ? 47 : 97) {
          for (const button of ["on", "back"] as const) {
            await page.mouse.move(2, 2);
            await page.evaluate((day) => window.calendarPage.calendar!.goTo(day), dayOfKey("2027-03-10"));
            await runClock(page, 1000);
            await page.mouse.move(x, y);
            await runClock(page, 200);
            await go(page, button);
            for (let ms = 0; ms < 200; ms += 16) {
              // settled: the "+" that passes by is the subject
              const passes = await page.evaluate(
                ({ x, y }) => {
                  const box = document.querySelector(".k2-tcal-plus")?.getBoundingClientRect();
                  return !!box && x > box.left && x < box.right && y > box.top && y < box.bottom;
                },
                { x, y },
              );
              if (passes) {
                passed++;
                await page.mouse.click(x, y);
                await runClock(page, 20);
                expect([step, x, button, ms, await newWindow(page)]).toEqual([step, x, button, ms, undefined]);
                break;
              }
              await runClock(page, 16);
              await nextFrames(page);
            }
          }
        }
        expect(passed).toBeGreaterThan(step === "week" ? 3 : 0);
        // the picture rests and the pointer has not moved: what is seen there counts
        await page.mouse.move(2, 2);
        await page.evaluate((day) => window.calendarPage.calendar!.goTo(day), dayOfKey("2027-03-10"));
        await runClock(page, 1000);
        await page.mouse.move(area.x + area.width - 60, y);
        await runClock(page, 100);
        // settled: the clock of the test has run and the picture stands
        const plus = (await page.locator(".k2-tcal-plus").boundingBox())!;
        const at = { x: plus.x + 11, y: plus.y + 11 };
        await page.mouse.move(at.x, at.y);
        await runClock(page, 100);
        await go(page, "on");
        await runClock(page, 1000);
        await nextFrames(page);
        await runClock(page, 1000);
        await page.mouse.click(at.x, at.y);
        await runClock(page, 100);
        expect([step, (await newWindow(page))?.typing]).toEqual([step, true]);
      }),
    ),
  );
}, 90_000);

test('the "+" stands in its place once another view has come in below a resting pointer', async () => {
  await pages.open(scene({ step: "2weeks" }), WIDE, async (page) => {
    const at = await inDay(page, "2027-03-20", 0.8);
    await page.mouse.move(at.x, at.y);
    await page.locator(".k2-tcal-plus").waitFor();
    for (const step of ["week", "day"] as const) {
      await page.evaluate((step) => window.calendarPage.calendar!.open(step), step);
      await atRest(page);
      await nextFrames(page);
      const place = () =>
        page.evaluate(() => {
          const { left, top } = document.querySelector(".k2-tcal-plus")!.getBoundingClientRect();
          return [Math.round(left), Math.round(top)];
        });
      const before = await place();
      await page.mouse.move(at.x + 1, at.y);
      await nextFrames(page);
      // settled: where it stands before the pointer moves is the subject
      expect([step, before]).toEqual([step, await place()]);
      await page.mouse.move(at.x, at.y);
    }
  });
}, 20_000);

test('the "+" is reckoned once more when another view stands, and nothing asks for a frame after that', async () => {
  await pages.open(scene({ step: "2weeks", manual: true }), WIDE, async (page) => {
    await runClock(page, 1000);
    const at = await inDay(page, "2027-03-20", 0.8);
    await page.mouse.move(at.x, at.y);
    await runClock(page, 200);
    /** Lets the browser say all that it has to say, and the calendar answer. */
    const settle = async () => {
      for (let round = 0; round < 4; round++) {
        await nextFrames(page);
        await runClock(page, 200);
      }
    };
    const left = () => page.evaluate(() => document.querySelector<HTMLElement>(".k2-tcal-plus")!.style.left);
    // settled: the view waits just before its end, where it lacks less than a px of its width, and that is the subject
    const lacks = await page.evaluate(() => {
      const area = document.querySelector<HTMLElement>(".k2-tcal-area")!;
      window.calendarPage.calendar!.open("week");
      const [comes] = area.getAnimations();
      comes!.pause();
      comes!.currentTime = 130;
      return Math.abs(area.getBoundingClientRect().width - area.offsetWidth);
    });
    expect(lacks).toBeGreaterThan(0.7);
    expect(lacks).toBeLessThan(1);
    await settle();
    await page.evaluate(() => document.querySelector(".k2-tcal-area")!.getAnimations()[0]!.finish());
    await settle();
    const stands = await left();
    // how many frames the calendar has asked for since it stands
    const asked = await page.evaluateHandle(() => {
      const clock = window.calendarPage.clock!;
      const { frame } = clock;
      const asked = { frames: 0 };
      clock.frame = (run) => {
        asked.frames++;
        return frame(run);
      };
      return asked;
    });
    await runClock(page, 500);
    expect(await asked.evaluate(({ frames }) => frames)).toBe(0);
    await page.mouse.move(at.x + 1, at.y);
    await runClock(page, 100);
    expect(await asked.evaluate(({ frames }) => frames)).toBeGreaterThan(0);
    expect(stands).toBe(await left());
  });
}, 20_000);

test("while the weeks change their look in a zoom, a press opens its event, and the focus comes back into the picture", async () => {
  await pages.open(scene({ events: manyEvents(3000), manual: true }), WIDE, async (page) => {
    const frames = (count: number) =>
      page.evaluate((count) => {
        for (let frame = 0; frame < count; frame++) window.calendarPage.clock!.run(16);
      }, count);
    /** One step of a pinch over the middle of the picture, and an event without an address in a week that is half drawn anew. */
    const zoom = (factor: number) =>
      page.evaluate((factor) => {
        const band = document.querySelector(".k2-tcal-band")!.getBoundingClientRect();
        const at = { clientX: band.left + band.width / 2, clientY: band.top + band.height / 2 };
        const init = { ...at, deltaY: -75 * Math.log(factor), ctrlKey: true, bubbles: true, cancelable: true };
        document.elementFromPoint(at.clientX, at.clientY)!.dispatchEvent(new WheelEvent("wheel", init));
        window.calendarPage.clock!.run(16);
        for (const week of document.querySelectorAll(".k2-tcal-week")) {
          const entries = [...week.querySelectorAll<HTMLElement>(".k2-tcal-entry")];
          const looks = new Set(entries.map(({ dataset }) => dataset.look));
          if (!looks.has("line") || !(looks.has("flat") || looks.has("card"))) continue;
          for (const entry of entries) {
            const { left, top, width, height } = entry.getBoundingClientRect();
            const [x, y] = [left + width / 2, top + height / 2];
            if (y < band.top || y > band.bottom || document.elementFromPoint(x, y)?.closest(".k2-tcal-entry") !== entry) continue;
            return { x, y, id: entry.dataset.entry! };
          }
        }
      }, factor);
    /** Whether the focus stands on something that shows in the band. */
    const focused = () =>
      page.evaluate(() => {
        const active = document.activeElement!;
        const band = document.querySelector(".k2-tcal-band")!;
        const [box, own] = [band.getBoundingClientRect(), active.getBoundingClientRect()];
        return (
          band.contains(active) && active.checkVisibility({ contentVisibilityAuto: true }) && own.bottom > box.top && own.top < box.bottom
        );
      });
    await frames(60);
    const done: string[] = [];
    for (const [round, factor] of [2.6, 1 / 2.6, 2.6, 1 / 2.6].entries()) {
      for (let step = 0; step < 30; step++) {
        const spot = await zoom(factor ** (1 / 30));
        if (!spot) continue;
        if (round < 2) {
          // a held key, the event drawn anew before the button is let go, and "Open" from the keys
          await page.keyboard.down("Shift");
          await page.mouse.move(spot.x, spot.y);
          await page.mouse.down();
          await frames(4);
          await page.mouse.up();
          await page.keyboard.up("Shift");
          await frames(1);
          expect([round, await page.locator("[data-opens]").getAttribute("data-opens")]).toEqual([round, spot.id]);
          await page.keyboard.press("Control+Enter");
          expect([round, await opened(page)]).toEqual([round, [spot.id]]);
        } else {
          await page.evaluate(() => window.calendarPage.controller!.create());
          await page.keyboard.type("Regale");
          await frames(2);
          expect([round, (await newWindow(page))?.text]).toEqual([round, "Regale"]);
          await page.keyboard.press("Escape");
        }
        await frames(1);
        // settled: the test's own clock stands still between its frames
        expect([round, (await standing(page)).shown, await focused()]).toEqual([round, [], true]);
        done.push(`${round}`);
        break;
      }
      await frames(120);
      // settled: the test's own clock stands still between its frames
      expect([round, await focused()]).toEqual([round, true]);
    }
    expect(done).toEqual(["0", "1", "2", "3"]);
  });
}, 60_000);
