import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, hoverInPlace, launchHookMs, pressAcrossRebuild, settled } from "../../../test/browser";
import { manyEvents, shopEvents } from "../../../test/time-calendar-events";
import { axeFaultsInBothThemes, type CalendarPages, calendarPages, fingers, swing, swingDown } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import { keyOfDay } from "./days";
import { yearSize } from "./year-size";

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const scene = (rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  step: "year",
  date: "2027-03-10",
  events: shopEvents(),
  ...rest,
});
const title = (page: Page) => page.locator(".k2-tcal-heading h2").innerText();
const step = (page: Page) => page.locator(".k2-tcal").getAttribute("data-step");
const day = (page: Page, key: string) => page.locator(`.k2-tcal-area [data-day="${key}"]`);
const focused = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement).dataset.day);
/** The years in the picture, and how far the first is from the upper edge. */
const shown = (page: Page) =>
  page.locator(".k2-tcal-year").evaluate((root) => {
    const { top, bottom } = root.getBoundingClientRect();
    const all = [...root.querySelectorAll<HTMLElement>("[data-year]")].map((one) => ({ one, box: one.getBoundingClientRect() }));
    const inside = all.filter(({ box }) => box.bottom > top + 1 && box.top < bottom - 1).sort((a, b) => a.box.top - b.box.top);
    return { years: inside.map(({ one }) => Number(one.dataset.year)), off: Math.round(inside[0]!.box.top - top) };
  });
/** Waits until nothing moves, the years beside this one are drawn and the application has heard of it. */
const rested = async (page: Page) => {
  await page.evaluate(async () => {
    const root = document.querySelector<HTMLElement>(".k2-tcal-year")!;
    const at = () => `${root.scrollTop} ${root.dataset.free} ${root.style.transform} ${root.querySelectorAll(".k2-tcal-date").length}`;
    for (let tries = 0, before = ""; tries < 20; tries++) {
      if (before === at() && root.dataset.free === undefined) return;
      before = at();
      await new Promise((done) => setTimeout(done, 350));
    }
    throw new Error(`the year never rested: ${at()}`);
  });
  await settled(page);
};

/** One finger on the glass, upwards. */
const dragUp = async (page: Page, x: number, from: number, to: number) => {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", y = 0) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  await touch("touchStart", from);
  for (let y = from - 20; y >= to; y -= 20) {
    await touch("touchMove", y);
    await page.waitForTimeout(16);
  }
  await touch("touchEnd");
};

/** What someone sees of the year: names, numbers and marks, with their places. */
const picture = () => {
  const view = document.querySelector(".k2-tcal-year")!.getBoundingClientRect();
  return [...document.querySelectorAll<HTMLElement>(".k2-tcal-year-month > h3 > button, .k2-tcal-dates > *")].flatMap((element) => {
    const box = element.getBoundingClientRect();
    if (box.bottom <= view.top || box.top >= view.bottom) return [];
    const mark = getComputedStyle(element, "::before").width;
    const text = element.matches("h3 > *") ? `${element.innerText.trim()} ${Math.round(box.width)}` : element.innerText;
    const place = [box.left + box.width / 2, box.top + box.height / 2].map((value) => Math.round(value)).join(" ");
    return [
      `${text} ${place} ${element.matches(".k2-tcal-date") ? Math.round(Number.parseFloat(mark)) : ""} ${element.dataset.busy ?? "-"}`,
    ];
  });
};

test("the first picture of the server is the one the browser goes on with, at every size", async () => {
  for (const [width, height, locale] of [
    [1440, 900, "de"],
    [1126, 700, "en"],
    [1920, 480, "de"],
    [800, 1160, "en"],
    [620, 900, "de"],
    [390, 780, "de"],
    [320, 700, "en"],
    [760, 460, "de"],
  ] as const) {
    let server: string[] = [];
    // January, because a year that rolls opens at the month of its chosen day, and a server cannot scroll
    await pages.open(
      scene({ locale, date: "2027-01-20" }),
      { width, height },
      async (page) => {
        const seen = await page.evaluate(picture);
        const wrong = seen.filter((line, at) => line !== server[at]).slice(0, 5);
        expect({ width, height, wrong, count: seen.length }).toEqual({ width, height, wrong: [], count: server.length });
        expect(seen.length).toBeGreaterThan(60);
      },
      {
        early: async (page) => {
          server = await page.evaluate(picture);
        },
      },
    );
  }
}, 60_000);

