import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, hoverInPlace, launchHookMs, pressAcrossRebuild, settled, waitInPage } from "../../../test/browser";
import { manyEvents, shopEvents, signEvents } from "../../../test/time-calendar-events";
import { atRest, drag, newWindow, runClock, soon } from "../../../test/time-calendar-hand";
import { axeFaults, type CalendarPages, calendarPages, swing } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import { dayOfKey, keyOfDay } from "./days";
import type { TimeCalendarEvent } from "./types";

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const scene = (rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  // the band and what it opens, so that zooming out ends at the month
  steps: ["day", "week", "2weeks", "3weeks", "4weeks", "month"],
  step: "month",
  date: "2027-03-10",
  events: shopEvents(),
  ...rest,
});
const step = (page: Page) => page.locator(".k2-tcal").getAttribute("data-step");
const title = (page: Page) => page.locator(".k2-tcal-heading h2").innerText();
const entry = (page: Page, id: string) => page.locator(`.k2-tcal-area [data-entry="${id}"]`).first();
const day = (page: Page, key: string) => page.locator(`[data-day="${key}"]`);
const shownWindow = (page: Page) => page.locator(".k2-tcal-window");
const focused = (page: Page) =>
  page.evaluate(() => {
    const { entry, day } = (document.activeElement as HTMLElement).dataset;
    return entry ?? day ?? document.activeElement!.textContent!.trim();
  });

/** The week at the upper edge, how far it is from it, and how many weeks show. */
const top = (page: Page) =>
  page.locator(".k2-tcal-band").evaluate((band) => {
    const { top, bottom } = band.getBoundingClientRect();
    const rows = [...band.querySelectorAll<HTMLElement>(".k2-tcal-week")].map((row) => ({ row, box: row.getBoundingClientRect() }));
    const inside = rows.filter(({ box }) => box.bottom > top + 1 && box.top < bottom - 1);
    // `+ 0`: a hair above its place rounds to -0, which is not equal to 0.
    const off = Math.round((inside[0]!.box.top - top) * 64) / 64 + 0;
    return { week: inside[0]!.row.dataset.week, off, weeks: inside.length };
  });
/**
 * Waits until the band stands on a whole week, the calendar names the same one, nothing glides any more, and the
 * application has heard of it. A band that stays at another week than the calendar never rests, and neither does a
 * calendar that keeps to itself where it stands: a notch of the wheel is told only about half a second later.
 */
const rested = async (page: Page) => {
  // settled: this is the wait itself, and what it measures counts only once it no longer changes
  await page.evaluate(async () => {
    const band = document.querySelector<HTMLElement>(".k2-tcal-band")!;
    const first = () => {
      const edge = band.getBoundingClientRect().top + 1;
      return [...band.querySelectorAll<HTMLElement>(".k2-tcal-week")].find((row) => row.getBoundingClientRect().bottom > edge)?.dataset
        .week;
    };
    const key = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);
    const named = () => key(window.calendarPage.calendar!.from());
    const stands = () => {
      const { from, to } = window.calendarPage.calendar!.visible();
      return `${window.calendarPage.calendar!.chosen()} ${key(window.calendarPage.calendar!.day())} ${key(from)} ${key(to)}`;
    };
    const heard = () => `${window.calendarPage.known.step} ${window.calendarPage.known.date} ${window.calendarPage.ranges.at(-1)}`;
    const at = () => `${band.scrollTop} ${band.style.gridAutoRows} ${band.dataset.free} ${first()} ${named()}`;
    for (let tries = 0; tries < 20; tries++) {
      const before = at();
      await new Promise((done) => setTimeout(done, 400));
      const row = Number.parseFloat(band.style.gridAutoRows);
      const off = band.scrollTop - Math.round(band.scrollTop / row) * row;
      const moving = document.getAnimations().some((animation) => animation.timeline === document.timeline);
      const whole = band.dataset.free === undefined && Math.abs(off) < 1 && first() === named();
      if (before === at() && whole && !moving && heard() === stands()) return;
    }
    throw new Error(`the band never rested: ${at()}, it stands at ${stands()}, the application heard ${heard()}`);
  });
  await settled(page);
};

/** What someone sees in the band: numbers, entries and "+n more", with their places. */
const picture = () => {
  // The first picture brings the band of a phone and the wide one, and the style sheet shows one of them.
  const band = [...document.querySelectorAll(".k2-tcal-band")].find((one) => one.clientHeight > 0)!.getBoundingClientRect();
  const seen = ".k2-tcal-head :is(h2, button, .k2-tcal-slider), .k2-tcal-weekdays > span, .k2-tcal-number, .k2-tcal-entry, .k2-tcal-more";
  return [...document.querySelectorAll<HTMLElement>(seen)].flatMap((element) => {
    const box = element.getBoundingClientRect();
    if (element.closest(".k2-tcal-cards")?.clientHeight === 0) return [];
    const inBand = !element.closest(".k2-tcal-band") || (box.bottom > band.top + 1 && box.top < band.bottom - 1);
    if (box.width < 1 || box.height < 1 || !inBand) return [];
    // What the style sheet leaves out has no height.
    const parts = [...element.children].filter((part) => part.getBoundingClientRect().height >= 1) as HTMLElement[];
    const words = element.dataset.entry ? parts.map((part) => part.innerText).join(" ") : element.innerText;
    return [`${words.replace(/\s+/g, " ").trim()} ${[box.left, box.top, box.width, box.height].map(Math.round).join(" ")}`];
  });
};
/** For every day in the picture: the entries it shows and those it counts. */
const counted = () =>
  Object.fromEntries(
    [...document.querySelectorAll<HTMLElement>(".k2-tcal-week")].flatMap((week) => {
      const band = document.querySelector(".k2-tcal-band")!.getBoundingClientRect();
      const row = week.getBoundingClientRect();
      if (row.bottom <= band.top + 1 || row.top >= band.bottom - 1) return [];
      const drawn = [...week.querySelectorAll<HTMLElement>(".k2-tcal-entry")]
        .filter((element) => element.closest(".k2-tcal-cards")?.clientHeight !== 0)
        .map((element) => element.getBoundingClientRect())
        .filter((box) => box.height > 1);
      return [...week.querySelectorAll<HTMLElement>("[data-day]")].map((cell) => {
        const { left, right } = cell.getBoundingClientRect();
        const more = [...cell.querySelectorAll<HTMLElement>(".k2-tcal-more")].filter((button) => button.getBoundingClientRect().height > 1);
        const inside = drawn.filter((box) => box.left < right - 8 && box.right > left + 8);
        const over = inside.filter((box) => box.bottom > row.bottom + 0.5).length;
        return [
          cell.dataset.day!,
          `${inside.length + more.reduce((sum, button) => sum + Number.parseInt(button.innerText.slice(1), 10), 0)}${over ? ` ${over} over the edge` : ""}`,
        ];
      });
    }),
  );

/** Made-up events from a fixed seed: single days, long bars and times, some days very full. */
const randomEvents = (seed: number, count: number): TimeCalendarEvent[] => {
  let state = seed;
  const next = (most: number) => {
    state = (state * 48271) % 2147483647;
    return state % most;
  };
  const first = dayOfKey("2027-02-20");
  return Array.from({ length: count }, (_, at): TimeCalendarEvent => {
    const on = first + (next(3) === 0 ? 20 + next(3) : next(60));
    const base = { id: `r${at}`, title: ["Runde", "Gespräch mit der Werkstatt", "Ein ziemlich langer Titel für zwei Zeilen"][next(3)]! };
    if (next(3) === 0) return { ...base, start: keyOfDay(on), end: keyOfDay(on + 1 + next(12)), tone: "emerald" };
    const hour = String(7 + next(12)).padStart(2, "0");
    return { ...base, start: `${keyOfDay(on)}T${hour}:00`, end: `${keyOfDay(on)}T${hour}:45`, lines: next(2) ? ["Halle 4"] : [] };
  });
};
const expected = (events: readonly TimeCalendarEvent[], keys: readonly string[]) =>
  Object.fromEntries(
    keys.map((key) => {
      const at = dayOfKey(key);
      const there = events.filter((event) => {
        const start = dayOfKey(String(event.start));
        return String(event.start).length === 10 ? at >= start && at < dayOfKey(String(event.end)) : at === start;
      });
      return [key, String(there.length)];
    }),
  );

test("the first picture of the server stands where the browser goes on, at every step", async () => {
  const scenes = [
    { step: "month", width: 1440, height: 900 },
    { step: "month", width: 760, height: 560 },
    // Both sides of the height at which the steps between week and month go, and lower.
    { step: "month", width: 1126, height: 484 },
    { step: "month", width: 1126, height: 483 },
    { step: "month", width: 1126, height: 400 },
    { step: "month", width: 1126, height: 310 },
    { step: "month", width: 760, height: 480 },
    { step: "month", width: 390, height: 480 },
    { step: "month", width: 1024, height: 480, touch: true },
    // On both sides of every width at which the head or the rows change, because nothing may move or go away.
    { step: "month", width: 390, height: 844 },
    { step: "month", width: 559, height: 820 },
    { step: "month", width: 560, height: 820 },
    { step: "month", width: 700, height: 820 },
    { step: "month", width: 719, height: 820 },
    { step: "month", width: 720, height: 820 },
    { step: "month", width: 800, height: 820, touch: true },
    { step: "4weeks", width: 1126, height: 820 },
    { step: "3weeks", width: 1126, height: 820 },
    { step: "3weeks", width: 1440, height: 900 },
    { step: "2weeks", width: 1126, height: 700 },
    { step: "2weeks", width: 1000, height: 640 },
  ] as const;
  // The words of a cut title are the same for the page, so what can be read is compared as an image.
  const image = async (page: Page) => `data:image/png;base64,${(await page.locator(".k2-tcal-area").screenshot()).toString("base64")}`;
  /** The pixels someone could tell apart. The edges of round dots are a little lighter or darker once the band can roll. */
  const unlike = (page: Page, images: string[]) =>
    page.evaluate(async (images) => {
      const [one, other] = await Promise.all(
        images.map(async (source) => {
          const picture = new Image();
          picture.src = source;
          await picture.decode();
          const context = new OffscreenCanvas(picture.width, picture.height).getContext("2d")!;
          context.drawImage(picture, 0, 0);
          return context.getImageData(0, 0, picture.width, picture.height).data;
        }),
      );
      return one!.filter((light, at) => Math.abs(light - other![at]!) > 24).length;
    }, images);
  for (const { step, width, height, ...rest } of scenes) {
    let server: string[] = [];
    let drawn = "";
    await pages.open(
      scene({ step, locale: width === 1440 ? "en" : "de" }),
      { width, height, ...rest },
      async (page) => {
        expect({ step, width, seen: await page.evaluate(picture) }).toEqual({ step, width, seen: server });
        expect(server.length).toBeGreaterThan(30);
        // Chromium smooths the letters in another way on a touch screen, once the band can roll.
        if (!("touch" in rest))
          expect({ step, width, unlike: await unlike(page, [drawn, await image(page)]) }).toEqual({ step, width, unlike: 0 });
      },
      {
        early: async (page) => {
          server = await page.evaluate(picture);
          drawn = await image(page);
        },
      },
    );
  }
}, 60_000);

test("nothing in the head moves when the browser takes over, at any height", async () => {
  /** Every part that shows, with its words and its place. The chosen step of the slider gets a face of its own later. */
  const head = () =>
    [
      ...document.querySelectorAll<HTMLElement>(".k2-tcal-head, .k2-tcal-head :is(h2, small, button, .k2-tcal-slider, .k2-tcal-nav)"),
    ].flatMap((element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      if (!width || !height) return [];
      const name = element.className || element.localName;
      // The head itself has the words of its parts. Those of the server also hold the shorter titles, which stand out of sight.
      const words = element.matches(".k2-tcal-head") ? "" : element.innerText.replace(/\s+/g, " ");
      return [`${name} ${words} ${[left, top, width, height].map(Math.round).join(" ")}`];
    });
  const wrong: unknown[] = [];
  for (const locale of ["de", "en"]) {
    for (const width of [390, 744, 1126, 1440]) {
      for (const height of [300, 480, 484, 900]) {
        let server: string[] = [];
        await pages.open(
          scene({ locale }),
          { width, height },
          async (page) => {
            const browser = await page.evaluate(head);
            if (JSON.stringify(browser) !== JSON.stringify(server)) wrong.push({ locale, width, height, server, browser });
          },
          {
            early: async (page) => {
              server = await page.evaluate(head);
            },
          },
        );
        expect(server.length).toBeGreaterThan(4);
      }
    }
  }
  expect(wrong).toEqual([]);
}, 60_000);

test("what a day shows and what it counts are always all of it, for the server and at every height", async () => {
  for (const [seed, step, height] of [
    [7, "month", 900],
    [11, "month", 600],
    [13, "4weeks", 760],
    [17, "3weeks", 820],
    [19, "2weeks", 560],
  ] as const) {
    const events = randomEvents(seed, 150);
    const check = async (page: Page, who: string) => {
      const found = await page.evaluate(counted);
      expect({ seed, step, who, found }).toEqual({ seed, step, who, found: expected(events, Object.keys(found)) });
    };
    await pages.open(
      scene({ step, events }),
      { width: 1126, height },
      async (page) => {
        await check(page, "browser");
        await page.setViewportSize({ width: 700, height: height - 40 });
        await rested(page);
        await check(page, "narrow");
      },
      { early: (page) => check(page, "server") },
    );
  }
}, 40_000);

test("a place that comes back late or is given again never moves the band, and a place of the application does", async () => {
  for (const step of ["month", "2weeks"] as const) {
    await pages.open(scene({ step, date: "2027-03-17" }), WIDE, async (page) => {
      const next = page.locator(".k2-tcal-arrow").last();
      for (let click = 0; click < 3; click++) {
        await next.click();
        await rested(page);
      }
      const there = await top(page);
      const heading = await title(page);
      // The oldest answer comes last, and the application adds a height of its own to one of them.
      const answers = await page.evaluate(() => window.calendarPage.places.map(([place]) => place));
      expect(answers).toHaveLength(3);
      for (const answer of [answers[2]!, { ...answers[1]!, hourHeight: 70 }, answers[0]!, answers[0]!]) {
        await page.evaluate((place) => window.calendarPage.giveBack({ ...place }), answer);
        await settled(page);
        expect({ step, answer, there: await top(page), heading: await title(page) }).toEqual({ step, answer, there, heading });
      }
      // Back to a place that was told before.
      await page.evaluate((place) => window.calendarPage.setPlace(place), answers[1]!);
      await rested(page);
      expect({ step, week: (await top(page)).week }).toEqual({ step, week: { month: "2027-04-26", "2weeks": "2027-04-12" }[step] });
      await page.evaluate((step) => window.calendarPage.setPlace({ step, date: "2027-07-14" }), step);
      await rested(page);
      expect({ step, week: (await top(page)).week }).toEqual({ step, week: { month: "2027-06-28", "2weeks": "2027-07-12" }[step] });
    });
  }
}, 30_000);