test("a year fills exactly the height, and where it does not fit it rolls freely", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    for (const [width, height] of [
      [1126, 820],
      [1440, 900],
      [700, 980],
      [1700, 480],
    ] as const) {
      await page.setViewportSize({ width, height });
      await rested(page);
      expect({ width, ...(await shown(page)) }).toEqual({ width, years: [2027], off: 0 });
      const wrong = await page.evaluate(() => {
        const view = document.querySelector(".k2-tcal-year")!.getBoundingClientRect();
        const months = [...document.querySelectorAll('[data-year="2027"] .k2-tcal-year-month')].map((one) => one.getBoundingClientRect());
        const [lowest, highest] = [Math.max(...months.map(({ bottom }) => bottom)), Math.min(...months.map(({ top }) => top))];
        return months.length !== 12 || highest !== view.top + 4 || Math.abs(view.bottom - 16 - lowest) > 1
          ? [highest - view.top, view.bottom - lowest]
          : [];
      });
      expect({ width, wrong }).toEqual({ width, wrong: [] });
    }
    await page.setViewportSize({ width: 700, height: 420 });
    await rested(page);
    expect(yearSize(700, 364, false).loose).toBe(true);
    expect(await page.locator('[data-year="2027"] h3').first().innerText()).toBe("Januar 2027");
    // the chosen day stays in the picture, and rolling stops anywhere
    expect((await day(page, "2027-03-10").boundingBox())!.y).toBeLessThan(420);
    await hoverInPlace(day(page, "2027-03-10"));
    await swing(page, 0, 133, 5);
    await rested(page);
    const at = await page.locator(".k2-tcal-year").evaluate((root) => root.scrollTop % 940);
    expect(at).toBeGreaterThan(90);
    expect(at).toBeLessThan(400);
  });
}, 30_000);

test("numbers stand exactly in the middle of their marks, with and without a dot", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    for (const [width, height] of [
      [1126, 820],
      [1440, 901],
      [391, 780],
    ] as const) {
      await page.setViewportSize({ width, height });
      await rested(page);
      const off = await page.locator('[data-year="2027"] .k2-tcal-date').evaluateAll((dates) =>
        dates.flatMap((date) => {
          const range = document.createRange();
          range.selectNodeContents(date);
          const [text, box] = [range.getBoundingClientRect(), date.getBoundingClientRect()];
          const { left, top, width } = getComputedStyle(date, "::before");
          const [x, y] = [left, top].map((value) => Number.parseFloat(value) + Number.parseFloat(width) / 2) as [number, number];
          const away = [(text.left + text.right) / 2 - box.left - x, (text.top + text.bottom) / 2 - box.top - y];
          return away.some((value) => Math.abs(value) > 0.5) ? [`${date.textContent} ${away}`] : [];
        }),
      );
      expect({ width, off }).toEqual({ width, off: [] });
    }
  });
}, 30_000);

test("the names of the weekdays never touch each other, in German and in English", async () => {
  for (const locale of ["de", "en"]) {
    await pages.open(scene({ locale }), WIDE, async (page) => {
      for (const [width, height] of [
        [1126, 820],
        [1200, 420],
        [620, 420],
        [390, 780],
        [330, 700],
      ] as const) {
        await page.setViewportSize({ width, height });
        await rested(page);
        const names = await page.locator('[data-month="24324"] .k2-tcal-dates > span').evaluateAll((all) =>
          all.map((one) => {
            const words = document.createRange();
            words.selectNodeContents(one);
            const boxes = [...words.getClientRects()].filter((box) => box.width > 0);
            const rest = one.querySelector("i");
            const hidden = rest?.clientWidth === 0;
            const cell = one.getBoundingClientRect();
            const text = one.textContent!.slice(0, hidden ? -rest.textContent!.length : undefined);
            const inside = hidden || boxes.every((box) => box.left >= cell.left + 0.5 && box.right <= cell.right - 0.5);
            return { text, inside };
          }),
        );
        const short = locale === "en" && width !== 1126;
        const expected = locale === "de" ? "Mo Di Mi Do Fr Sa So" : short ? "M T W T F S S" : "Mon Tue Wed Thu Fri Sat Sun";
        expect({ locale, width, text: names.map(({ text }) => text).join(" "), inside: names.every(({ inside }) => inside) }).toEqual({
          locale,
          width,
          text: expected,
          inside: true,
        });
      }
    });
  }
}, 40_000);