test("the band rolls with the wheel, rests on whole weeks and tells the application once", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    expect(await top(page)).toEqual({ week: "2027-03-01", off: 0, weeks: 6 });
    expect(await title(page)).toBe("März 2027");
    await hoverInPlace(day(page, "2027-03-17"));
    await page.evaluate(() => {
      const seen = { last: 0, pauses: 0 };
      document.querySelector(".k2-tcal-band")!.addEventListener("scroll", ({ timeStamp }) => {
        if (seen.last && timeStamp - seen.last > 100) seen.pauses++;
        seen.last = timeStamp;
      });
      Object.assign(window, { seen });
    });
    await swing(page, 0, 620, 20);
    await rested(page);
    const after = await top(page);
    expect(after.off).toBe(0);
    expect(dayOfKey(after.week!)).toBeGreaterThan(dayOfKey("2027-03-15"));
    // A browser may roll further than the wheel says, so the month follows from the week: the one with most of the days.
    const months = Array.from({ length: 42 }, (_, at) => keyOfDay(dayOfKey(after.week!) + at).slice(0, 7));
    const count = (month: string) => months.filter((other) => other === month).length;
    const most = months.reduce((best, month) => (count(month) > count(best) ? month : best));
    const name = new Intl.DateTimeFormat("de", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${most}-15`));
    expect(await title(page)).toBe(name);
    const places = await page.evaluate(() => window.calendarPage.places);
    expect(places.at(-1)).toEqual([{ step: "month", date: "2027-03-10", from: after.week! }, "replace"]);
    // Once, unless the machine paused in the middle: then nobody can tell that from someone who stopped there.
    const pauses = await page.evaluate(() => (window as unknown as { seen: { pauses: number } }).seen.pauses);
    expect(places.length).toBeLessThanOrEqual(1 + pauses);
    expect(places.every(([, history]) => history === "replace")).toBe(true);
  });
}, 20_000);

/** Watches the band: where it stands in rows, where the browser said it stopped, and how often the calendar set a place. */
const watchBand = (page: Page, { snaps = true, tells = true } = {}) =>
  page.evaluate(
    ({ snaps, tells }) => {
      const band = document.querySelector<HTMLElement>(".k2-tcal-band")!;
      if (!snaps) band.style.scrollSnapType = "none";
      if (!tells) window.addEventListener("scrollend", (event) => event.stopImmediatePropagation(), { capture: true });
      const row = () => band.scrollTop / Number.parseFloat(band.style.gridAutoRows);
      const seen = { row, stops: [] as number[], sets: 0 };
      const scrollTo = band.scrollTo.bind(band);
      band.scrollTo = (options?: ScrollToOptions | number) => {
        seen.sets++;
        scrollTo(options as ScrollToOptions);
      };
      band.addEventListener("wheel", () => seen.stops.splice(0), { passive: true });
      band.addEventListener("scrollend", () => seen.stops.push(row()));
      Object.assign(window, { seen });
    },
    { snaps, tells },
  );
const watched = (page: Page) =>
  page.evaluate(() => {
    const { seen } = window as unknown as { seen: { row: () => number; stops: number[]; sets: number } };
    return { row: seen.row(), stops: seen.stops, sets: seen.sets };
  });
const isWhole = (row: number) => Math.abs(row - Math.round(row)) < 0.01;

/**
 * The time of the calendar stands still here, so none of its waits ends. WebKit on Linux stops between two weeks after a few
 * quick steps of the wheel, and what brings the band to a whole week then is only that the browser says it has stopped.
 */
for (const step of ["month", "2weeks"] as const) {
  test(`the band goes to the nearest week as soon as the browser stops: ${step}`, async () => {
    await pages.open(scene({ step, manual: true }), WIDE, async (page) => {
      await runClock(page, 2000);
      await hoverInPlace(day(page, "2027-03-17"));
      await watchBand(page);
      for (const way of [150, -90, 240, 70, -200, 130]) {
        await swing(page, 0, way, 6);
        await atRest(page);
        const { row, stops, sets } = await watched(page);
        expect({ way, row, whole: isWhole(row) }).toEqual({ way, row, whole: true });
        const between = stops.find((at) => !isWhole(at));
        if (between !== undefined) expect(row).toBeCloseTo(Math.round(between), 1);
        // Chromium snaps by itself, so the calendar has nothing to do there.
        if (browserName === "chromium") expect({ way, sets }).toEqual({ way, sets: 0 });
        await runClock(page, 2000);
        // settled: the band is at rest since before the clock ran, and must not move with it
        const { week, off } = await top(page);
        expect({ week, off }).toEqual({ week: keyOfDay(await page.evaluate(() => window.calendarPage.calendar!.from())), off: 0 });
      }
    });
  }, 30_000);
}

test("a band that stands at a whole week when the browser stops is left alone", async () => {
  for (const [step, way] of [
    ["month", 100],
    ["2weeks", 300],
  ] as const) {
    await pages.open(scene({ step }), WIDE, async (page) => {
      await hoverInPlace(day(page, "2027-03-17"));
      await watchBand(page);
      const before = (await watched(page)).row;
      // Every browser snaps after a single step, here one of most of a row.
      for (const by of [way, way, -way]) {
        await page.mouse.wheel(0, by);
        await atRest(page);
      }
      const { row, stops, sets } = await watched(page);
      expect({ step, moved: row !== before, whole: isWhole(row), stops: stops.length > 0, sets }).toEqual({
        step,
        moved: true,
        whole: true,
        stops: true,
        sets: 0,
      });
      await page.evaluate(() => document.querySelector(".k2-tcal-band")!.dispatchEvent(new Event("scrollend")));
      expect(await watched(page)).toMatchObject({ row, sets: 0 });
    });
  }
}, 30_000);

test("where the browser leaves the band between two weeks, it goes on as it stops, or after the old wait where no end is told", async () => {
  for (const [tells, reducedMotion] of [[true], [true, "reduce"], [false]] as const) {
    await pages.open(scene({ manual: true }), { ...WIDE, reducedMotion }, async (page) => {
      await runClock(page, 2000);
      await hoverInPlace(day(page, "2027-03-17"));
      await watchBand(page, { snaps: false, tells });
      const before = (await watched(page)).row;
      await page.mouse.wheel(0, 40);
      await atRest(page);
      if (!tells) {
        const { row, sets } = await watched(page);
        expect({ whole: isWhole(row), sets }).toEqual({ whole: false, sets: 0 });
        await runClock(page, 800);
        expect(await watched(page)).toMatchObject({ row, sets: 0 });
        await runClock(page, 100);
        await atRest(page);
      }
      const { row, stops, sets } = await watched(page);
      expect({ tells, reducedMotion, row, sets }).toEqual({ tells, reducedMotion, row: before, sets: 1 });
      // With less motion it stands there as the browser stops, without a glide.
      expect({ reducedMotion, glides: stops.some((at) => !isWhole(at)) }).toEqual({ reducedMotion, glides: tells && !reducedMotion });
    });
  }
}, 30_000);

/** What someone does while the calendar brings the band to the nearest week, and the week that has to be the first one then. */
const meanwhile: [name: string, act: (page: Page) => Promise<unknown>, week?: string][] = [
  ["the wheel goes on", (page) => page.mouse.wheel(0, 360)],
  ["Today", (page) => page.locator(".k2-tcal-today").click(), "2027-03-01"],
  ["the next page", (page) => page.locator(".k2-tcal-arrow").last().click(), "2027-05-31"],
  ["a click on a day", (page) => page.mouse.click(300, 400), "2027-04-26"],
  ["a drag over days", (page) => drag(page, { x: 300, y: 400 }, { x: 700, y: 400 }), "2027-04-26"],
];
test("what someone does while the band goes to the nearest week counts", async () => {
  for (const [name, act, week] of meanwhile) {
    await pages.open(scene({ step: "month", date: "2027-03-10", events: [], edits: "apply" }), WIDE, async (page) => {
      await page.evaluate(() => window.calendarPage.setPlace({ step: "month", date: "2027-05-12" }));
      await rested(page);
      expect((await top(page)).week).toBe("2027-04-26");
      await page.mouse.move(300, 400);
      await watchBand(page, { snaps: false });
      await page.mouse.wheel(0, 50);
      await waitInPage(page, "the calendar to move the band", () => (window as unknown as { seen: { sets: number } }).seen.sets > 0);
      const before = (await watched(page)).row;
      const pressed = await under(page, { x: 300, y: 400 });
      await act(page);
      await rested(page);
      if (week) expect({ name, week: (await top(page)).week }).toEqual({ name, week });
      else expect({ name, further: (await watched(page)).row - before > 2 }).toEqual({ name, further: true });
      if (name === "a click on a day")
        expect(await page.locator("[data-day][aria-selected='true']").getAttribute("data-day")).toBe(pressed!);
      if (name === "a drag over days") expect((await newWindow(page))?.typing).toBe(true);
    });
  }
}, 60_000);

test("quick clicks all count, Today comes back, and there is no end in either direction", async () => {
  await pages.open(scene({ step: "4weeks" }), WIDE, async (page) => {
    const next = page.locator(".k2-tcal-arrow").last();
    const back = page.locator(".k2-tcal-arrow").first();
    for (let at = 0; at < 3; at++) await next.click();
    await rested(page);
    expect(await top(page)).toEqual({ week: "2027-05-31", off: 0, weeks: 4 });
    // far beyond the rows there are, in both directions
    for (const [button, count] of [
      [next, 90],
      [back, 180],
    ] as const) {
      await button.evaluate((element: HTMLElement, times) => {
        for (let at = 0; at < times; at++) element.click();
      }, count);
      await rested(page);
      expect((await top(page)).off).toBe(0);
    }
    expect(await top(page)).toEqual({ week: keyOfDay(dayOfKey("2027-05-31") - 90 * 28), off: 0, weeks: 4 });
    await page.locator(".k2-tcal-today").click();
    await rested(page);
    expect(await day(page, "2027-03-10").getAttribute("aria-current")).toBe("date");
    expect((await top(page)).week).toBe("2027-03-08");
  });
}, 30_000);

test("Today counts when a zoom follows at once, also where there is no closer step", async () => {
  for (const [from, to] of [
    ["2weeks", "2weeks"],
    ["4weeks", "3weeks"],
  ] as const) {
    await pages.open(scene({ step: from, date: "2027-04-14", steps: ["2weeks", "3weeks", "4weeks", "month"] }), WIDE, async (page) => {
      await rested(page);
      // Both in one task, so the glide has not gone anywhere yet, however fast the machine is.
      const seen = await page.evaluate(() => {
        const band = document.querySelector<HTMLElement>(".k2-tcal-band")!;
        const { left, top } = band.getBoundingClientRect();
        document.querySelector<HTMLElement>(".k2-tcal-today")!.click();
        const [clientX, clientY] = [left + 300, top + 20];
        const notch = { ctrlKey: true, deltaY: -120, clientX, clientY, bubbles: true, cancelable: true };
        document.elementFromPoint(clientX, clientY)!.dispatchEvent(new WheelEvent("wheel", notch));
        const day = document.elementsFromPoint(clientX, clientY).map((element) => element.closest<HTMLElement>(".k2-tcal-week"));
        return day.find(Boolean)?.dataset.week;
      });
      expect(seen).toBe("2027-03-08");
      await rested(page);
      expect(await top(page)).toMatchObject({ week: "2027-03-08", off: 0 });
      expect(await step(page)).toBe(to);
    });
    // The same with a real hand and wheel, which may break the browser's glide off in the middle.
    await pages.open(scene({ step: from, date: "2027-04-14", steps: ["2weeks", "3weeks", "4weeks", "month"] }), WIDE, async (page) => {
      await rested(page);
      const box = (await page.locator(".k2-tcal-band").boundingBox())!;
      await page.locator(".k2-tcal-today").click();
      await page.mouse.move(box.x + 300, box.y + 20);
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, -120);
      await page.keyboard.up("Control");
      await rested(page);
      expect(await top(page)).toMatchObject({ week: "2027-03-08", off: 0 });
      expect(await step(page)).toBe(to);
    });
  }
}, 30_000);

/** Two fingers on a trackpad that go apart or together, in steps of one frame. */
const pinch = (page: Page, at: { x: number; y: number }, factor: number, steps = 10) =>
  page.evaluate(
    async ({ at, factor, steps }) => {
      for (let step = 0; step < steps; step++) {
        document.elementFromPoint(at.x, at.y)!.dispatchEvent(
          new WheelEvent("wheel", {
            ctrlKey: true,
            deltaY: (-75 * Math.log(factor)) / steps,
            clientX: at.x,
            clientY: at.y,
            bubbles: true,
            cancelable: true,
          }),
        );
        await new Promise(requestAnimationFrame);
      }
    },
    { at, factor, steps },
  );
const under = (page: Page, at: { x: number; y: number }) =>
  page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-day]")?.dataset.day, at);

test("zooming keeps the day below the pointer and rests on a step, with fingers, the wheel and the keys", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const box = (await day(page, "2027-03-17").boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height * 0.7 };
    await page.mouse.move(at.x, at.y);
    await settled(page);
    await pinch(page, at, 1.45);
    // settled: the day has to stay under the fingers while the rows still glide
    expect(await under(page, at)).toBe("2027-03-17");
    await rested(page);
    expect(await step(page)).toBe("4weeks");
    expect(await under(page, at)).toBe("2027-03-17");
    expect((await top(page)).off).toBe(0);
    // a small pull is meant and goes one step on
    await pinch(page, at, 1.12, 4);
    await rested(page);
    expect(await step(page)).toBe("3weeks");
    expect(await under(page, at)).toBe("2027-03-17");
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -120);
    await page.keyboard.up("Control");
    await rested(page);
    expect(await step(page)).toBe("2weeks");
    expect(await under(page, at)).toBe("2027-03-17");
    await day(page, "2027-03-17").focus();
    await page.keyboard.press("-");
    await rested(page);
    await page.keyboard.press("-");
    await rested(page);
    expect(await step(page)).toBe("4weeks");
    expect(await under(page, at)).toBe("2027-03-17");
    await page.keyboard.press("3");
    await rested(page);
    expect(await step(page)).toBe("month");
    const steps = await page.evaluate(() => window.calendarPage.places.map(([place, history]) => [place.step, history]));
    expect(steps.filter(([, history]) => history === "push").map(([name]) => name)).toEqual([
      "4weeks",
      "3weeks",
      "2weeks",
      "3weeks",
      "4weeks",
      "month",
    ]);
  });
}, 30_000);

test("+ and - go to the chosen day while the pointer rests on the title, a button or the names of the days", async () => {
  for (const [name, x, y] of [
    ["the title", 60, 28],
    ["an arrow", 900, 28],
    ["the names of the days", 500, 70],
  ] as const) {
    await pages.open(scene(), WIDE, async (page) => {
      await day(page, "2027-03-30").locator(".k2-tcal-number").click();
      await page.mouse.move(x, y);
      // settled: the head does not move
      expect(await page.evaluate(([x, y]) => !document.elementFromPoint(x, y)?.closest(".k2-tcal-band"), [x, y] as const)).toBe(true);
      const seen: unknown[] = [];
      for (const key of ["+", "+", "+", "-", "-", "-"]) {
        await page.keyboard.press(key);
        await rested(page);
        seen.push([await step(page), (await top(page)).week, await focused(page)]);
      }
      expect({ name, seen }).toEqual({
        name,
        seen: [
          ["4weeks", "2027-03-15", "2027-03-30"],
          ["3weeks", "2027-03-22", "2027-03-30"],
          ["2weeks", "2027-03-29", "2027-03-30"],
          ["3weeks", expect.any(String), "2027-03-30"],
          ["4weeks", expect.any(String), "2027-03-30"],
          ["month", "2027-03-01", "2027-03-30"],
        ],
      });
    });
  }
}, 60_000);

test("the slider offers only what can be drawn, and dragging it stretches the band until it rests on a step", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const offered = await page.locator(".k2-tcal-step").evaluateAll((steps) => steps.map((step) => (step as HTMLElement).dataset.step));
    expect(offered).toEqual(["day", "week", "2weeks", "3weeks", "4weeks", "month"]);
    expect(await page.locator(".k2-tcal-list-button").count()).toBe(0);
    const month = (await page.locator('.k2-tcal-step[data-step="month"]').boundingBox())!;
    const few = (await page.locator('.k2-tcal-step[data-step="2weeks"]').boundingBox())!;
    await page.mouse.move(month.x + month.width / 2, month.y + 10);
    await page.mouse.down();
    await page.mouse.move(few.x + few.width / 2, few.y + 10, { steps: 12 });
    await page.mouse.up();
    await rested(page);
    expect(await step(page)).toBe("2weeks");
    expect(await top(page)).toMatchObject({ off: 0, weeks: 2 });
  });
}, 20_000);

/** Counts the weeks in which something changed while `run` was going on, and the ones that came new. */
const work = async (page: Page, run: () => Promise<unknown>) => {
  await page.evaluate(() => {
    const seen = { changed: new Set<string>(), added: 0 };
    const watch = new MutationObserver((records) => {
      for (const { target, type, addedNodes } of records) {
        const week = (target instanceof Element ? target : target.parentElement)?.closest<HTMLElement>(".k2-tcal-week");
        // A day that becomes one of another month only changes its color.
        if (week && type === "childList") seen.changed.add(week.dataset.week!);
        else if (!week) for (const node of addedNodes) if (node instanceof HTMLElement && node.dataset.week) seen.added++;
      }
    });
    watch.observe(document.querySelector(".k2-tcal-band")!, { subtree: true, childList: true });
    Object.assign(window, { seen, watch });
  });
  await run();
  return page.evaluate(() => {
    const { seen } = window as unknown as { seen: { changed: Set<string>; added: number } };
    return { changed: seen.changed.size, added: seen.added };
  });
};

test("rolling and data that arrives again draw nothing that stands already", async () => {
  await pages.open(scene({ events: manyEvents(600) }), WIDE, async (page) => {
    await rested(page);
    await page.waitForTimeout(200);
    const next = page.locator(".k2-tcal-arrow").last();
    const start = dayOfKey((await top(page)).week!);
    const rolled = await work(page, async () => {
      await hoverInPlace(day(page, "2027-03-17"));
      // Steps of a mouse wheel: after a small one that stays alone, the browser goes back to the same week.
      await swing(page, 0, 240, 2);
      await rested(page);
    });
    expect(rolled.changed).toBe(0);
    // Each week that came into the picture, and two more in stock.
    const passed = (dayOfKey((await top(page)).week!) - start) / 7;
    expect(passed).toBeGreaterThan(0);
    expect(rolled.added).toBeLessThanOrEqual(passed + 2);
    const again = await work(page, async () => {
      await page.evaluate((events) => window.calendarPage.setEvents(events), manyEvents(600));
      await page.waitForTimeout(100);
    });
    expect(again).toEqual({ changed: 0, added: 0 });
    const one = await work(page, async () => {
      await page.evaluate(
        (events) => window.calendarPage.setEvents(events),
        manyEvents(600).map((event) => (event.id === "t330" ? { ...event, start: "2027-03-23T06:00", end: "2027-03-23T06:30" } : event)),
      );
      await page.waitForTimeout(100);
    });
    expect(one.changed).toBeLessThanOrEqual(2);
    await next.click();
    await rested(page);
  });
}, 30_000);

test("a click shows the small card: title, time, place and Open, and only Open opens", async () => {
  await pages.open(scene({ opens: true }), WIDE, async (page) => {
    await entry(page, "tour").click();
    const card = shownWindow(page);
    expect((await card.innerText()).split("\n").filter(Boolean)).toEqual([
      "Rundgang durch das Lager",
      "Sa, 13. März 2027, 09:30–10:15",
      "Lager 2",
      "Öffnen",
    ]);
    // the calendar's own look for its buttons leaves a button of the library alone
    await settled(page);
    const look = await card.getByRole("button", { name: "Öffnen" }).evaluate((button) => {
      const { paddingLeft, paddingRight, backgroundColor } = getComputedStyle(button);
      return [paddingLeft, paddingRight, backgroundColor !== "rgba(0, 0, 0, 0)"];
    });
    expect(look).toEqual(["12px", "12px", true]);
    expect(await focused(page)).toBe("Öffnen");
    expect(await page.evaluate(() => window.calendarPage.opened)).toEqual([]);
    // Escape gives the focus back to the entry, and Enter opens the card again
    await page.keyboard.press("Escape");
    expect(await card.count()).toBe(0);
    expect(await focused(page)).toBe("tour");
    await page.keyboard.press("Enter");
    expect(await focused(page)).toBe("Öffnen");
    await page.keyboard.press("Enter");
    expect(await card.count()).toBe(0);
    expect(await page.evaluate(() => window.calendarPage.opened)).toEqual(["tour"]);
    expect(await focused(page)).toBe("tour");
    // the click that closes a card counts for what lies below it
    await entry(page, "tour").click();
    await entry(page, "count").click();
    expect(await card.locator("h4").innerText()).toBe("Zählung im Lager");
    // rolling, another page and another step close it, but not a roll in the same moment
    await page.waitForTimeout(300);
    await hoverInPlace(day(page, "2027-03-24"));
    await swing(page, 0, 260, 10);
    expect(await card.count()).toBe(0);
    await rested(page);
    await entry(page, "fair").click();
    await page.locator(".k2-tcal-arrow").last().click();
    expect(await card.count()).toBe(0);
    await rested(page);
  });
}, 30_000);

/** Presses for `ms` on an entry that shows, chosen by `share`, and answers with the one that lay below the pointer then. */
const pressAnyEntry = async (page: Page, share: number, ms: number): Promise<string | undefined> => {
  const at = await page.evaluate((share) => {
    const band = document.querySelector(".k2-tcal-band")!.getBoundingClientRect();
    const boxes = [...document.querySelectorAll<HTMLElement>(".k2-tcal-band .k2-tcal-entry")]
      .map((element) => element.getBoundingClientRect())
      .filter((box) => box.top > band.top + 40 && box.bottom < band.bottom - 50 && box.height > 8);
    const box = boxes[Math.floor(share * boxes.length)];
    Object.assign(window, { pressed: undefined });
    window.addEventListener(
      "pointerdown",
      ({ target }) => Object.assign(window, { pressed: (target as Element).closest<HTMLElement>("[data-entry]")?.dataset.entry }),
      { capture: true, once: true },
    );
    return box && { x: box.left + Math.min(24, box.width / 2), y: box.top + box.height / 2 };
  }, share);
  if (!at) return undefined;
  await page.mouse.click(at.x, at.y, { delay: ms });
  return page.evaluate(() => (window as unknown as { pressed?: string }).pressed);
};
/** Twenty after the arrows, twenty after the wheel and twenty after a pinch, for each of the two steps. */
const CLICKS = 20;
for (const [name, how, seed] of [
  ["month", "the arrows", 7],
  ["month", "the wheel", 11],
  ["3weeks", "the arrows", 13],
  ["3weeks", "the wheel", 17],
  ["month", "a pinch", 19],
  ["3weeks", "a pinch", 23],
] as const) {
  test(`every click on an entry counts while the band still rolls: ${name}, after ${how}`, async () => {
    const events = Array.from({ length: 720 }, (_, at): TimeCalendarEvent => {
      const on = keyOfDay(dayOfKey("2026-12-14") + Math.floor(at / 4));
      const hour = String(8 + ((at * 5) % 9)).padStart(2, "0");
      const base = { id: `e${at}`, title: `Termin ${at}` };
      return at % 6
        ? { ...base, start: `${on}T${hour}:00`, end: `${on}T${hour}:45` }
        : { ...base, start: on, end: keyOfDay(dayOfKey(on) + 1) };
    });
    let state = seed;
    const random = () => {
      state = (state * 48271) % 2147483647;
      return state / 2147483647;
    };
    await pages.open(scene({ step: name, events }), WIDE, async (page) => {
      const card = shownWindow(page);
      const [back, next] = [page.locator(".k2-tcal-arrow").first(), page.locator(".k2-tcal-arrow").last()];
      const wheel = async (way: number) => {
        // beside the days, because the wheel over a small window is not for the band
        await page.mouse.move(20, 420);
        for (let at = 0; at < 4; at++) await page.mouse.wheel(0, way);
      };
      const lost: unknown[] = [];
      let clicks = 0;
      for (let round = 0; clicks < CLICKS && round < 4 * CLICKS; round++) {
        const on = round % 2 === 0;
        if (how === "the wheel") await wheel(on ? 46 : -46);
        else if (how === "a pinch") {
          // settled: the fingers take whatever lies below them, also while the last pinch still comes to rest
          await pinch(page, { x: 400, y: 420 }, on ? 1.25 : 1 / 1.25, 6);
        } else await (on ? next : back).click();
        const wait = Math.round(random() * 260);
        await page.waitForTimeout(wait);
        // Every second press lasts as long as a person's, while the picture goes on below the pointer.
        const hold = Math.floor(round / 2) % 2 ? 90 : 0;
        let id: string | undefined;
        for (let tries = 0; tries < 3 && !id; tries++) {
          // settled: the press has to come while the band still rolls
          id = await pressAnyEntry(page, random(), hold);
          // The entry had rolled on, and the press met free ground or "+n more".
          if (!id) await page.keyboard.press("Escape");
        }
        if (!id) continue;
        clicks++;
        // Now and then until everything stands, which takes the browser far longer than the roll itself.
        const waits = clicks % 10 === 0;
        if (waits) await rested(page);
        // A pinch comes to rest at its step only a moment after the fingers let go, and the card has to outlast that.
        else await page.waitForTimeout(how === "a pinch" ? 400 : 90);
        const shown = await card.locator("h4").allInnerTexts();
        if (shown.join() !== `Termin ${id.slice(1)}`) lost.push({ round, wait, hold, id, shown });
        if (waits) {
          // It has stood for a while, so the next movement closes it.
          await wheel(46);
          await rested(page);
          expect(await card.count()).toBe(0);
          // Both ways are not equally long, so it starts again from where it began.
          await page.locator(".k2-tcal-today").click();
          await rested(page);
        } else await page.keyboard.press("Escape");
      }
      expect({ clicks, lost }).toEqual({ clicks: CLICKS, lost: [] });
    });
  }, 90_000);
}

for (const how of ["the arrows", "the wheel", "a pinch"] as const) {
  test(`a card stays when the page hangs right after the click and shows the movement before it only then: ${how}`, async () => {
    for (const from of ["month", "3weeks"] as const) {
      await pages.open(scene({ step: from }), WIDE, async (page) => {
        await rested(page);
        // All in one task, so nothing of the movement shows before the click, however fast the machine is.
        await page.evaluate((how) => {
          const band = document.querySelector<HTMLElement>(".k2-tcal-band")!;
          const target = document.querySelector<HTMLElement>('.k2-tcal-area [data-entry="sketch"]')!;
          const { left: clientX, top: clientY } = target.getBoundingClientRect();
          const wheel = (deltaY: number, ctrlKey: boolean) =>
            new WheelEvent("wheel", { ctrlKey, deltaY, clientX, clientY, bubbles: true, cancelable: true });
          // The fingers go on while the page hangs. It hears of that afterwards, with the time at which it happened.
          const steps = [wheel(30, false), wheel(30, false)];
          const roll = () => {
            target.dispatchEvent(steps.shift()!);
            band.scrollTop += Number.parseFloat(band.style.gridAutoRows);
          };
          if (how === "the arrows") document.querySelectorAll<HTMLElement>(".k2-tcal-arrow")[1]!.click();
          else if (how === "the wheel") roll();
          else target.dispatchEvent(wheel(-20, true));
          target.click();
          const until = performance.now() + 400;
          while (performance.now() < until);
          if (how === "the wheel") roll();
        }, how);
        await rested(page);
        expect({ from, shown: await shownWindow(page).locator("h4").allInnerTexts() }).toEqual({ from, shown: ["Stand skizzieren"] });
        await page.mouse.move(20, 420);
        await page.mouse.wheel(0, 60);
        await rested(page);
        expect(await shownWindow(page).count()).toBe(0);
      });
    }
  }, 30_000);
}

test('a press on "+n more" lists the day it was pressed on, although the band rolls on before it is let go', async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const more = page.locator('[data-more="2027-03-09"]');
    const box = (await more.boundingBox())!;
    await page.mouse.move(box.x + 10, box.y + 10);
    await page.mouse.down();
    await page.mouse.wheel(0, 100);
    await page.waitForFunction(
      (top) => Math.abs(document.querySelector('[data-more="2027-03-09"]')!.getBoundingClientRect().top - top) > 20,
      box.y,
    );
    await page.mouse.up();
    await rested(page);
    expect(await shownWindow(page).locator("h4").innerText()).toContain("9. März");
  });
}, 20_000);

test("an entry is a link: Ctrl and the middle button are the browser's, and the application can leave the card out", async () => {
  const events = shopEvents().map((event) => ({ ...event, href: `#${event.id}` }));
  await pages.open(scene({ events, opens: true, card: false }), WIDE, async (page) => {
    expect(await entry(page, "fair").getAttribute("href")).toBe("#fair");
    await entry(page, "fair").click();
    expect(await page.evaluate(() => [window.calendarPage.opened, location.hash])).toEqual([["fair"], ""]);
    const free = await entry(page, "fair").evaluate((link) => {
      const sent = (type: string, more: MouseEventInit) => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...more });
        // asked behind the calendar, and the browser itself must not follow it here
        let left = false;
        window.addEventListener(
          type,
          () => {
            left = !event.defaultPrevented;
            event.preventDefault();
          },
          { once: true },
        );
        link.dispatchEvent(event);
        return left;
      };
      return [sent("click", { ctrlKey: true }), sent("click", { metaKey: true }), sent("auxclick", { button: 1 })];
    });
    expect(free).toEqual([true, true, true]);
    expect(await page.evaluate(() => window.calendarPage.opened)).toEqual(["fair"]);
  });
  // without a way of its own the page's address is followed
  await pages.open(scene({ events }), WIDE, async (page) => {
    await entry(page, "fair").click();
    await shownWindow(page).getByRole("link", { name: "Öffnen" }).click();
    expect(await page.evaluate(() => location.hash)).toBe("#fair");
  });
}, 30_000);

test("a click counts when new data arrives between pressing and letting go", async () => {
  const later = shopEvents().map((event) => (event.id === "costs" ? { ...event, title: "Kalkulation neu" } : event));
  const moved = later.map((event) => (event.id === "costs" ? { ...event, start: "2027-03-18T09:30", end: "2027-03-18T11:00" } : event));
  await pages.open(scene({ opens: true }), WIDE, async (page) => {
    for (const [events, name] of [
      [later, "Kalkulation neu"],
      [moved, "Kalkulation neu"],
    ] as const) {
      await pressAcrossRebuild(page, entry(page, "costs"), () => page.evaluate((next) => window.calendarPage.setEvents(next), events));
      expect(await shownWindow(page).locator("h4").innerText()).toBe(name);
      await page.keyboard.press("Escape");
    }
    // the focus stays with the entry when it moves
    await entry(page, "costs").focus();
    await page.evaluate((next) => window.calendarPage.setEvents(next), shopEvents());
    expect(await focused(page)).toBe("costs");
  });
}, 20_000);

test('"+n more" lists the whole day, and says inside when the rest loads or does not', async () => {
  const full = manyEvents(75 * 9);
  const key = "2027-03-10";
  const kept = full.filter((event) => !String(event.start).startsWith(key) || Number(event.id.slice(1)) % 9 < 2);
  const all = full.filter((event) => String(event.start).startsWith(key));
  await pages.open(scene({ events: kept, omitted: { [key]: 7 }, opens: true }), WIDE, async (page) => {
    const more = day(page, key).locator(".k2-tcal-more");
    const shown = await day(page, key).locator(".k2-tcal-entry").count();
    expect(await more.innerText()).toBe(`+${9 - shown} weitere`);
    await more.click();
    const list = shownWindow(page);
    expect(await list.locator("[data-entry]").count()).toBe(2);
    expect(await list.getByRole("status").innerText()).toBe("lädt …");
    await page.evaluate(() => window.calendarPage.days[0]!.refuse());
    await list.getByRole("alert").waitFor();
    // The button goes away while it loads, and the focus stays in the list: on its first entry.
    await list.getByRole("button", { name: "Erneut" }).focus();
    await page.keyboard.press("Enter");
    const first = await list.locator("[data-entry]").first().getAttribute("data-entry");
    expect([await list.getByRole("status").count(), await focused(page)]).toEqual([1, first!]);
    await page.evaluate((events) => window.calendarPage.days[1]!.answer(events), all);
    await page.waitForFunction(() => document.querySelectorAll(".k2-tcal-window [data-entry]").length === 9);
    expect(await focused(page)).toBe(first!);
    expect(await list.locator('[role="status"], [role="alert"]').count()).toBe(0);
    // the arrows go through the list, and an entry shows its card where the list was
    await list.locator("[data-entry]").first().focus();
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowUp");
    const last = await focused(page);
    await page.keyboard.press("Enter");
    expect(await list.getAttribute("data-kind")).toBe("card");
    expect(await list.locator("h4").innerText()).toBe(`Termin ${last.slice(1)}`);
    await page.keyboard.press("Escape");
    expect(await more.evaluate((button) => button === document.activeElement)).toBe(true);
    await more.click();
    await page.keyboard.press("Escape");
    // closing the list gives the request up
    expect(await page.evaluate(() => window.calendarPage.days.map(({ date, aborted }) => [date, aborted()]))).toEqual([
      [key, true],
      [key, true],
      [key, true],
    ]);
  });
}, 30_000);

for (const name of ["deleted", "moved away", "moved here", "renamed"] as const) {
  test(`the open list of a day follows an event, also when the rest of the day was loaded: ${name}`, async () => {
    const key = "2027-03-10";
    const costs = shopEvents().find(({ id }) => id === "costs")!;
    const others = shopEvents().filter(({ id }) => id !== "costs");
    // so many early on the day that not all of them fit
    const crowd = Array.from({ length: 9 }, (_, at) => ({
      id: `c${at}`,
      title: `Früh ${at}`,
      start: `${key}T0${at}:00`,
      end: `${key}T0${at}:30`,
    }));
    const away = { ...costs, start: "2027-03-18T09:30", end: "2027-03-18T11:00" };
    const words = "Kalkulation für den Herbst";
    // what the calendar gets while the list is open, and the titles of the event in the list before and after that
    const { before, after, titles } = {
      deleted: { before: costs, after: [], titles: [[words], []] },
      "moved away": { before: costs, after: [away], titles: [[words], []] },
      "moved here": { before: away, after: [costs], titles: [[], [words]] },
      renamed: { before: costs, after: [{ ...costs, title: "Kalkulation neu" }], titles: [[words], ["Kalkulation neu"]] },
    }[name];
    for (const step of ["month", "3weeks"] as const) {
      for (const loaded of [false, true]) {
        const kept = [...others, ...(loaded ? crowd.slice(0, 3) : crowd)];
        const omitted = loaded ? { [key]: 6 } : undefined;
        await pages.open(scene({ step, events: [...kept, before], omitted, opens: true }), WIDE, async (page) => {
          const list = shownWindow(page);
          const rows = () => list.locator("[data-entry]").evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.entry!));
          const titled = () => list.locator('[data-entry="costs"] .k2-tcal-title').allInnerTexts();
          await day(page, key).locator(".k2-tcal-more").click();
          if (loaded) {
            // the whole day, as the server knows it
            const whole = [...others, ...crowd, before].filter(({ start }) => String(start).startsWith(key));
            await page.waitForFunction(() => window.calendarPage.days.length === 1);
            await page.evaluate((events) => window.calendarPage.days[0]!.answer(events), whole);
            await list.locator('[data-entry="c8"]').waitFor();
          }
          const was = await rows();
          expect({ step, loaded, titles: await titled() }).toEqual({ step, loaded, titles: titles[0]! });
          const focus = was.includes("costs") ? "costs" : "c8";
          await list.locator(`[data-entry="${focus}"]`).focus();
          await page.evaluate((events) => window.calendarPage.setEvents(events), [...kept, ...after]);
          await settled(page);
          expect({ step, loaded, titles: await titled() }).toEqual({ step, loaded, titles: titles[1]! });
          // everything else stays, and a focused row that goes gives the focus to the next one
          const rest = (ids: string[]) => ids.filter((id) => id !== "costs");
          expect({ step, loaded, rest: rest(await rows()) }).toEqual({ step, loaded, rest: rest(was) });
          const next = titles[1]!.length > 0 ? focus : was[was.indexOf("costs") + 1]!;
          expect({ step, loaded, focus: await focused(page) }).toEqual({ step, loaded, focus: next });
          await page.keyboard.press("Escape");
          expect({ step, loaded, open: await list.count() }).toEqual({ step, loaded, open: 0 });
        });
      }
    }
  }, 30_000);
}

test("the open list asks for its day again when the number of omitted events changes", async () => {
  const key = "2027-03-10";
  const known = shopEvents();
  const extra = ["a", "b", "c"].map((id, at) => ({ id, title: `Weiterer ${id}`, kind: "task" as const, start: `${key}T1${at + 1}:00` }));
  const start = { events: known, omitted: { [key]: 3 }, checks: true, opens: true };
  const whole = known.filter(({ start }) => String(start).startsWith(key));
  await pages.open(scene(start), WIDE, async (page) => {
    const list = shownWindow(page);
    const shown = (id: string) => list.locator(`[data-entry="${id}"]`).count();
    const answer = async (call: number, events: TimeCalendarEvent[]) => {
      await page.waitForFunction((call) => window.calendarPage.days.length > call, call);
      await page.evaluate(([call, events]) => window.calendarPage.days[call]!.answer(events), [call, events] as const);
      await settled(page);
    };
    const give = (omitted: Record<string, number> | undefined, events?: TimeCalendarEvent[]) =>
      page.evaluate(
        ([omitted, events]) => {
          if (events) window.calendarPage.setEvents(events);
          window.calendarPage.setOmitted(omitted ?? undefined);
        },
        [omitted ?? null, events] as const,
      );
    await day(page, key).locator(".k2-tcal-more").click();
    await answer(0, [...whole, ...extra]);
    expect([await shown("a"), await shown("b"), await shown("c")]).toEqual([1, 1, 1]);
    // One of the rest is checked off, and then someone deletes it.
    await list.locator('[data-check="b"]').click();
    await page.evaluate(() => window.calendarPage.checks[0]!.answer());
    await settled(page);
    expect(await list.locator('[data-entry="b"][data-done]').count()).toBe(1);
    await list.locator('[data-entry="b"]').focus();
    await give({ [key]: 2 });
    await list.getByRole("status").waitFor();
    // what stood there stays until the answer comes
    expect([await shown("a"), await shown("costs"), await focused(page)]).toEqual([1, 1, "b"]);
    await answer(1, [...whole, extra[0]!, extra[2]!]);
    expect([await shown("a"), await shown("b"), await shown("c"), await focused(page)]).toEqual([1, 0, 1, "c"]);
    // The application counts one of its own events to the rest: it is gone until the answer has it.
    const fewer = known.filter(({ id }) => id !== "costs");
    await give({ [key]: 3 }, fewer);
    await answer(2, [...whole, extra[0]!, extra[2]!]);
    expect([await shown("costs"), await shown("a"), await shown("c")]).toEqual([1, 1, 1]);
    // A ring that is refused takes nothing away.
    await list.locator('[data-check="a"]').click();
    await page.evaluate(() => window.calendarPage.checks[1]!.answer(false));
    await settled(page);
    expect([await shown("a"), await list.locator('[data-entry="a"][data-done]').count()]).toEqual([1, 0]);
    // Nothing is left out any more, so the calendar knows the whole day and asks for nothing.
    await give(undefined, [...known, extra[0]!]);
    await settled(page);
    expect([await shown("costs"), await shown("a"), await shown("c")]).toEqual([1, 1, 0]);
    expect(await page.evaluate(() => window.calendarPage.days.length)).toBe(3);
    expect(await list.locator('[role="status"], [role="alert"]').count()).toBe(0);
    // Once something is left out again, the old answer does not come back.
    await give({ [key]: 1 }, [...known, extra[0]!]);
    await list.getByRole("status").waitFor();
    expect([await shown("costs"), await shown("a"), await shown("c")]).toEqual([1, 1, 0]);
    await answer(3, [...whole, extra[0]!, extra[2]!]);
    expect([await shown("costs"), await shown("a"), await shown("c")]).toEqual([1, 1, 1]);
  });
}, 30_000);