test("a day shows whether it has events, and pressing it or a month's name opens that month", async () => {
  await pages.open(scene({ omitted: { "2027-06-02": 3 } }), WIDE, async (page) => {
    const label = (key: string) => day(page, key).getAttribute("aria-label");
    expect(await label("2027-03-10")).toBe("Mittwoch, 10. März 2027, heute, 3 Termine");
    expect(await label("2027-03-21")).toBe("Sonntag, 21. März 2027");
    expect(await label("2027-06-02")).toBe("Mittwoch, 2. Juni 2027, 3 Termine");
    const busy = await page
      .locator('[data-year="2027"] [data-busy]')
      .evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.day!));
    expect(busy).toContain("2027-03-13");
    expect(busy).not.toContain("2027-03-21");
    await day(page, "2027-05-20").click();
    expect([await step(page), await title(page)]).toEqual(["month", "Mai 2027"]);
    expect(await focused(page)).toBe("2027-05-20");
    await page.keyboard.press("4");
    expect([await step(page), await focused(page)]).toEqual(["year", "2027-05-20"]);
    await page.getByRole("button", { name: "Oktober 2027, Monat öffnen" }).click();
    expect(await title(page)).toBe("Oktober 2027");
    await page.waitForFunction(() => window.calendarPage.places.at(-1)?.[0].date === "2027-10-01");
    expect(await page.evaluate(() => window.calendarPage.places.at(-1)![0])).toEqual({ step: "month", date: "2027-10-01" });
  });
}, 20_000);

test("a click counts when new data arrives between pressing and letting go", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const later = shopEvents().map((event) => (event.id === "print" ? { ...event, tone: "violet" as const } : event));
    await pressAcrossRebuild(page, day(page, "2027-03-19"), () => page.evaluate((next) => window.calendarPage.setEvents(next), later));
    expect([await step(page), await focused(page)]).toEqual(["month", "2027-03-19"]);
  });
}, 20_000);

test("one movement turns one year, whether it is short, strong, uneven or interrupted", async () => {
  await pages.open(scene({ date: "2027-02-28" }), WIDE, async (page) => {
    let expected = 2027;
    const check = async (what: string, turned: number) => {
      await rested(page);
      expected += turned;
      expect({ what, ...(await shown(page)), title: await title(page) }).toEqual({
        what,
        years: [expected],
        off: 0,
        title: String(expected),
      });
    };
    await hoverInPlace(day(page, "2027-06-15"));
    await check("short", await swing(page, 0, 160));
    await check("back", await swing(page, 0, -160));
    await check("too short", await swing(page, 0, 50, 6));
    await swing(page, 400);
    await check("sideways", 0);
    const root = ".k2-tcal-year";
    await check("strong", await swingDown(page, root, 60, []));
    await check("strong with hangs", await swingDown(page, root, 90, [20, 34, 50]));
    await check("strong back with hangs", await swingDown(page, root, -80, [12, 40]));
    for (let at = 0; at < 3; at++) await swing(page, 0, 160);
    await rested(page);
    expect((await shown(page)).off).toBe(0);
  });
}, 40_000);

test("a notch is a year, clicks add up without an end, and the chosen day goes along by its date", async () => {
  await pages.open(scene({ date: "2028-02-29" }), WIDE, async (page) => {
    await hoverInPlace(day(page, "2028-06-15"));
    await page.mouse.wheel(0, 120);
    await page.waitForFunction(() => document.querySelector(".k2-tcal-heading h2")!.textContent === "2029");
    await rested(page);
    expect(await shown(page)).toEqual({ years: [2029], off: 0 });
    expect(
      await page.locator('.k2-tcal-year [tabindex="0"]').evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.day)),
    ).toEqual(["2029-02-28"]);
    for (const [at, count, year] of [
      ["last", 60, 2089],
      ["first", 130, 1959],
    ] as const) {
      await page
        .locator(".k2-tcal-arrow")
        [at]()
        .evaluate((button: HTMLElement, times) => {
          for (let click = 0; click < times; click++) button.click();
        }, count);
      await rested(page);
      expect(await shown(page)).toEqual({ years: [year], off: 0 });
      expect(await title(page)).toBe(String(year));
    }
    await page.locator(".k2-tcal-today").click();
    await rested(page);
    expect(await shown(page)).toEqual({ years: [2027], off: 0 });
    expect(await day(page, "2027-03-10").getAttribute("tabindex")).toBe("0");
  });
}, 40_000);