test("the open list asks for its day again when an event is only left out now, also with the same number of omitted events", async () => {
  const key = "2027-03-10";
  const costs = shopEvents().find(({ id }) => id === "costs")!;
  const others = shopEvents().filter(({ id }) => id !== "costs");
  const crowd = Array.from({ length: 9 }, (_, at) => ({
    id: `c${at}`,
    title: `Früh ${at}`,
    start: `${key}T0${at}:00`,
    end: `${key}T0${at}:30`,
  }));
  const kept = [...others, ...crowd.slice(0, 3)];
  // The event is late on the day now and one of the omitted ones, and "Früh 3" is there instead.
  const late = { ...costs, start: `${key}T20:00`, end: `${key}T21:00` };
  const cut = [...kept, crowd[3]!];
  // the whole day as the server knows it, with the bar that began the day before
  const wholeWith = (event: TimeCalendarEvent) =>
    [...others, ...crowd, event].filter(({ id, start }) => id === "offers" || String(start).startsWith(key));
  for (const step of ["month", "3weeks"] as const) {
    for (const when of ["loaded", "loading", "moved away before"] as const) {
      await pages.open(scene({ step, events: [...kept, costs], omitted: { [key]: 6 }, opens: true }), WIDE, async (page) => {
        const at = { step, when };
        const list = shownWindow(page);
        const row = list.locator('[data-entry="costs"]');
        const calls = () => page.evaluate(() => window.calendarPage.days.map(({ aborted }) => aborted()));
        const give = async (events: TimeCalendarEvent[]) => {
          await page.evaluate((events) => window.calendarPage.setEvents(events), events);
          await settled(page);
        };
        const answer = async (call: number, event: TimeCalendarEvent) => {
          await page.waitForFunction((call) => window.calendarPage.days.length > call, call);
          await page.evaluate(([call, events]) => window.calendarPage.days[call]!.answer(events), [call, wholeWith(event)] as const);
          await settled(page);
        };
        await day(page, key).locator(".k2-tcal-more").click();
        if (when === "loading") await page.waitForFunction(() => window.calendarPage.days.length === 1);
        else await answer(0, costs);
        if (when === "moved away before") await give([...kept, { ...costs, start: "2027-03-18T09:30", end: "2027-03-18T11:00" }]);
        await give(cut);
        // nobody knows yet whether it is deleted, and the list says that it asks
        expect({ ...at, rows: await row.count(), status: await list.getByRole("status").count() }).toEqual({ ...at, rows: 0, status: 1 });
        // each change of the day asks again and gives up the request before: moving away is one, and leaving out is one
        const last = when === "moved away before" ? 2 : 1;
        expect({ ...at, calls: await calls() }).toEqual({ ...at, calls: [...Array.from({ length: last }, () => true), false] });
        // what the first call still says is too old
        if (when === "loading") await answer(0, costs);
        expect({ ...at, rows: await row.count() }).toEqual({ ...at, rows: 0 });
        await page.evaluate((last) => window.calendarPage.days[last]!.refuse(), last);
        await list.getByRole("alert").waitFor();
        await list.getByRole("button", { name: "Erneut" }).click();
        await answer(last + 1, late);
        const words = (await row.innerText()).replace(/\s+/g, " ");
        expect({ ...at, words }).toEqual({ ...at, words: "20:00 Kalkulation für den Herbst" });
        const ids = await list.locator("[data-entry]").evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.entry!));
        expect({ ...at, ids: ids.toSorted() }).toEqual({
          ...at,
          ids: wholeWith(late)
            .map(({ id }) => id)
            .toSorted(),
        });
        expect({ ...at, notes: await list.locator('[role="status"], [role="alert"]').count() }).toEqual({ ...at, notes: 0 });
      });
    }
  }
}, 40_000);

/** A day with more than it shows: three early events of nine, and what the server says about all of it. */
const cutDay = (() => {
  const key = "2027-03-10";
  const known = shopEvents().filter(({ id }) => id !== "costs");
  const crowd = Array.from({ length: 9 }, (_, at) => ({
    id: `c${at}`,
    title: `Früh ${at}`,
    start: `${key}T0${at}:00`,
    end: `${key}T0${at}:30`,
  }));
  return {
    key,
    kept: [...known, ...crowd.slice(0, 3)],
    wholeWith: (event: TimeCalendarEvent) =>
      [...known, ...crowd, event].filter(({ id, start }) => id === "offers" || String(start).startsWith(key)),
  };
})();
/** Answers a request of the open list, which can take a moment to come. */
const answerDay = async (page: Page, call: number, events: TimeCalendarEvent[]) => {
  await page.waitForFunction((call) => window.calendarPage.days.length > call, call);
  await page.evaluate(([call, events]) => window.calendarPage.days[call]!.answer(events), [call, events] as const);
  await settled(page);
};

test("the open list shows an event that is left out while the first request is on its way, wherever it stood before", async () => {
  const { key, kept, wholeWith } = cutDay;
  const costs = shopEvents().find(({ id }) => id === "costs")!;
  const away = { ...costs, start: "2027-03-18T09:30", end: "2027-03-18T11:00" };
  const late = { ...costs, start: `${key}T20:00`, end: `${key}T21:00` };
  for (const step of ["month", "3weeks"] as const) {
    for (const [name, before, between] of [
      ["on this day", costs, []],
      ["moved to another day first", costs, [away]],
      ["on another day", away, []],
      ["on another day, and here for a moment", away, [costs]],
    ] as const) {
      await pages.open(scene({ step, events: [...kept, before], omitted: { [key]: 25 }, opens: true }), WIDE, async (page) => {
        const list = shownWindow(page);
        await day(page, key).locator(".k2-tcal-more").click();
        await page.waitForFunction(() => window.calendarPage.days.length === 1);
        for (const events of [...between.map((event) => [...kept, event]), kept]) {
          await page.evaluate((events) => window.calendarPage.setEvents(events), events);
          await settled(page);
        }
        const calls = await page.evaluate(() => window.calendarPage.days.map(({ aborted }) => aborted()));
        const at = { step, name };
        // only the request after the last change counts, and the list says that it waits for it
        expect({ ...at, open: calls.filter((aborted) => !aborted).length, last: calls.at(-1) }).toEqual({ ...at, open: 1, last: false });
        expect({ ...at, status: await list.getByRole("status").count() }).toEqual({ ...at, status: 1 });
        await answerDay(page, calls.length - 1, wholeWith(late));
        const words = (await list.locator('[data-entry="costs"]').allInnerTexts()).map((text) => text.replace(/\s+/g, " "));
        expect({ ...at, words }).toEqual({ ...at, words: ["20:00 Kalkulation für den Herbst"] });
        expect({ ...at, status: await list.getByRole("status").count() }).toEqual({ ...at, status: 0 });
      });
    }
  }
}, 40_000);

test("a ring in the open list stands until an answer that was asked for after it was saved, and then the answer counts", async () => {
  const { key, kept, wholeWith } = cutDay;
  const task = (more: Partial<TimeCalendarEvent> = {}): TimeCalendarEvent => ({
    id: "task",
    title: "Rest",
    kind: "task",
    start: `${key}T20:00`,
    ...more,
  });
  for (const step of ["month", "3weeks"] as const) {
    const open = (events: TimeCalendarEvent[], run: (page: Page, seen: () => Promise<unknown>) => Promise<void>) =>
      pages.open(scene({ step, events, omitted: { [key]: 6 }, checks: true, opens: true }), WIDE, async (page) => {
        await day(page, key).locator(".k2-tcal-more").click();
        await run(page, () =>
          shownWindow(page)
            .locator('[data-entry="task"]')
            .evaluateAll((rows) =>
              rows.map((row) => `${(row as HTMLElement).innerText.replace(/\s+/g, " ")} ${row.nextElementSibling!.ariaChecked}`),
            ),
        );
      });
    const ring = (page: Page) => shownWindow(page).locator('[data-check="task"]').click();
    const save = async (page: Page) => {
      await page.evaluate(() => window.calendarPage.checks[0]!.answer());
      await settled(page);
    };
    // The calendar has the task, and it is left out while its ring is being saved. The answer is older than the ring.
    await open([...kept, task()], async (page, seen) => {
      await answerDay(page, 0, wholeWith(task()));
      await ring(page);
      expect(await seen()).toEqual(["20:00 Rest true"]);
      await page.evaluate((events) => window.calendarPage.setEvents(events), kept);
      await answerDay(page, 1, wholeWith(task()));
      expect(await seen()).toEqual(["20:00 Rest true"]);
      await save(page);
      expect(await seen()).toEqual(["20:00 Rest true"]);
      // and it never stands in the picture, which leaves it out
      expect(await page.locator('.k2-tcal-area [data-entry="task"]').count()).toBe(0);
    });
    // The same when it is saved before that answer comes.
    await open([...kept, task()], async (page, seen) => {
      await answerDay(page, 0, wholeWith(task()));
      await ring(page);
      await page.evaluate((events) => window.calendarPage.setEvents(events), kept);
      await page.waitForFunction(() => window.calendarPage.days.length === 2);
      await save(page);
      await answerDay(page, 1, wholeWith(task()));
      expect(await seen()).toEqual(["20:00 Rest true"]);
    });
    // Only the list has it. What someone else does after that shows with the next answer.
    for (const [next, words] of [
      [task({ title: "Neuer Name", start: `${key}T21:30`, done: true }), "21:30 Neuer Name true"],
      [task(), "20:00 Rest false"],
    ] as const) {
      await open(kept, async (page, seen) => {
        await answerDay(page, 0, wholeWith(task()));
        await ring(page);
        await save(page);
        expect(await seen()).toEqual(["20:00 Rest true"]);
        expect(await page.locator('.k2-tcal-area [data-entry="task"]').count()).toBe(0);
        await page.evaluate((key) => window.calendarPage.setOmitted({ [key]: 7 }), key);
        expect(await seen()).toEqual(["20:00 Rest true"]);
        await answerDay(page, 1, wholeWith(next));
        expect({ step, seen: await seen() }).toEqual({ step, seen: [words] });
      });
    }
    // The calendar still has the old state of it, and the answer knows that someone took the ring back.
    await open([...kept, task()], async (page, seen) => {
      await answerDay(page, 0, wholeWith(task()));
      await ring(page);
      await save(page);
      await page.evaluate((events) => window.calendarPage.setEvents(events), [...kept, task({ title: "Rest, neu" })]);
      expect(await seen()).toEqual(["20:00 Rest, neu true"]);
      await answerDay(page, 1, wholeWith(task({ title: "Rest, neu" })));
      expect(await seen()).toEqual(["20:00 Rest, neu false"]);
    });
  }
}, 40_000);

test("the card of a task that only the list of its day has stays open when its ring is saved or refused", async () => {
  const { key, kept, wholeWith } = cutDay;
  const task: TimeCalendarEvent = { id: "task", title: "Rest", kind: "task", start: `${key}T20:00` };
  for (const step of ["month", "3weeks"] as const) {
    for (const saved of [true, false]) {
      await pages.open(scene({ step, events: kept, omitted: { [key]: 6 }, checks: true, opens: true }), WIDE, async (page) => {
        const shown = shownWindow(page);
        await day(page, key).locator(".k2-tcal-more").click();
        await answerDay(page, 0, wholeWith(task));
        await shown.locator('[data-check="task"]').click();
        await shown.locator('[data-entry="task"]').click();
        await page.evaluate((saved) => window.calendarPage.checks[0]!.answer(saved ? undefined : false), saved);
        await settled(page);
        expect({ step, saved, kind: await shown.getAttribute("data-kind"), title: await shown.locator("h4").innerText() }).toEqual({
          step,
          saved,
          kind: "card",
          title: "Rest",
        });
      });
    }
  }
}, 20_000);

/**
 * Many people change a day while its list is open. The server knows the truth, the application hears of it in pieces, and
 * answers come late, in any order or not at all. Runs in the page.
 */
const changeAtRandom = async ({ seed, rounds, key }: { seed: number; rounds: number; key: string }) => {
  const page = window.calendarPage;
  let state = seed;
  const next = (most: number) => {
    state = (state * 48271) % 2147483647;
    return state % most;
  };
  const pick = <T>(all: readonly T[]) => all[next(all.length)]!;
  // Lets everything run that waits, without the time that browsers add to a timer.
  const channel = new MessageChannel();
  const tick = () =>
    new Promise((done) => {
      channel.port1.onmessage = done;
      channel.port2.postMessage(0);
    });
  const pad = (value: number) => String(value).padStart(2, "0");
  const any = (day = key) => `${day}T${pad(1 + next(22))}:${pad(next(60))}`;

  type Event = { id: string; title: string; kind: "task"; start: string; done: boolean };
  // It is always there, and always one that the application has.
  const mark: Event = { id: "mark", title: "Stand 0", kind: "task", start: `${key}T00:00`, done: false };
  const server = new Map<string, Event>([[mark.id, mark]]);
  let ids = 0;
  const add = (start: string) => {
    const id = `t${++ids}`;
    server.set(id, { id, title: `Aufgabe ${ids}`, kind: "task", start, done: false });
  };
  for (let at = 0; at < 9; at++) add(any());
  for (let at = 0; at < 4; at++) add(any("2027-03-18"));
  const isHere = ({ start }: Event) => start.startsWith(key);
  const others = () => [...server.values()].filter(({ id }) => id !== "mark");
  const truth = () => [...server.values()].filter(isHere).map((event) => ({ ...event }));

  /* What the application says: some events of the day are left out and counted, and some of another day are not loaded. */
  let left = new Set<string>();
  let told = "";
  let changed = false;
  const count = { asks: 0, answers: 0, late: 0, rings: 0, marks: 0 };
  const push = async (end = false) => {
    if (next(3) === 0) left = new Set(others().flatMap(({ id }) => (next(2) ? [id] : [])));
    // The list behind "+n more" is only there while something is left out.
    if (end && !others().some((event) => isHere(event) && left.has(event.id))) left.add(others().find(isHere)!.id);
    const say = () => {
      const events = [...server.values()].filter(({ id }) => !left.has(id)).map((event) => ({ ...event }));
      const omitted = others().filter((event) => isHere(event) && left.has(event.id)).length;
      return { events, omitted, text: JSON.stringify([omitted, events.map(({ id }) => id).sort(), events.filter(isHere)]) };
    };
    // Only the rest changed, and as many are left out as before. Nobody can see that, so something else changes with it.
    if (changed && say().text === told) {
      count.marks++;
      mark.title = `Stand ${count.marks}`;
    }
    const { events, omitted, text } = say();
    told = text;
    changed = false;
    const both = [() => page.setEvents(events), () => page.setOmitted(omitted ? { [key]: omitted } : undefined)];
    if (next(2)) both.reverse();
    both[0]!();
    if (next(2)) await see();
    both[1]!();
    await see();
  };

  /* The requests of the list, each with the day as it was when it was asked for. */
  const asked: { events: Event[]; done: boolean }[] = [];
  const see = async () => {
    await tick();
    while (asked.length < page.days.length) asked.push({ events: truth(), done: false });
  };
  const answer = (at: number, events: Event[]) => {
    if (page.days[at]!.aborted()) count.late++;
    asked[at]!.done = true;
    count.answers++;
    page.days[at]!.answer(events);
  };

  /* Rings on their way. For one task they arrive in their order. */
  const rings: { id: string; done: boolean; at: number }[] = [];
  const settle = (ring: (typeof rings)[number], stands: boolean) => {
    rings.splice(rings.indexOf(ring), 1);
    const event = server.get(ring.id);
    if (stands && event) event.done = ring.done;
    page.checks[ring.at]!.answer(stands ? undefined : false);
  };
  const list = () => document.querySelector<HTMLElement>('.k2-tcal-window[data-kind="day"]');
  const rows = () =>
    [...list()!.querySelectorAll<HTMLElement>("[data-entry]")].map((row) => ({
      id: row.dataset.entry!,
      words: [".k2-tcal-time", ".k2-tcal-title"].map((part) => row.querySelector(part)!.textContent!.trim()).join(" "),
      done: row.hasAttribute("data-done"),
    }));

  const deeds: (() => unknown)[] = [
    // someone else changes something
    () => {
      changed = true;
      pick(others()).start = next(2) ? any() : any("2027-03-18");
    },
    () => {
      changed = true;
      if (others().filter(isHere).length > 5) server.delete(pick(others()).id);
      else add(any());
    },
    () => {
      changed = true;
      add(next(3) ? any() : any("2027-03-18"));
    },
    () => {
      changed = true;
      const event = pick(others());
      event.title = `${event.title.split(",")[0]}, neu ${next(1000)}`;
      if (next(2)) event.done = !event.done;
    },
    // the application hears of it
    () => push(),
    () => push(),
    // a request is answered, with the day as it was then or as it is now, or it fails
    ...Array.from({ length: 3 }, () => () => {
      const open = asked.flatMap(({ done }, at) => (done ? [] : [at]));
      if (open.length === 0) return;
      const at = pick(open);
      if (next(5) > 0) return answer(at, next(2) ? asked[at]!.events : truth());
      asked[at]!.done = true;
      page.days[at]!.refuse();
    }),
    // a person checks something off, and that is saved or refused
    ...Array.from({ length: 2 }, () => () => {
      const boxes = [...list()!.querySelectorAll<HTMLElement>("[data-check]")];
      const box = boxes.length > 0 && pick(boxes);
      if (!box || box.dataset.check === "mark") return;
      box.click();
      const at = page.checks.length - 1;
      rings.push({ id: page.checks[at]!.id, done: page.checks[at]!.done, at });
      count.rings++;
    }),
    () => {
      const ring = rings.length > 0 && pick(rings);
      if (ring) settle(rings.find(({ id }) => id === ring.id)!, next(4) > 0);
    },
  ];
  /** Everything has arrived: what the list shows then. */
  const rest = async () => {
    for (let tries = 0; tries < 5; tries++) {
      await see();
      const at = asked.length - 1;
      if (!asked[at]!.done) answer(at, truth());
      await see();
      const retry = list()!.querySelector<HTMLElement>('[role="alert"] button');
      if (!retry) break;
      retry.click();
    }
    if (list()!.querySelector('[role="status"], [role="alert"]')) throw new Error("the list still waits");
    return rows();
  };
  const reopen = async () => {
    list()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await tick();
    document.querySelector<HTMLElement>(`.k2-tcal-area [data-more="${key}"]`)!.click();
    await see();
  };

  await push(true);
  await reopen();
  const wrong: unknown[] = [];
  for (let round = 0; round < rounds && wrong.length === 0; round++) {
    const from = state;
    // Often the first request of the list is still on its way when the changes begin.
    if (next(2)) await reopen();
    for (let at = 1 + next(10); at > 0; at--) {
      await pick(deeds)();
      await see();
      // What a person has done never jumps back while it is being saved.
      const shown = new Map(rows().map(({ id, done }) => [id, done]));
      for (const { id, done } of new Map(rings.map((ring) => [ring.id, ring])).values()) {
        if (shown.has(id) && shown.get(id) !== done) wrong.push({ round, from, id, saving: done, shown: shown.get(id) });
      }
    }
    while (rings.length > 0) settle(rings[0]!, true);
    await tick();
    await push(true);
    const stood = await rest();
    await reopen();
    const fresh = await rest();
    const real = truth()
      .map(({ id, title, start, done }) => ({ id, words: `${start.slice(11)} ${title}`, done }))
      .sort((a, b) => (a.words < b.words ? -1 : 1));
    const inOrder = (rows: typeof real) => [...rows].sort((a, b) => (a.words < b.words ? -1 : 1));
    if (JSON.stringify(stood) !== JSON.stringify(fresh)) wrong.push({ round, from, stood, fresh });
    if (JSON.stringify(inOrder(fresh)) !== JSON.stringify(real)) wrong.push({ round, from, fresh, real });
  }
  count.asks = asked.length;
  return { wrong, count };
};
for (const [step, seed] of [
  ["month", 4711],
  ["3weeks", 1213],
] as const) {
  test(`the open list ends at what a freshly opened one shows, whatever changes in whatever order: ${step}`, async () => {
    await pages.open(scene({ step, events: [], checks: true, opens: true }), WIDE, async (page) => {
      const { wrong, count } = await page.evaluate(changeAtRandom, { seed, rounds: 80, key: cutDay.key });
      expect(wrong).toEqual([]);
      // it really went through all of it
      expect(count.late).toBeGreaterThan(20);
      expect(count.rings).toBeGreaterThan(20);
      expect(count.answers).toBeGreaterThan(200);
    });
  }, 40_000);
}

test("the wheel scrolls the list of a full day and a long title in the card, and never the weeks behind them", async () => {
  const dayWith = (key: string, count: number): TimeCalendarEvent[] =>
    Array.from({ length: count }, (_, at) => ({
      id: `${key} ${at}`,
      title: `Termin ${at + 1}`,
      start: `${key}T09:${String(at).padStart(2, "0")}`,
      end: `${key}T10:00`,
    }));
  const long = { id: "long", title: "Ein sehr langer Name ".repeat(24), start: "2027-03-10T09:00", end: "2027-03-10T10:00" };
  const events = [...dayWith("2027-03-17", 40), ...dayWith("2027-03-23", 14), ...dayWith("2027-03-02", 8), long];
  await pages.open(scene({ events }), { width: 1200, height: 820 }, async (page) => {
    const weeks = await top(page);
    const list = ".k2-tcal-window-list";
    const room = (part: string) =>
      page.locator(`.k2-tcal-window ${part}`).evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
    const turn = async (part: string, times: number, way: number) => {
      await hoverInPlace(page.locator(`.k2-tcal-window ${part}`));
      for (let step = 0; step < times; step++) await page.mouse.wheel(0, way);
    };
    /** The browser scrolls when it finds the time, so this waits until the part has got there. */
    const reaches = (part: string, where: "beyond its start" | "end" | "start") =>
      page.waitForFunction(
        ({ part, where }) => {
          const { scrollTop, scrollHeight, clientHeight } = document.querySelector(`.k2-tcal-window ${part}`)!;
          if (where === "end") return scrollHeight - clientHeight - scrollTop < 1;
          return where === "start" ? scrollTop === 0 : scrollTop > 19;
        },
        { part, where },
      );
    /** The window is still there, and the weeks have not moved once everything has come to rest. */
    const stays = async (kind: "card" | "day") => {
      await rested(page);
      expect([await shownWindow(page).getAttribute("data-kind"), await top(page)]).toEqual([kind, weeks]);
    };
    for (const [times, way] of [
      [1, 120],
      [4, 30],
    ] as const) {
      for (const [key, least] of [
        ["2027-03-17", 700],
        ["2027-03-23", 20],
      ] as const) {
        await day(page, key).locator(".k2-tcal-more").click();
        expect(await room(list)).toBeGreaterThan(least);
        await turn(list, times, way);
        await reaches(list, "beyond its start");
        await turn(list, times * 10, way);
        await reaches(list, "end");
        // at its ends the weeks behind it do not go on instead
        await turn(list, times * 3, way);
        await stays("day");
        await turn(list, times * 13, -way);
        await reaches(list, "start");
        await turn(list, times * 3, -way);
        await stays("day");
        await page.keyboard.press("Escape");
      }
      await entry(page, "long").click();
      await turn("h4", times, way);
      await reaches("h4", "beyond its start");
      // neither a line of the card nor a short list has something to scroll
      await turn("> p", times * 3, way);
      await stays("card");
      await page.keyboard.press("Escape");
      await day(page, "2027-03-02").locator(".k2-tcal-more").click();
      await turn(list, times * 3, way);
      await stays("day");
      await page.keyboard.press("Escape");
    }
  });
}, 90_000);

test("the open card follows its event at every change, also at the first one since the page opened and while hidden", async () => {
  const without = shopEvents().filter(({ id }) => id !== "costs");
  const costs = shopEvents().find(({ id }) => id === "costs")!;
  const changes = {
    deleted: without,
    moved: [...without, { ...costs, start: "2027-03-18T09:30", end: "2027-03-18T11:00" }],
    changed: [...without, { ...costs, title: "Kalkulation neu" }],
  };
  const words = {
    deleted: undefined,
    moved: ["Kalkulation für den Herbst", "Do, 18. März 2027, 09:30–11:00"],
    changed: ["Kalkulation neu", "Mi, 10. März 2027, 09:30–11:00"],
  };
  for (const step of ["month", "3weeks"] as const) {
    for (const what of ["deleted", "moved", "changed"] as const) {
      const places: unknown[] = [];
      for (const [earlier, hidden] of [
        [0, false],
        [1, false],
        [0, true],
      ] as const) {
        await pages.open(scene({ step, opens: true }), WIDE, async (page) => {
          if (earlier) await page.evaluate((next) => window.calendarPage.setEvents(next), shopEvents());
          await entry(page, "costs").click();
          expect(await shownWindow(page).count()).toBe(1);
          const show = (shown: boolean) =>
            page.evaluate((shown) => {
              document.querySelector<HTMLElement>("#root")!.style.display = shown ? "" : "none";
            }, shown);
          if (hidden) await show(false);
          await settled(page);
          await page.evaluate((next) => window.calendarPage.setEvents(next), changes[what]);
          await settled(page);
          if (hidden) await show(true);
          await settled(page);
          const card = await page.evaluate(() => {
            const card = document.querySelector<HTMLElement>(".k2-tcal-window");
            if (!card) return undefined;
            const { left, top } = card.getBoundingClientRect();
            return { words: card.innerText.split("\n").filter(Boolean).slice(0, 2), at: [left, top].map(Math.round) };
          });
          // a card closes when the page hides the calendar
          expect([step, what, earlier, hidden, card?.words]).toEqual([step, what, earlier, hidden, hidden ? undefined : words[what]]);
          if (!hidden) places.push(card?.at);
          // the focus does not get lost with the card
          const held = await page.evaluate(() => document.activeElement?.closest(".k2-tcal-area, .k2-tcal-window") !== null);
          expect([step, what, earlier, hidden, held]).toEqual([step, what, earlier, hidden, true]);
        });
      }
      // beside its event in the same place, whatever came before
      expect([step, what, new Set(places.map((place) => JSON.stringify(place))).size]).toEqual([step, what, 1]);
    }
  }
}, 90_000);