test("two fingers lean the year towards a month and open the one below them, and a small pull goes back", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const box = (await day(page, "2027-08-18").boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const pinch = (factor: number, steps: number) =>
      page.evaluate(
        async ({ at, factor, steps }) => {
          for (let step = 0; step < steps; step++) {
            const more = { clientX: at.x, clientY: at.y, bubbles: true, cancelable: true };
            const deltaY = (-75 * Math.log(factor)) / steps;
            document.elementFromPoint(at.x, at.y)!.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY, ...more }));
            await new Promise(requestAnimationFrame);
          }
        },
        { at, factor, steps },
      );
    await pinch(1.05, 3);
    expect(await page.locator(".k2-tcal-year").evaluate((root) => root.style.transform)).toStartWith("scale(1.00");
    await rested(page);
    expect(await step(page)).toBe("year");
    expect(await page.locator(".k2-tcal-year").evaluate((root) => root.style.transform)).toBe("");
    await pinch(1.4, 8);
    await page.waitForFunction(() => document.querySelector(".k2-tcal")!.getAttribute("data-step") !== "year");
    expect([await step(page), await title(page)]).toEqual(["month", "August 2027"]);
  });
}, 20_000);

test("one movement out of the year ends in the month, also when drawing the month takes long, and only the next one goes on", async () => {
  for (const views of ["real", "trial"] as const) {
    await pages.open(scene({ views, manual: true }), WIDE, async (page) => {
      const { steps, offered } = await page.evaluate(() => {
        const clock = window.calendarPage.clock!;
        const area = document.querySelector(".k2-tcal-area")!;
        const { left, top, width, height } = area.getBoundingClientRect();
        const at = { clientX: left + width / 2, clientY: top + height / 2 };
        const step = () => document.querySelector<HTMLElement>(".k2-tcal")!.dataset.step;
        const pinch = (count: number) => {
          for (let done = 0; done < count; done++) {
            area.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: -4, bubbles: true, cancelable: true, ...at }));
            clock.run(16);
          }
        };
        clock.run(1000);
        const seen = [step()];
        for (let count = 0; count < 40 && step() === "year"; count++) pinch(1);
        seen.push(step());
        // Drawing the month keeps the page busy for longer than a pause between two movements.
        clock.hang(300);
        clock.run(60);
        pinch(60);
        clock.run(1000);
        seen.push(step());
        pinch(60);
        clock.run(1000);
        seen.push(step());
        const offered = [...document.querySelectorAll<HTMLElement>(".k2-tcal-step")].map((one) => one.dataset.step);
        return { steps: seen, offered };
      });
      // Past the highest rows comes the week with its hours, where there is a view that draws them.
      const last = offered.includes("week") ? "week" : "2weeks";
      expect([views, steps]).toEqual([views, ["year", "month", "month", last]]);
    });
  }
}, 30_000);

/**
 * A jump, such as "Today", and a zoom right after each other, at a fixed moment of the glide or of the open gesture. The pointer lies on
 * August 18 of the year in the picture. Says where the calendar rests, and whether the picture shows that place.
 */
const zoomAndJump = (
  page: Page,
  jump: "today" | "next" | "previous",
  first: "jump" | "zoom",
  from: string,
  how: "notch" | "pinch" | "key" | "slider" | number,
  after: number,
) =>
  page.evaluate(
    ({ jump, first, from, how, after }) => {
      const { clock, setPlace, calendar } = window.calendarPage;
      const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
      // The same place twice would be no change.
      setPlace({ step: "month", date: "2027-01-05" });
      setPlace({ step: "year", date: from });
      clock!.run(1000);
      const start = `${calendar!.step()} ${find(".k2-tcal-heading h2").innerText}`;
      const box = find(`.k2-tcal-area [data-day="${from.slice(0, 4)}-08-18"]`).getBoundingClientRect();
      const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true, cancelable: true };
      const under = () => document.elementFromPoint(at.clientX, at.clientY)!;
      const wheel = (deltaY: number) => under().dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY, ...at }));
      const zoom = () => {
        if (how === "notch") wheel(-120);
        else if (how === "slider") find('.k2-tcal-step[data-step="month"]').click();
        else if (how === "key") {
          under().dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse", ...at }));
          find(".k2-tcal-today").dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true }));
        } else {
          for (let count = 0; count < 10; count++) wheel(-7.5 * Math.log(how === "pinch" ? 1.5 : how));
        }
      };
      const button = { today: ".k2-tcal-today", next: ".k2-tcal-arrow:last-child", previous: ".k2-tcal-arrow" }[jump];
      const go = () => find(button).click();
      (first === "jump" ? go : zoom)();
      clock!.run(after);
      (first === "jump" ? zoom : go)();
      clock!.run(1500);
      return { start, end: `${calendar!.step()} ${find(".k2-tcal-heading h2").innerText}` };
    },
    { jump, first, from, how, after },
  );

test("Today counts when a zoom or another step follows while the years still glide there", async () => {
  await pages.open(scene({ manual: true }), WIDE, async (page) => {
    const seen: string[] = [];
    const right: string[] = [];
    for (const from of ["2026-05-05", "2028-05-05"]) {
      for (const how of ["notch", "pinch", "key", "slider"] as const) {
        for (const after of [0, 16, 64, 112, 160, 240]) {
          const name = `${from} ${how} ${after}:`;
          const { start, end } = await zoomAndJump(page, "today", "jump", from, how, after);
          seen.push(`${name} ${start}, ${end}`);
          // With a pointer it opens the month below it, and without one the month of the chosen day, which is today.
          right.push(`${name} year ${from.slice(0, 4)}, month ${how === "slider" ? "März" : "August"} 2027`);
        }
      }
    }
    expect(seen).toEqual(right);
  });
}, 60_000);

test("Today also counts while a zoom out of the year has not come to rest", async () => {
  await pages.open(scene({ manual: true }), WIDE, async (page) => {
    const seen: string[] = [];
    const right: string[] = [];
    for (const from of ["2026-05-05", "2028-05-05"]) {
      // A small pull stays in the year, a larger one opens the month on letting go, and the largest does so at once.
      for (const [how, end] of [
        [1.05, "year 2027"],
        [1.2, "month März 2027"],
        [1.5, "month März 2027"],
        ["notch", "month März 2027"],
      ] as const) {
        for (const after of [0, 16, 64, 112, 160, 400]) {
          const name = `${from} ${how} ${after}:`;
          const found = await zoomAndJump(page, "today", "zoom", from, how, after);
          seen.push(`${name} ${found.start}, ${found.end}`);
          right.push(`${name} year ${from.slice(0, 4)}, ${end}`);
        }
      }
    }
    expect(seen).toEqual(right);
  });
}, 60_000);

test("years away from today, today, next and previous count while a zoom out of the year has not come to rest, and a zoom counts right after today", async () => {
  const lane = (year: number) =>
    pages.open(scene({ manual: true }), WIDE, async (page) => {
      const seen: string[] = [];
      const right: string[] = [];
      for (const [how, ends] of [
        [1.05, "year"],
        [1.2, "month"],
        [1.5, "month"],
        ["notch", "month"],
      ] as const) {
        for (const [jump, date] of [
          ["today", ends === "year" ? "2027" : "März 2027"],
          ["next", ends === "year" ? `${year + 1}` : `September ${year}`],
          ["previous", ends === "year" ? `${year - 1}` : `Juli ${year}`],
        ] as const) {
          for (const after of [0, 112, 400]) {
            const name = `${year} ${how}, ${jump} after ${after}:`;
            const { end } = await zoomAndJump(page, jump, "zoom", `${year}-05-05`, how, after);
            seen.push(`${name} ${end}`);
            right.push(`${name} ${ends} ${date}`);
          }
        }
      }
      for (const how of ["notch", "pinch", "key", "slider"] as const) {
        const { end } = await zoomAndJump(page, "today", "jump", `${year}-05-05`, how, 0);
        seen.push(`${year} today, ${how}: ${end}`);
        right.push(`${year} today, ${how}: month ${how === "slider" ? "März" : "August"} 2027`);
      }
      expect(seen).toEqual(right);
    });
  await Promise.all([2011, 2043].map(lane));
}, 60_000);

test("rolling to a year that is ready and data that arrive again draw nothing", async () => {
  await pages.open(scene({ events: manyEvents(600) }), WIDE, async (page) => {
    await rested(page);
    const work = async (run: () => Promise<unknown>) => {
      await page.evaluate(() => {
        const seen = { years: new Set<string>(), changed: new Set<string>() };
        new MutationObserver((records) => {
          for (const { target, type } of records) {
            const element = target as HTMLElement;
            const month = element.closest<HTMLElement>("[data-month]")?.dataset.month;
            if (type === "childList") seen.years.add(element.closest<HTMLElement>("[data-year]")?.dataset.year ?? "new");
            else if (month) seen.changed.add(month);
          }
        }).observe(document.querySelector(".k2-tcal-year")!, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["style", "data-busy", "aria-label"],
        });
        Object.assign(window, { seen });
      });
      await run();
      return page.evaluate(() => {
        const { seen } = window as unknown as { seen: { years: Set<string>; changed: Set<string> } };
        return { years: [...seen.years].sort(), changed: [...seen.changed] };
      });
    };
    expect(await page.locator(".k2-tcal-year-page").evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.year))).toEqual([
      "2025",
      "2026",
      "2027",
      "2028",
      "2029",
    ]);
    await hoverInPlace(day(page, "2027-06-15"));
    const rolled = await work(async () => {
      await swing(page, 0, 160);
      await page.waitForFunction(() => window.calendarPage.calendar!.from() > 20_820);
    });
    // 2028 stood there already; only the year after it may come new
    expect(rolled.years.filter((year) => year === "2028" || year === "2027")).toEqual([]);
    expect(rolled.changed).toEqual([]);
    await rested(page);
    // Each stands alone in its place, and its months are there from the start: the browser styles everything beside
    // what comes or goes again.
    const beside = await page
      .locator(".k2-tcal-year-page")
      .evaluateAll((all) => all.map((one) => [one.parentElement!.childElementCount - 1, one.childElementCount]));
    expect(beside).toEqual(beside.map(() => [0, 12]));
    const again = await work(async () => {
      await page.evaluate((events) => window.calendarPage.setEvents(events), manyEvents(600));
      await page.waitForTimeout(100);
    });
    expect(again).toEqual({ years: [], changed: [] });
    const one = await work(async () => {
      const events = manyEvents(600).map((event) =>
        event.id === "t330" ? { ...event, start: "2028-05-20T06:00", end: "2028-05-20T06:30" } : event,
      );
      await page.evaluate((next) => window.calendarPage.setEvents(next), events);
      await page.waitForTimeout(100);
    });
    expect(one.years).toEqual([]);
    // March 2027, which it left, and May 2028
    expect(one.changed.sort()).toEqual([String(2027 * 12 + 2), String(2028 * 12 + 4)]);
  });
}, 30_000);