test("the points of the slider glide from where they stood, also at the first change of the step", async () => {
  await pages.open(scene({ step: "4weeks" }), WIDE, async (page) => {
    await page.evaluate(() => {
      const ways: string[] = [];
      Reflect.set(window, "ways", ways);
      const { animate } = Element.prototype;
      Element.prototype.animate = function (this: HTMLElement, frames, options) {
        if (this.matches(".k2-tcal-step")) ways.push(`${this.dataset.step} ${JSON.stringify(frames)}`);
        return animate.call(this, frames, options);
      };
    });
    const change = async (to: string) => {
      await page.locator(`.k2-tcal-step[data-step="${to}"]`).click();
      await rested(page);
      return page.evaluate(() => (Reflect.get(window, "ways") as string[]).splice(0));
    };
    const first = await change("2weeks");
    await change("4weeks");
    expect(first).toEqual(await change("2weeks"));
    expect(first.length).toBeGreaterThan(0);
  });
}, 20_000);

test("the ring of a task answers at once, goes back when saving fails, and never opens the task", async () => {
  await pages.open(scene({ events: signEvents(), checks: true, opens: true }), WIDE, async (page) => {
    const state = (id: string) =>
      entry(page, id).evaluate((link) => [
        link.hasAttribute("data-done"),
        link.hasAttribute("data-overdue"),
        link.nextElementSibling?.getAttribute("aria-checked"),
      ]);
    expect(await state("open-task")).toEqual([false, false, "false"]);
    expect(await state("late-task")).toEqual([false, true, "false"]);
    expect(await state("done-task")).toEqual([true, false, "true"]);
    const ring = page.locator('[data-check="late-task"]');
    await ring.click();
    expect(await state("late-task")).toEqual([true, false, "true"]);
    expect(await shownWindow(page).count()).toBe(0);
    await page.evaluate(() => window.calendarPage.checks[0]!.refuse("Die Aufgabe gehört jemand anderem."));
    await page.getByText("Die Aufgabe gehört jemand anderem.").first().waitFor();
    expect(await state("late-task")).toEqual([false, true, "false"]);
    // a question that was answered with no goes back without a word
    await ring.click();
    await page.evaluate(() => window.calendarPage.checks[1]!.answer(false));
    await page.waitForFunction(() => !document.querySelector('[data-entry="late-task"][data-done]'));
    // the space bar checks off, and it stays until the application's own events show it
    await entry(page, "late-task").focus();
    await page.keyboard.press("Space");
    await page.evaluate(() => window.calendarPage.checks[2]!.answer());
    await page.waitForTimeout(50);
    expect(await state("late-task")).toEqual([true, false, "true"]);
    expect(await focused(page)).toBe("late-task");
    const give = (done: boolean, more: TimeCalendarEvent[] = []) =>
      page.evaluate(
        (events) => window.calendarPage.setEvents(events),
        [...signEvents().map((event) => (event.id === "late-task" ? { ...event, done } : event)), ...more],
      );
    // someone else's event says nothing about it, but what is new about the task itself shows
    const other = { id: "other", title: "Neu von jemand anderem", start: "2027-03-12T10:00" };
    await give(false, [other]);
    expect(await state("late-task")).toEqual([true, false, "true"]);
    await give(true, [other]);
    expect(await state("late-task")).toEqual([true, false, "true"]);
    await give(false, [other]);
    expect(await state("late-task")).toEqual([false, true, "false"]);
    expect(await page.evaluate(() => window.calendarPage.checks.map(({ id, done }) => [id, done]))).toEqual([
      ["late-task", true],
      ["late-task", true],
      ["late-task", true],
    ]);
    // the same when the other event comes while it still saves
    await ring.click();
    await give(false);
    expect(await state("late-task")).toEqual([true, false, "true"]);
    await page.evaluate(() => window.calendarPage.checks[3]!.answer());
    await page.waitForTimeout(50);
    expect(await state("late-task")).toEqual([true, false, "true"]);
    // unchecking it fails, so it goes back to the last change that stands
    await ring.click();
    expect(await state("late-task")).toEqual([false, true, "false"]);
    await page.evaluate(() => window.calendarPage.checks[4]!.refuse("Keine Verbindung."));
    await page.getByText("Keine Verbindung.").first().waitFor();
    expect(await state("late-task")).toEqual([true, false, "true"]);
    // a time that may only be seen as taken has nothing to open
    await entry(page, "busy").click();
    expect(await shownWindow(page).getByRole("button").count()).toBe(0);
  });
}, 30_000);

test("a day that is not loaded claims nothing", async () => {
  const load = [{ from: "2027-03-01", to: "2027-03-15", state: "loaded" as const }];
  await pages.open(scene({ events: [], load }), WIDE, async (page) => {
    const words = async (key: string) => {
      await day(page, key).focus();
      await page.keyboard.press("Space");
      const text = await shownWindow(page).innerText();
      await page.keyboard.press("Escape");
      return text.split("\n").filter(Boolean).slice(1);
    };
    expect(await words("2027-03-10")).toEqual(["Keine Termine an diesem Tag."]);
    await page.waitForFunction(() => window.calendarPage.needs.length > 0);
    expect(await words("2027-03-24")).toEqual(["lädt …"]);
    await page.evaluate(() =>
      window.calendarPage.setLoad([
        { from: "2027-01-01", to: "2027-03-01", state: "failed" },
        { from: "2027-03-01", to: "2027-03-15", state: "loaded" },
        { from: "2027-03-15", to: "2027-08-01", state: "failed" },
      ]),
    );
    expect((await words("2027-03-24"))[0]).toStartWith("Der Rest dieses Tages wurde nicht geladen.");
    expect(await page.locator(".k2-tcal-heading").innerText()).toContain("Nicht geladen");
    // "Retry" goes away when it is pressed, in the head and in a list without an entry. The keyboard goes on all the same.
    await page.locator(".k2-tcal-heading").getByRole("button", { name: "Erneut" }).focus();
    await page.keyboard.press("Enter");
    expect(await focused(page)).toBe("2027-03-10");
    await page.evaluate(() => window.calendarPage.setLoad([{ from: "2027-01-01", to: "2027-08-01", state: "failed" }]));
    await page.keyboard.press("Space");
    await shownWindow(page).getByRole("button", { name: "Erneut" }).focus();
    await page.keyboard.press("Enter");
    expect(await shownWindow(page).evaluate((list) => list === document.activeElement)).toBe(true);
    await page.evaluate(() => {
      window.calendarPage.setLoad([{ from: "2027-01-01", to: "2027-08-01", state: "loaded" }]);
      window.calendarPage.setEvents([{ id: "late", title: "Nachzügler", start: "2027-03-10T10:00" }]);
    });
    await page.keyboard.press("ArrowDown");
    expect(await focused(page)).toBe("late");
  });
}, 20_000);

test("the keyboard goes from day to day, over the edge, and into the entries of a day", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    // one day takes the Tab key, and after it come its entries
    expect(
      await page
        .locator('.k2-tcal-area [data-day][tabindex="0"]')
        .evaluateAll((all) => all.map((cell) => (cell as HTMLElement).dataset.day)),
    ).toEqual(["2027-03-10"]);
    await day(page, "2027-03-10").focus();
    await page.keyboard.press("Tab");
    const first = await focused(page);
    expect(["costs", "offers", "printer"]).toContain(first);
    await day(page, "2027-03-10").focus();
    const press = async (key: string) => {
      await page.keyboard.press(key);
      return focused(page);
    };
    expect(await press("ArrowRight")).toBe("2027-03-11");
    expect(await press("ArrowDown")).toBe("2027-03-18");
    expect(await press("Home")).toBe("2027-03-15");
    expect(await press("End")).toBe("2027-03-21");
    for (let at = 0; at < 4; at++) await press("ArrowDown");
    expect(await focused(page)).toBe("2027-04-18");
    await settled(page);
    expect((await top(page)).week).toBe("2027-03-08");
    for (let at = 0; at < 7; at++) await press("ArrowUp");
    expect(await focused(page)).toBe("2027-02-28");
    await settled(page);
    expect((await top(page)).week).toBe("2027-02-22");
    await page.evaluate(() => window.calendarPage.setPlace({ step: "month", date: "2027-03-31" }));
    await day(page, "2027-03-31").focus();
    expect(await press("PageUp")).toBe("2027-02-28");
    expect(await title(page)).toBe("Februar 2027");
    await rested(page);
    await page.keyboard.press("h");
    await rested(page);
    expect(await title(page)).toBe("März 2027");
  });
}, 30_000);

test("the focus goes along with every jump of the keyboard, however far, and rolling away never loses it", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const press = async (keys: string) => {
      for (const key of keys.split(" ")) await page.keyboard.press(key);
    };
    await day(page, "2027-03-17").focus();
    // ten quick months are 43 weeks, and h comes back over all of them
    await press("j j j j j j j j j j");
    expect([await title(page), await focused(page)]).toEqual(["Januar 2028", "2028-01-01"]);
    await press("h");
    expect([await title(page), await focused(page)]).toEqual(["März 2027", "2027-03-10"]);
    await press("k k k k k k k k k k");
    expect([await title(page), await focused(page)]).toEqual(["Mai 2026", "2026-05-01"]);
    await press("h PageDown PageDown PageDown PageDown PageDown PageDown PageDown PageDown");
    expect([await title(page), await focused(page)]).toEqual(["November 2027", "2027-11-10"]);
    await press("h j j");
    expect(await title(page)).toBe("Mai 2027");
    await press("h PageUp PageUp PageUp PageUp PageUp PageUp PageUp PageUp");
    expect([await title(page), await focused(page)]).toEqual(["Juli 2026", "2026-07-10"]);
    // the same one by one, when the band rests in between
    await press("h");
    for (const name of ["April 2027", "Mai 2027", "Juni 2027", "Juli 2027", "August 2027"]) {
      await press("j");
      await rested(page);
      expect(await title(page)).toBe(name);
    }
    await press("ArrowRight");
    expect(await focused(page)).toBe("2027-08-02");
    // the wheel takes the week with the focus out of the band, and the next key still counts
    await settled(page);
    const box = (await page.locator(".k2-tcal-band").boundingBox())!;
    await page.mouse.move(box.x + 300, box.y + 300);
    for (let at = 0; at < 24; at++) {
      await page.mouse.wheel(0, 240);
      await page.waitForTimeout(40);
    }
    await rested(page);
    expect(await day(page, "2027-08-02").count()).toBe(0);
    await press("h");
    expect([await title(page), await focused(page)]).toEqual(["März 2027", "2027-03-10"]);
    // the address leads far away while the focus is in the band
    await page.evaluate(() => window.calendarPage.setPlace({ step: "month", date: "2028-06-15" }));
    await press("j");
    expect([await title(page), await focused(page)]).toEqual(["Juli 2028", "2028-07-01"]);
  });
}, 40_000);

test("a week number opens its week where the application offers one, and days know what they are", async () => {
  await pages.open(scene({ steps: ["2weeks", "month"] }), WIDE, async (page) => {
    expect(await page.locator(".k2-tcal-week-number button").count()).toBe(0);
  });
  await pages.open(scene({ open: "fair", weekStart: 0 }), WIDE, async (page) => {
    expect(await page.locator('[data-week="2027-03-07"] .k2-tcal-week-number').innerText()).toBe("10");
    expect(await page.locator(".k2-tcal-weekdays > span").allInnerTexts()).toEqual(["KW", "So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"]);
    expect(await day(page, "2027-04-01").innerText()).toStartWith("1. April");
    const flags = (key: string) =>
      day(page, key).evaluate((cell) =>
        ["outside", "weekend", "today"].filter((name) => (cell as HTMLElement).dataset[name] !== undefined),
      );
    expect(await flags("2027-03-10")).toEqual(["today"]);
    expect(await flags("2027-04-03")).toEqual(["outside", "weekend"]);
    expect(
      await page.locator(".k2-tcal-area [data-open]").evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.entry)),
    ).toContain("fair");
    // the open entry stays in the picture when the calendar gets lower
    await page.setViewportSize({ width: 820, height: 420 });
    await rested(page);
    const [box, band] = [await entry(page, "fair").boundingBox(), await page.locator(".k2-tcal-band").boundingBox()];
    expect(box!.y).toBeGreaterThanOrEqual(band!.y);
    expect(box!.y + box!.height).toBeLessThanOrEqual(band!.y + band!.height + 1);
    await page.locator('[data-open-week="2027-03-21"]').click();
    expect(await step(page)).toBe("week");
    expect(await title(page)).toBe("21.–27. März 2027");
  });
}, 20_000);

test.skipIf(browserName === "webkit")(
  "a finger rolls the band, and it snaps to a whole week",
  async () => {
    await pages.open(scene(), { width: 1024, height: 768, touch: true }, async (page) => {
      const cdp = await page.context().newCDPSession(page);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", y = 0) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: 500, y }] });
      await touch("touchStart", 500);
      for (let y = 490; y >= 270; y -= 10) {
        await touch("touchMove", y);
        await page.waitForTimeout(16);
      }
      await touch("touchEnd");
      await rested(page);
      const after = await top(page);
      expect(after.off).toBe(0);
      expect(dayOfKey(after.week!)).toBeGreaterThan(dayOfKey("2027-03-01"));
    });
  },
  20_000,
);

test("less motion: a page and a step are there at once", async () => {
  await pages.open(scene(), { ...WIDE, reducedMotion: "reduce" }, async (page) => {
    await page.locator(".k2-tcal-arrow").last().click();
    // settled: without motion the page stands with the click
    expect(await top(page)).toEqual({ week: "2027-03-29", off: 0, weeks: 6 });
    await page.locator('.k2-tcal-step[data-step="3weeks"]').click();
    // settled: and so does the step
    expect(await top(page)).toMatchObject({ off: 0, weeks: 3 });
  });
}, 20_000);

test("signs say what an event is, to the eye and to a screen reader", async () => {
  const events = signEvents().map((event) => ({ ...event, href: `#${event.id}` }));
  await pages.open(scene({ events, step: "3weeks", checks: true }), WIDE, async (page) => {
    const names = await page
      .locator(".k2-tcal-area [data-entry]")
      .evaluateAll((all) => Object.fromEntries(all.map((one) => [(one as HTMLElement).dataset.entry, one.getAttribute("aria-label")])));
    for (const { id, title } of events) if (names[id]) expect(names[id]).toStartWith(title);
    expect(names["late-task"]).toContain("überfällig");
    expect(names["done-task"]).toContain("erledigt");
    expect(names["done-task"]).not.toContain("überfällig");
    expect(names.series).toContain("wiederholt sich");
    expect(names.busy).toContain("nur die Zeit ist sichtbar");
    expect(names.tagged).toContain("Wichtig");
    const seen = await page.locator(".k2-tcal-area [data-entry]").evaluateAll((all) =>
      Object.fromEntries(
        all.map((one) => [
          (one as HTMLElement).dataset.entry,
          {
            ring: one.querySelectorAll(".k2-tcal-ring").length,
            dots: one.querySelectorAll(".k2-tcal-signs .k2-tcal-dot").length,
            flag: one.querySelectorAll(".k2-tcal-flag").length,
            struck: getComputedStyle(one.querySelector(".k2-tcal-title")!).textDecorationLine,
          },
        ]),
      ),
    );
    expect(seen["open-task"]).toEqual({ ring: 1, dots: 0, flag: 0, struck: "none" });
    expect(seen["done-task"]).toEqual({ ring: 1, dots: 0, flag: 0, struck: "line-through" });
    expect(seen.tagged).toEqual({ ring: 0, dots: 3, flag: 1, struck: "none" });
    // in a card the lock stands beside the title, and the time below both
    await page.evaluate(() => window.calendarPage.setPlace({ step: "2weeks", date: "2027-03-10" }));
    await rested(page);
    const busy = await entry(page, "busy").evaluate((card) => {
      const box = (selector: string) => card.querySelector(selector)!.getBoundingClientRect();
      const [title, time] = [box(".k2-tcal-title"), box(".k2-tcal-time")];
      return { beside: Math.abs(box(".k2-icon").top - title.top) < 4, inside: time.bottom <= card.getBoundingClientRect().bottom };
    });
    expect(busy).toEqual({ beside: true, inside: true });
    // someone else's time has no address and nothing to open
    expect(await entry(page, "busy").getAttribute("href")).toBeNull();
    await entry(page, "busy").click();
    expect(await shownWindow(page).innerText()).toContain("nur die Zeit ist sichtbar");
    expect(await shownWindow(page).getByText("Öffnen").count()).toBe(0);
  });
}, 20_000);

test("a long and random series of input always ends on whole weeks that show and count everything", async () => {
  const events = randomEvents(23, 160);
  let state = 4711;
  const next = (most: number) => {
    state = (state * 48271) % 2147483647;
    return state % most;
  };
  await pages.open(scene({ events, steps: ["2weeks", "3weeks", "4weeks", "month"] }), WIDE, async (page) => {
    const wheel = async (down: number, ctrl: boolean) => {
      await page.mouse.move(200 + next(800), 200 + next(500));
      if (ctrl) await page.keyboard.down("Control");
      for (let at = 0; at <= next(4); at++) await page.mouse.wheel(0, down);
      if (ctrl) await page.keyboard.up("Control");
    };
    const deeds: Record<string, () => Promise<unknown>> = {
      down: () => wheel(40 + next(300), false),
      up: () => wheel(-40 - next(300), false),
      closer: () => wheel(-120, true),
      further: () => wheel(120, true),
      pinch: () => pinch(page, { x: 200 + next(800), y: 200 + next(500) }, 0.6 + next(12) / 10, 4),
      next: () => page.locator(".k2-tcal-arrow").last().click(),
      back: () => page.locator(".k2-tcal-arrow").first().click(),
      today: () => page.locator(".k2-tcal-today").click(),
      step: () => page.locator(".k2-tcal-step").nth(next(4)).click(),
      size: () => page.setViewportSize({ width: 760 + next(600), height: 700 + next(200) }),
    };
    const done: string[] = [];
    for (let round = 0; round < 10; round++) {
      // several at once, so that they also meet in the middle of a glide
      for (let at = 0; at < 6; at++) {
        const name = Object.keys(deeds)[next(10)]!;
        done.push(name);
        await deeds[name]!();
        await page.waitForTimeout(next(120));
      }
      await rested(page);
      // A notch of the wheel holds back what the application hears for up to 320 ms, longer than the picture needs to rest.
      const told = () =>
        page.evaluate(() => {
          const { calendar, places } = window.calendarPage;
          return (places.at(-1)?.[0].step ?? "month") === calendar!.step();
        });
      expect(await soon(told, true)).toBe(true);
      const seen = await top(page);
      const found = await page.evaluate(counted);
      const state = await page.evaluate(() => {
        const { calendar, places } = window.calendarPage;
        return { from: calendar!.from(), weeks: calendar!.weeks(), step: calendar!.step(), told: places.at(-1)?.[0].step ?? "month" };
      });
      expect({ done, ...seen, found, told: state.told }).toEqual({
        done,
        week: keyOfDay(state.from),
        off: 0,
        weeks: state.weeks,
        found: expected(events, Object.keys(found)),
        told: state.step,
      });
    }
  });
}, 60_000);

test("another start of the week and other steps count in the open month, at rest, while it pages and in the middle of a zoom", async () => {
  const events = randomEvents(31, 160);
  for (const [change, steps] of [
    ["week", { still: "month", pages: "month", zooms: "3weeks" }],
    ["steps", { still: "3weeks", pages: "3weeks", zooms: "3weeks" }],
    ["both", { still: "3weeks", pages: "3weeks", zooms: "3weeks" }],
  ] as const) {
    for (const when of ["still", "pages", "zooms"] as const) {
      await pages.open(scene({ events }), WIDE, async (page) => {
        await rested(page);
        const [x, y] = [500, 300];
        // In one task with the last movement, so the change comes in the middle of it, however slow the machine is.
        await page.evaluate(
          async ({ change, when, x, y }) => {
            const { setWeekStart, setSteps, calendar } = window.calendarPage;
            if (when === "pages") document.querySelectorAll<HTMLElement>(".k2-tcal-arrow")[1]!.click();
            for (let turn = 0; when === "zooms" && turn < 6; turn++) {
              const step = { ctrlKey: true, deltaY: -8, clientX: x, clientY: y, bubbles: true, cancelable: true };
              document.elementFromPoint(x, y)!.dispatchEvent(new WheelEvent("wheel", step));
              await new Promise(requestAnimationFrame);
            }
            if (when === "zooms" && calendar!.weeks() === 6) throw new Error("nothing is stretched");
            if (change !== "steps") setWeekStart(0);
            if (change !== "week") setSteps(["2weeks", "3weeks"]);
          },
          { change, when, x, y },
        );
        await rested(page);
        const [sunday, seen, found] = [change !== "steps", await top(page), await page.evaluate(counted)];
        const which = { change, when };
        expect({ ...which, step: await step(page), off: seen.off, weekday: new Date(seen.week!).getUTCDay(), found }).toEqual({
          ...which,
          step: steps[when],
          off: 0,
          weekday: sunday ? 0 : 1,
          found: expected(events, Object.keys(found)),
        });
        expect(await page.locator(".k2-tcal-weekdays > span").nth(1).innerText()).toBe(sunday ? "So" : "Mo");
        if (when === "pages" && change === "week") expect(seen.week).toBe("2027-03-28");
        // and the calendar goes on from there
        await page.locator(".k2-tcal-today").click();
        await rested(page);
        expect(await page.locator('[data-day="2027-03-10"]').getAttribute("aria-current")).toBe("date");
      });
    }
  }
}, 90_000);

test("midnight marks the new day, also the first one of a new week, and today leads there", async () => {
  await pages.open(scene({ step: "2weeks", manual: true }), WIDE, async (page) => {
    const run = (ms: number) =>
      page.evaluate(async (ms) => {
        const { clock } = window.calendarPage;
        // The computer sleeps in between, and then the timers go on.
        clock!.sleep(ms);
        for (let turn = 0; turn < 50; turn++) {
          clock!.run(500);
          await new Promise(requestAnimationFrame);
        }
      }, ms);
    const marked = () =>
      page.locator("[data-day][data-today]").evaluateAll((days) => days.map((day) => [(day as HTMLElement).dataset.day, day.ariaCurrent]));
    await run(0);
    expect([await marked(), (await top(page)).week]).toEqual([[["2027-03-10", "date"]], "2027-03-08"]);
    // It is 10:24 in Berlin: 14 hours later the next day has begun, and four days later the next week.
    await run(14 * 3_600_000);
    expect([await marked(), (await top(page)).week]).toEqual([[["2027-03-11", "date"]], "2027-03-08"]);
    await run(4 * 86_400_000);
    // The picture stays where someone left it.
    expect([await marked(), (await top(page)).week]).toEqual([[["2027-03-15", "date"]], "2027-03-08"]);
    await page.locator(".k2-tcal-today").click();
    await run(0);
    // settled: `run` plays the time of the test until everything stands
    expect((await top(page)).week).toBe("2027-03-15");
  });
}, 20_000);

test("nothing sticks out of its days or lies on something else, at every width and step", async () => {
  await pages.open(scene({ events: [...shopEvents(), ...signEvents()] }), WIDE, async (page) => {
    for (const [width, name] of [
      [1440, "month"],
      [900, "4weeks"],
      [700, "3weeks"],
      [560, "2weeks"],
    ] as const) {
      await page.setViewportSize({ width, height: 820 });
      await page.evaluate((step) => window.calendarPage.setPlace({ step, date: "2027-03-10" }), name);
      await rested(page);
      const wrong = await page.evaluate(() => {
        const out: string[] = [];
        const area = document.querySelector(".k2-tcal-band")!;
        if (area.scrollWidth > area.clientWidth) out.push(`${area.scrollWidth - area.clientWidth} px too wide`);
        for (const row of document.querySelectorAll(".k2-tcal-week")) {
          const frame = row.getBoundingClientRect();
          const parts = [...row.querySelectorAll<HTMLElement>("[data-entry], [data-more], .k2-tcal-number")].map((one) => ({
            name: one.dataset.entry ?? one.dataset.more ?? one.textContent,
            box: one.getBoundingClientRect(),
          }));
          for (const [at, { name, box }] of parts.entries()) {
            if (box.left < frame.left - 1 || box.right > frame.right + 1 || box.top < frame.top - 1 || box.bottom > frame.bottom + 1)
              out.push(`${name} leaves its week`);
            for (const other of parts.slice(at + 1)) {
              const across = Math.min(box.right, other.box.right) - Math.max(box.left, other.box.left);
              const down = Math.min(box.bottom, other.box.bottom) - Math.max(box.top, other.box.top);
              if (across > 1 && down > 1) out.push(`${name} lies on ${other.name}`);
            }
          }
        }
        return out;
      });
      expect({ width, name, wrong }).toEqual({ width, name, wrong: [] });
    }
  });
}, 30_000);

test("the band, the small card and the list of a day pass axe, light and dark", async () => {
  await pages.open(scene({ events: [...shopEvents(), ...signEvents()], checks: true, opens: true }), WIDE, async (page) => {
    const check = async (state: string) => {
      // A window that still fades in has pale words.
      await settled(page);
      // The rows are 20 px high and 22 px apart by design, and everything in them is in the list of the day as well.
      const found = await axeFaults(page, ".k2-tcal-band .k2-tcal-entry, .k2-tcal-more");
      expect({ state, found }).toEqual({ state, found: [] });
    };
    for (const theme of ["light", "dark"]) {
      await page.evaluate((name) => {
        document.body.setAttribute("data-theme", name);
        document.body.style.background = "var(--k2-surface)";
      }, theme);
      await rested(page);
      await check(theme);
      await entry(page, "costs").click();
      await check(`${theme}, card`);
      await page.keyboard.press("Escape");
      await page.locator("[data-more]:visible").first().click();
      await check(`${theme}, day`);
      await page.keyboard.press("Escape");
    }
  });
}, 60_000);