test("the keyboard goes from day to day and year to year, and opens a month", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await day(page, "2027-03-10").focus();
    for (const [key, to] of [
      ["ArrowRight", "2027-03-11"],
      ["ArrowDown", "2027-03-18"],
      ["Home", "2027-03-15"],
      ["End", "2027-03-21"],
      ["PageDown", "2028-03-21"],
      ["PageUp", "2027-03-21"],
    ] as const) {
      await page.keyboard.press(key);
      expect(await focused(page)).toBe(to);
    }
    for (let at = 0; at < 12; at++) await page.keyboard.press("ArrowUp");
    expect(await focused(page)).toBe("2026-12-27");
    await rested(page);
    expect(await shown(page)).toEqual({ years: [2026], off: 0 });
    await page.keyboard.press("Enter");
    expect([await step(page), await title(page), await focused(page)]).toEqual(["month", "Dezember 2026", "2026-12-27"]);
  });
}, 20_000);

test("after every jump the keyboard goes on from the chosen day in the year that shows, large and on a phone", async () => {
  for (const width of [1126, 390]) {
    await pages.open(scene({ date: "2026-05-05" }), { width, height: 820 }, async (page) => {
      const press = async (keys: string) => {
        for (const key of keys.split(" ")) await page.keyboard.press(key);
      };
      const stands = async () => [width, await step(page), await title(page), await focused(page)];
      await day(page, "2026-05-05").focus();
      await press("h");
      expect(await stands()).toEqual([width, "year", "2027", "2027-03-10"]);
      await press("ArrowRight");
      expect(await stands()).toEqual([width, "year", "2027", "2027-03-11"]);
      await press("j");
      expect(await stands()).toEqual([width, "year", "2028", "2028-03-11"]);
      await press("ArrowRight k k");
      expect(await stands()).toEqual([width, "year", "2026", "2026-03-12"]);
      // far away, faster than anything can glide, and back
      await press("j j j j j j j j j j j j");
      expect(await stands()).toEqual([width, "year", "2038", "2038-03-12"]);
      await press("h ArrowLeft");
      expect(await stands()).toEqual([width, "year", "2027", "2027-03-09"]);
      await rested(page);
      expect((await shown(page)).years).toContain(2027);
      await press("k Enter");
      expect(await stands()).toEqual([width, "month", "März 2026", "2026-03-09"]);
    });
  }
}, 40_000);

test("the focus goes along when the wheel or the page leads to another year, however far", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await day(page, "2027-03-10").focus();
    await page.mouse.move(600, 400);
    await page.mouse.wheel(0, 120);
    await rested(page);
    expect([await title(page), await focused(page)]).toEqual(["2028", "2028-03-10"]);
    await page.evaluate(() => window.calendarPage.setPlace({ step: "year", date: "2060-08-15" }));
    await rested(page);
    expect([await title(page), await focused(page)]).toEqual(["2060", "2060-08-15"]);
    await page.keyboard.press("Enter");
    expect(await title(page)).toBe("August 2060");
  });
}, 20_000);

test("on a phone the years roll freely and open where the chosen day is", async () => {
  await pages.open(scene({ date: "2027-10-20" }), { width: 390, height: 780, touch: true }, async (page) => {
    await rested(page);
    const box = (await day(page, "2027-10-20").boundingBox())!;
    expect(box.y).toBeGreaterThan(100);
    expect(box.y + box.height).toBeLessThan(780);
    expect(await title(page)).toBe("2027");
    if (browserName !== "webkit") {
      const cdp = await page.context().newCDPSession(page);
      for (let at = 0; at < 2; at++) await dragUp(page, 195, 700, 150);
      await rested(page);
      expect(await title(page)).toBe("2028");
      await cdp.send("Input.synthesizePinchGesture", { x: 195, y: 450, scaleFactor: 2, gestureSourceType: "touch" });
      expect(await page.evaluate(() => visualViewport!.scale)).toBe(1);
      expect(await step(page)).toBe("year");
    }
    const [name, month] = await page
      .locator('.k2-tcal-year [data-day$="-05-12"]')
      .first()
      .evaluate((one) => [(one as HTMLElement).dataset.day!, one.closest("section")!.querySelector("h3")!.innerText]);
    await day(page, name!).tap();
    expect(month).toBe("Mai");
    expect(await title(page)).toBe(`Mai ${name!.slice(0, 4)}`);
    expect(await page.locator(".k2-tcal-chosen h3").innerText()).toEndWith("12. Mai");
  });
}, 30_000);

test.skipIf(browserName === "webkit")(
  "a finger on a large screen turns one year",
  async () => {
    await pages.open(scene(), { width: 1024, height: 900, touch: true }, async (page) => {
      await dragUp(page, 500, 700, 200);
      await rested(page);
      expect(await shown(page)).toEqual({ years: [2028], off: 0 });
      expect(await title(page)).toBe("2028");
    });
  },
  20_000,
);

test("less motion: another year is there at once", async () => {
  await pages.open(scene(), { ...WIDE, reducedMotion: "reduce" }, async (page) => {
    await page.locator(".k2-tcal-arrow").last().click();
    // settled: without motion the year stands with the click
    expect(await shown(page)).toEqual({ years: [2028], off: 0 });
  });
}, 20_000);

test("the year passes axe, light and dark, large and on a phone", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    expect(await axeFaultsInBothThemes(page)).toEqual([]);
    await page.setViewportSize({ width: 390, height: 780 });
    await rested(page);
    expect(await axeFaultsInBothThemes(page)).toEqual([]);
  });
}, 60_000);

const PHONE = { width: 390, height: 780 };
/** The day that someone sees as chosen, the one with the focus, and whether it is in the picture. */
const stands = (page: Page) =>
  page.evaluate(() => {
    const { calendar } = window.calendarPage;
    const cell = document.activeElement as HTMLElement;
    const [box, view] = [cell, document.querySelector(".k2-tcal-year")!].map((one) => one.getBoundingClientRect());
    return {
      chosen: new Date(calendar!.day() * 86_400_000).toISOString().slice(0, 10),
      focus: cell.dataset.day,
      shows: box!.top >= view!.top && box!.bottom <= view!.bottom,
    };
  });
/** From 31 August 2027 on. The first key leads to another year, and the next ones come while it still glides there. */
const WALKS: readonly (readonly [keys: string, to: string])[] = [
  ["j ArrowRight", "2028-09-01"],
  ["k ArrowRight", "2026-09-01"],
  ["PageDown ArrowRight", "2028-09-01"],
  ["PageUp ArrowDown", "2026-09-07"],
  ["j ArrowDown ArrowDown ArrowDown", "2028-09-21"],
  ["j ArrowLeft PageUp", "2027-08-30"],
  ["j Home", "2028-08-28"],
  ["j End", "2028-09-03"],
  ["k j ArrowUp", "2027-08-24"],
  ["j PageDown End ArrowRight", "2029-09-03"],
];
for (const pause of [0, 60, 120, 400]) {
  test(`where the years roll freely, the next key counts for the same day ${pause} ms after another one`, async () => {
    await pages.open(scene({ date: "2027-08-31" }), PHONE, async (page) => {
      const wrong: string[] = [];
      for (const [keys, to] of WALKS) {
        await page.evaluate(() => window.calendarPage.setPlace({ step: "year", date: "2020-01-01" }));
        await page.evaluate(() => window.calendarPage.setPlace({ step: "year", date: "2027-08-31" }));
        await rested(page);
        await day(page, "2027-08-31").focus();
        for (const [at, key] of keys.split(" ").entries()) {
          if (at > 0 && pause) await page.waitForTimeout(pause);
          await page.keyboard.press(key);
        }
        await rested(page);
        const seen = JSON.stringify(await stands(page));
        if (seen !== JSON.stringify({ chosen: to, focus: to, shows: true })) wrong.push(`${keys}: ${seen} instead of ${to}`);
      }
      expect(wrong).toEqual([]);
      await page.keyboard.press("Enter");
      expect(await title(page)).toBe("September 2029");
    });
  }, 60_000);
}

for (const key of ["ArrowRight", "ArrowDown", "Home", "PageDown", "j"]) {
  test(`a key right after the wheel counts for the same day as after a pause where the years roll freely: ${key}`, async () => {
    await pages.open(scene({ date: "2027-03-31" }), PHONE, async (page) => {
      const ends: string[] = [];
      for (const pause of [0, 60, 120, 400]) {
        await page.evaluate(() => window.calendarPage.setPlace({ step: "year", date: "2020-01-01" }));
        await page.evaluate(() => window.calendarPage.setPlace({ step: "year", date: "2027-03-31" }));
        await rested(page);
        const before = await page.locator(".k2-tcal-year").evaluate((root) => root.scrollTop);
        await day(page, "2027-03-31").focus();
        await page.locator(".k2-tcal-year").hover();
        await page.mouse.wheel(0, 700);
        // the wheel has done all of its way, and the calendar has seen it
        await page.waitForFunction((to) => Math.abs(document.querySelector(".k2-tcal-year")!.scrollTop - to) < 1, before + 700);
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        if (pause) await page.waitForTimeout(pause);
        await page.keyboard.press(key);
        await rested(page);
        const { chosen, focus, shows } = await stands(page);
        ends.push(`${chosen} ${focus === chosen} ${shows}`);
      }
      expect(ends[3]).toEndWith("true true");
      expect([...new Set(ends)]).toEqual([ends[3]!]);
    });
  }, 30_000);
}

test.skipIf(browserName === "webkit")(
  "a key right after a swipe through the years stands at the day that it led to",
  async () => {
    for (const [key, pause] of [
      ["ArrowRight", 0],
      ["ArrowDown", 120],
      ["j", 60],
    ] as const) {
      await pages.open(scene({ date: "2027-03-31" }), { ...PHONE, touch: true }, async (page) => {
        await rested(page);
        await day(page, "2027-03-31").focus();
        await (await fingers(page))((share) => [{ x: 195, y: 700 - 500 * share }], 100);
        if (pause) await page.waitForTimeout(pause);
        await page.keyboard.press(key);
        const chosen = await page.evaluate(() => window.calendarPage.calendar!.day());
        await rested(page);
        expect([key, await stands(page)]).toEqual([key, { chosen: keyOfDay(chosen), focus: keyOfDay(chosen), shows: true }]);
      });
    }
  },
  30_000,
);

test("a year that gets another size on its way to another one still shows the chosen day", async () => {
  await pages.open(scene({ date: "2027-08-31" }), PHONE, async (page) => {
    await rested(page);
    await day(page, "2027-08-31").focus();
    // In one task with a frame near the end of the glide, so that no pause of the machine decides what is on its way.
    await page.evaluate(async () => {
      const { calendar } = window.calendarPage;
      const root = document.querySelector<HTMLElement>(".k2-tcal-year")!;
      const from = root.scrollTop;
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true }));
      while (root.scrollTop - from < 700) await new Promise(requestAnimationFrame);
      document.querySelector<HTMLElement>("#root")!.style.height = `${calendar!.size().height - 60}px`;
    });
    await rested(page);
    expect(await stands(page)).toEqual({ chosen: "2028-08-31", focus: "2028-08-31", shows: true });
  });
}, 20_000);

test("free years that were rolled by a single px at last stay where they are when the calendar gets another height", async () => {
  await pages.open(scene(), { width: 700, height: 420 }, async (page) => {
    const top = () => page.locator(".k2-tcal-year").evaluate((root) => root.scrollTop);
    const setHeight = (height: string) =>
      page.evaluate((value) => {
        document.querySelector<HTMLElement>("#root")!.style.height = value;
      }, height);
    await hoverInPlace(day(page, "2027-03-10"));
    // The browser may end a longer way with a single px as well. So each roll is looked at, and not only the short ones.
    for (const by of [40, 1, -40, -1]) {
      const before = await top();
      await page.mouse.wheel(0, by);
      await rested(page);
      const at = await top();
      expect(at - before).toBe(by);
      // A line comes above the calendar and goes again.
      for (const height of ["calc(100% - 44px)", ""]) {
        await setHeight(height);
        await rested(page);
        expect({ by, height, top: await top() }).toEqual({ by, height, top: at });
      }
    }
  });
}, 30_000);
