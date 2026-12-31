import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, hoverInPlace, launchHookMs, pressAcrossRebuild, settled } from "../../../test/browser";
import { manyEvents, shopEvents, signEvents } from "../../../test/time-calendar-events";
import { changes, drag, inside, leftovers } from "../../../test/time-calendar-hand";
import { axeFaultsInBothThemes, type CalendarPages, calendarPages, swing } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import { dayOfKey, monthOfDay } from "./days";
import { wordsFor } from "./words";

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const PHONE = { width: 390, height: 780 };
const scene = (rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  step: "month",
  date: "2027-03-10",
  events: shopEvents(),
  ...rest,
});
const title = (page: Page) => page.locator(".k2-tcal-heading h2").innerText();
const day = (page: Page, key: string) => page.locator(`[data-day="${key}"]`);
const entry = (page: Page, id: string) => page.locator(`.k2-tcal-chosen [data-entry="${id}"]`);
/** The words of the list, a line for each entry. */
const list = (page: Page) =>
  page
    .locator(".k2-tcal-chosen :is(h3, .k2-tcal-entry, p)")
    .evaluateAll((all) => all.map((one) => (one as HTMLElement).innerText.replace(/\s+/g, " ").trim()));
/** The first week in the picture, how far it is from the upper edge, and how many show. */
const top = (page: Page) =>
  page.locator(".k2-tcal-band").evaluate((band) => {
    const { top, bottom } = band.getBoundingClientRect();
    const rows = [...band.querySelectorAll<HTMLElement>(".k2-tcal-week")].map((row) => ({ row, box: row.getBoundingClientRect() }));
    const inside = rows.filter(({ box }) => box.bottom > top + 1 && box.top < bottom - 1);
    return { week: inside[0]!.row.dataset.week, off: Math.round(inside[0]!.box.top - top), weeks: inside.length };
  });
const rested = async (page: Page) => {
  await page.evaluate(async () => {
    const band = document.querySelector<HTMLElement>(".k2-tcal-band")!;
    for (let tries = 0, before = Number.NaN; tries < 20; tries++) {
      const row = Number.parseFloat(band.style.gridAutoRows);
      if (before === band.scrollTop && Math.abs(band.scrollTop - Math.round(band.scrollTop / row) * row) < 1) return;
      before = band.scrollTop;
      await new Promise((done) => setTimeout(done, 300));
    }
    throw new Error("the small month never rested");
  });
  await settled(page);
};

/** What someone sees: numbers, dots, and every line of the list, with their places. */
const picture = () => {
  const band = [...document.querySelectorAll(".k2-tcal-phone .k2-tcal-band")].find((one) => one.clientHeight > 0)!.getBoundingClientRect();
  const parts = ".k2-tcal-weekdays > span, .k2-tcal-number, .k2-tcal-dots > i, .k2-tcal-chosen :is(h3, .k2-tcal-entry, .k2-tcal-title, p)";
  return [...document.querySelectorAll<HTMLElement>(`.k2-tcal-phone :is(${parts})`)].flatMap((element) => {
    const box = element.getBoundingClientRect();
    if (box.width === 0 || (element.closest(".k2-tcal-band") && (box.bottom < band.top || box.top > band.bottom))) return [];
    const { color, backgroundColor } = getComputedStyle(element);
    const place = [box.left, box.top, box.width, box.height].map(Math.round).join(" ");
    return [`${element.innerText.replace(/\s+/g, " ").trim()} ${place} ${color} ${backgroundColor}`];
  });
};

test("the first picture of the server stands where the browser goes on, on a high and on a low phone", async () => {
  for (const { step, width, height, locale } of [
    { step: "month", width: 390, height: 780, locale: "de" },
    { step: "month", width: 361, height: 540, locale: "en" },
    { step: "week", width: 390, height: 780, locale: "de" },
    // there are no hours on a phone, so a day opens its week
    { step: "day", width: 430, height: 780, locale: "en" },
  ] as const) {
    let server: string[] = [];
    await pages.open(
      scene({ step, locale }),
      { width, height },
      async (page) => {
        expect({ step, width, seen: await page.evaluate(picture) }).toEqual({ step, width, seen: server });
        expect(server.length).toBeGreaterThan(15);
        expect((await top(page)).weeks).toBe(step === "month" ? 6 : 1);
        const row = await page.locator(".k2-tcal-week").first().boundingBox();
        expect(row!.height).toBe(height < 600 ? 40 : 46);
      },
      {
        early: async (page) => {
          server = await page.evaluate(picture);
        },
      },
    );
  }
}, 40_000);

test("days carry up to three dots of different colors, and the chosen day lists its entries", async () => {
  await pages.open(scene(), PHONE, async (page) => {
    const dots = (key: string) => day(page, key).locator(".k2-tcal-dots > i").count();
    // four events in three colors, one in one, and none
    expect([await dots("2027-03-09"), await dots("2027-03-24"), await dots("2027-03-21")]).toEqual([3, 1, 0]);
    expect(await list(page)).toEqual([
      "Mittwoch, 10. März",
      "Angebote einholen 9.–10. März",
      "09:30–11:00 Kalkulation für den Herbst",
      "16:00–16:30 Gespräch mit der Druckerei",
    ]);
    await day(page, "2027-03-13").click();
    expect((await list(page))[0]).toBe("Samstag, 13. März");
    expect(await list(page)).toContain("09:30–10:15 Rundgang durch das Lager");
    // the delivery began the evening before
    expect(await list(page)).toContain("bis 01:00 Lieferung am Abend");
    await day(page, "2027-03-21").click();
    expect(await list(page)).toEqual(["Sonntag, 21. März", "Keine Termine an diesem Tag."]);
    expect(await day(page, "2027-03-10").getAttribute("aria-label")).toBe("Mittwoch, 10. März 2027, heute, 3 Termine");
    expect(
      await page.locator('[data-day][aria-selected="true"]').evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.day)),
    ).toEqual(["2027-03-21"]);
    // the application hears of it once the picture rests, on a slow machine also of the day before
    await page.waitForFunction(() => window.calendarPage.places.at(-1)?.[0].date === "2027-03-21");
    expect(await page.evaluate(() => window.calendarPage.places.at(-1))).toEqual([{ step: "month", date: "2027-03-21" }, "replace"]);
  });
}, 20_000);

test("a day whose events are only counted has a dot too", async () => {
  await pages.open(scene({ events: [], omitted: { "2027-03-17": 4 } }), PHONE, async (page) => {
    const dots = page.locator(".k2-tcal-dots > i");
    expect(await dots.evaluateAll((all) => all.map((dot) => dot.closest<HTMLElement>("[data-day]")!.dataset.day))).toEqual(["2027-03-17"]);
    expect(await day(page, "2027-03-17").getAttribute("aria-label")).toBe("Mittwoch, 17. März 2027, 4 Termine");
    // the color of an event without a color
    await page.evaluate(() =>
      window.calendarPage.setEvents([{ id: "plain", title: "Ohne Farbe", start: "2027-03-18T10:00", end: "2027-03-18T11:00" }]),
    );
    const colors = await dots.evaluateAll((all) => all.map((dot) => getComputedStyle(dot).backgroundColor));
    expect([colors.length, new Set(colors).size]).toEqual([2, 1]);
  });
}, 20_000);

test("every number stands in the middle of its circle, and targets are large enough for a finger", async () => {
  const events = [...shopEvents(), ...signEvents()];
  await pages.open(scene({ events, checks: true, date: "2027-03-11" }), { ...PHONE, touch: true }, async (page) => {
    const off = await page.locator(".k2-tcal-day").evaluateAll((days) =>
      days.flatMap((cell) => {
        const text = document.createRange();
        text.selectNodeContents(cell.querySelector(".k2-tcal-number")!);
        const [number, box] = [text.getBoundingClientRect(), cell.getBoundingClientRect()];
        const away = Math.abs((number.left + number.right) / 2 - (box.left + box.right) / 2);
        return away > 0.5 ? [`${cell.textContent} ${away}`] : [];
      }),
    );
    expect(off).toEqual([]);
    const small = await page.locator(".k2-tcal-chosen :is([data-entry], [data-check])").evaluateAll((all) =>
      all.flatMap((one) => {
        const { width, height } = one.getBoundingClientRect();
        return width >= 43.99 && height >= 43.99 ? [] : [`${one.outerHTML.slice(0, 80)} ${width} ${height}`];
      }),
    );
    expect(small).toEqual([]);
    // a finger on the ring checks off, and beside it opens the card
    await page.locator('[data-check="open-task"]').tap();
    expect(await page.evaluate(() => window.calendarPage.checks.map(({ id, done }) => [id, done]))).toEqual([["open-task", true]]);
    expect(await page.locator(".k2-tcal-window").count()).toBe(0);
    await entry(page, "sketch").tap();
    expect(await page.locator(".k2-tcal-window h4").innerText()).toBe("Stand skizzieren");
  });
}, 20_000);

test("the month rolls week by week, sideways nothing happens, and rolling chooses no other day", async () => {
  await pages.open(scene(), PHONE, async (page) => {
    expect(await top(page)).toEqual({ week: "2027-03-01", off: 0, weeks: 6 });
    await hoverInPlace(day(page, "2027-03-17"));
    await swing(page, 300);
    await rested(page);
    expect(await top(page)).toEqual({ week: "2027-03-01", off: 0, weeks: 6 });
    await swing(page, 0, 130, 12);
    await rested(page);
    const after = await top(page);
    expect(after.off).toBe(0);
    expect(after.week! >= "2027-03-15").toBe(true);
    // the month that has most of the days, which is always the one in the middle of the picture
    expect(await title(page)).toBe(wordsFor("de").month(monthOfDay(dayOfKey(after.week!) + 20)));
    expect((await list(page))[0]).toBe("Mittwoch, 10. März");
    await page.locator(".k2-tcal-today").click();
    await rested(page);
    expect(await top(page)).toEqual({ week: "2027-03-01", off: 0, weeks: 6 });
    // twelve quick clicks are twelve months, and the list goes along
    await page
      .locator(".k2-tcal-arrow")
      .last()
      .evaluate((button: HTMLElement) => {
        for (let at = 0; at < 12; at++) button.click();
      });
    await rested(page);
    expect(await title(page)).toBe("März 2028");
    expect((await list(page))[0]).toBe("Mittwoch, 1. März");
  });
}, 30_000);

test("a card that opens while the month still rolls stays open, and the next roll closes it", async () => {
  await pages.open(scene(), PHONE, async (page) => {
    const card = page.locator(".k2-tcal-window");
    const month = page.locator(".k2-tcal-small");
    await hoverInPlace(month);
    await swing(page, 0, 130, 12);
    await entry(page, "costs").click();
    await rested(page);
    expect(await card.locator("h4").innerText()).toBe("Kalkulation für den Herbst");
    // a roll in the same moment would still belong to the last one
    await page.waitForTimeout(300);
    await hoverInPlace(month);
    await swing(page, 0, 130, 12);
    await rested(page);
    expect(await card.count()).toBe(0);
  });
}, 20_000);

test("a week is one row with the same list, and the other steps keep the day", async () => {
  await pages.open(scene({ date: "2027-03-25", steps: ["week", "month"] }), PHONE, async (page) => {
    expect(await page.locator(".k2-tcal-step:visible").allInnerTexts()).toEqual(["Woche", "Monat"]);
    await page.locator('.k2-tcal-step[data-step="week"]').click();
    await settled(page);
    expect(await top(page)).toEqual({ week: "2027-03-22", off: 0, weeks: 1 });
    expect((await list(page))[0]).toBe("Donnerstag, 25. März");
    await page.locator(".k2-tcal-arrow").last().click();
    await rested(page);
    expect(await top(page)).toEqual({ week: "2027-03-29", off: 0, weeks: 1 });
    expect((await list(page))[0]).toBe("Donnerstag, 1. April");
    await page.locator('.k2-tcal-step[data-step="month"]').click();
    await settled(page);
    expect((await top(page)).week).toBe("2027-03-29");
    expect(await title(page)).toBe("April 2027");
    // wider and narrower again: the same day stays
    await page.setViewportSize({ width: 900, height: 780 });
    await page.locator(".k2-tcal-weeks").waitFor();
    expect(await day(page, "2027-04-01").getAttribute("aria-selected")).toBe("true");
    await page.setViewportSize(PHONE);
    await page.locator(".k2-tcal-phone").waitFor();
    expect((await list(page))[0]).toBe("Donnerstag, 1. April");
  });
}, 30_000);

test("a click counts when new data arrives between pressing and letting go, and the list stays where it was scrolled to", async () => {
  const events = manyEvents(75 * 20);
  const later = events.map((event) => (event.start === "2027-03-10T07:00" ? { ...event, title: `${event.title} neu` } : event));
  await pages.open(scene({ events }), PHONE, async (page) => {
    const scrolled = () => page.locator(".k2-tcal-chosen-list").evaluate((one) => one.scrollTop);
    await page.locator(".k2-tcal-chosen-list").evaluate((one) => {
      one.scrollTop = 120;
    });
    const target = page.locator(".k2-tcal-chosen [data-entry]").nth(4);
    const id = await target.getAttribute("data-entry");
    await pressAcrossRebuild(page, target, () => page.evaluate((next) => window.calendarPage.setEvents(next), later));
    expect(await page.locator(".k2-tcal-window h4").innerText()).toStartWith(`Termin ${id!.slice(1)}`);
    expect(await scrolled()).toBe(120);
    await page.keyboard.press("Escape");
    await day(page, "2027-03-11").click();
    expect(await scrolled()).toBe(0);
  });
}, 20_000);

test("choosing and new data draw only what changed", async () => {
  const events = manyEvents(600);
  await pages.open(scene({ events }), PHONE, async (page) => {
    await page.waitForTimeout(200);
    const work = async (run: () => Promise<unknown>) => {
      await page.evaluate(() => {
        const weeks = new Set<string>();
        const watch = new MutationObserver((records) => {
          for (const { target } of records) weeks.add((target as Element).closest<HTMLElement>(".k2-tcal-week")?.dataset.week ?? "band");
        });
        watch.observe(document.querySelector(".k2-tcal-band")!, { subtree: true, childList: true });
        Object.assign(window, { weeks });
      });
      await run();
      await page.waitForTimeout(100);
      return page.evaluate(() => [...(window as unknown as { weeks: Set<string> }).weeks]);
    };
    expect(await work(() => day(page, "2027-03-18").click())).toEqual([]);
    expect(await work(() => page.evaluate((next) => window.calendarPage.setEvents(next), events))).toEqual([]);
    const one = events.map((event) => (String(event.start).startsWith("2027-03-18") ? { ...event, tone: "violet" as const } : event));
    expect(await work(() => page.evaluate((next) => window.calendarPage.setEvents(next), one))).toEqual(["2027-03-15"]);
  });
}, 20_000);

test("a day that is not loaded claims nothing, and one with more says how many", async () => {
  const load = [{ from: "2027-03-01", to: "2027-03-15", state: "loaded" as const }];
  await pages.open(scene({ events: [], load, omitted: { "2027-03-11": 4 } }), PHONE, async (page) => {
    expect((await list(page))[1]).toBe("Keine Termine an diesem Tag.");
    await day(page, "2027-03-11").click();
    expect(await list(page)).toEqual(["Donnerstag, 11. März"]);
    await page.getByRole("button", { name: "+4 weitere" }).click();
    expect(await page.locator('.k2-tcal-window[data-kind="day"]').getByRole("status").innerText()).toBe("lädt …");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => window.calendarPage.needs.length > 0);
    await day(page, "2027-03-24").click();
    expect((await list(page))[1]).toBe("lädt …");
    await page.evaluate(() =>
      window.calendarPage.setLoad([
        { from: "2027-01-01", to: "2027-03-01", state: "failed" },
        { from: "2027-03-01", to: "2027-03-15", state: "loaded" },
        { from: "2027-03-15", to: "2027-08-01", state: "failed" },
      ]),
    );
    expect((await list(page))[1]).toStartWith("Der Rest dieses Tages wurde nicht geladen.");
  });
}, 20_000);

test("the keyboard goes from day to day and into the list", async () => {
  await pages.open(scene({ weekStart: 0 }), PHONE, async (page) => {
    const focused = () =>
      page.evaluate(() => (document.activeElement as HTMLElement).dataset.day ?? (document.activeElement as HTMLElement).dataset.entry);
    await day(page, "2027-03-10").focus();
    for (const [key, to] of [
      ["ArrowRight", "2027-03-11"],
      ["ArrowDown", "2027-03-18"],
      ["Home", "2027-03-14"],
      ["End", "2027-03-20"],
      ["PageDown", "2027-04-20"],
      ["PageUp", "2027-03-20"],
    ] as const) {
      await page.keyboard.press(key);
      expect(await focused()).toBe(to);
    }
    for (let at = 0; at < 4; at++) await page.keyboard.press("ArrowUp");
    expect(await focused()).toBe("2027-02-20");
    expect((await list(page))[0]).toBe("Samstag, 20. Februar");
    await day(page, "2027-03-10").click();
    await day(page, "2027-03-10").focus();
    await page.keyboard.press("Space");
    expect(await page.locator(".k2-tcal-window").count()).toBe(0);
    await entry(page, "costs").focus();
    await page.keyboard.press("Space");
    expect(await page.locator(".k2-tcal-window h4").innerText()).toBe("Kalkulation für den Herbst");
    await page.keyboard.press("Escape");
    expect(await focused()).toBe("costs");
  });
}, 20_000);

test("after every jump the keyboard goes on from the chosen day in the picture, and rolling away never loses it", async () => {
  await pages.open(scene({ date: "2027-04-20" }), PHONE, async (page) => {
    const press = async (keys: string) => {
      for (const key of keys.split(" ")) await page.keyboard.press(key);
    };
    const stands = async () => [await title(page), await page.evaluate(() => (document.activeElement as HTMLElement).dataset.day)];
    await day(page, "2027-04-20").focus();
    await press("h");
    expect(await stands()).toEqual(["März 2027", "2027-03-10"]);
    await press("ArrowRight");
    expect(await stands()).toEqual(["März 2027", "2027-03-11"]);
    await press("j");
    expect(await stands()).toEqual(["April 2027", "2027-04-01"]);
    await rested(page);
    await press("ArrowRight");
    expect(await stands()).toEqual(["April 2027", "2027-04-02"]);
    // ten quick months, and back over all of them
    await press("j j j j j j j j j j");
    expect(await stands()).toEqual(["Februar 2028", "2028-02-01"]);
    await press("h k k");
    expect(await stands()).toEqual(["Januar 2027", "2027-01-01"]);
    // the wheel takes the week with the focus out of the band, and the next key still counts
    await rested(page);
    const box = (await page.locator(".k2-tcal-band").boundingBox())!;
    await page.mouse.move(box.x + 100, box.y + 100);
    for (let at = 0; at < 24; at++) {
      await page.mouse.wheel(0, 120);
      await page.waitForTimeout(40);
    }
    await rested(page);
    expect(await day(page, "2027-01-01").count()).toBe(0);
    await press("h");
    expect(await stands()).toEqual(["März 2027", "2027-03-10"]);
  });
  await pages.open(scene({ step: "week", date: "2027-04-20" }), PHONE, async (page) => {
    const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.day);
    await day(page, "2027-04-20").focus();
    const seen: unknown[] = [];
    for (const key of ["h", "ArrowRight", "j", "ArrowLeft", "k"]) {
      await page.keyboard.press(key);
      seen.push([key, await focused(), await page.locator(".k2-tcal-chosen h3").innerText()]);
    }
    expect(seen).toEqual([
      ["h", "2027-03-10", "Mittwoch, 10. März"],
      ["ArrowRight", "2027-03-11", "Donnerstag, 11. März"],
      ["j", "2027-03-18", "Donnerstag, 18. März"],
      ["ArrowLeft", "2027-03-17", "Mittwoch, 17. März"],
      ["k", "2027-03-10", "Mittwoch, 10. März"],
    ]);
  });
}, 40_000);

test("two fingers never zoom the page", async () => {
  await pages.open(scene(), { ...PHONE, touch: true }, async (page) => {
    // Browsers take what every element up to the page allows, and none here allows a pinch.
    const allows = await page.locator(".k2-tcal").evaluate((root) => getComputedStyle(root).touchAction);
    expect(allows).toBe("pan-x pan-y");
    if (browserName === "webkit") return;
    const cdp = await page.context().newCDPSession(page);
    const box = (await page.locator(".k2-tcal-band").boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await cdp.send("Input.synthesizePinchGesture", { x, y, scaleFactor: 2, gestureSourceType: "touch" });
    expect(await page.evaluate(() => visualViewport!.scale)).toBe(1);
    expect(await page.locator(".k2-tcal").getAttribute("data-step")).toBe("month");
  });
}, 20_000);

test("less motion: a page is there at once", async () => {
  await pages.open(scene(), { ...PHONE, reducedMotion: "reduce" }, async (page) => {
    await page.locator(".k2-tcal-arrow").last().click();
    // settled: without motion the page stands with the click
    expect(await top(page)).toEqual({ week: "2027-03-29", off: 0, weeks: 6 });
  });
}, 20_000);

test("the phone passes axe, light and dark", async () => {
  await pages.open(scene({ events: [...shopEvents(), ...signEvents()], checks: true }), PHONE, async (page) => {
    for (const key of ["2027-03-10", "2027-03-11"]) {
      await day(page, key).click();
      expect(await axeFaultsInBothThemes(page)).toEqual([]);
    }
  });
}, 40_000);

const DAY = "2027-03-10";
/** The open small window, whether it has the focus, whether it is inside of the page, and how far it is from what it belongs to. */
const standing = (page: Page, belongs: string) =>
  page.evaluate((belongs) => {
    const open = document.querySelector<HTMLElement>(".k2-tcal-window");
    if (!open) return "closed";
    const box = open.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    // The first that shows: the event or "+n more", else the day.
    const anchor = belongs
      .split(", ")
      .flatMap((one) => [...document.querySelectorAll<HTMLElement>(`.k2-tcal-area ${one}`)])
      .map((one) => one.getBoundingClientRect())
      .find(({ width, right, left }) => width > 0 && right > 0 && left < clientWidth);
    if (!anchor) return "nothing that it belongs to";
    const way = Math.hypot(
      Math.max(0, anchor.left - box.right, box.left - anchor.right),
      Math.max(0, anchor.top - box.bottom, box.top - anchor.bottom),
    );
    return {
      focus: open.contains(document.activeElement),
      inside: box.left >= 0 && box.top >= 0 && box.right <= clientWidth && box.bottom <= clientHeight,
      near: way <= 8 || way,
    };
  }, belongs);
const inCalendar = (page: Page) => page.evaluate(() => !!document.activeElement?.closest(".k2-tcal-area"));
const widen = async (page: Page, width: number) => {
  await page.setViewportSize({ width, height: 820 });
  await page.waitForFunction((width) => window.calendarPage.calendar!.size().width === width, width);
  // the picture comes in, and what it draws a frame later is there
  await page.waitForTimeout(300);
  await settled(page);
};
const THINGS = {
  card: { opens: '[data-entry="costs"]', belongs: `[data-entry="costs"], [data-day="${DAY}"]` },
  "list of a day": { opens: `[data-more="${DAY}"]`, belongs: `[data-more="${DAY}"]:not([data-day] *), [data-day="${DAY}"]` },
};
for (const step of ["month", "2weeks", "week", "day", "list"] as const) {
  test(`a card and the list of a day stay open at their place when the calendar gets narrow or wide: ${step}`, async () => {
    const wrong: string[] = [];
    for (const [thing, { opens, belongs }] of Object.entries(THINGS)) {
      for (const widths of [
        [1126, 500, 1126],
        [540, 600, 540],
      ]) {
        await pages.open(scene({ step, opens: true, omitted: { [DAY]: 3 } }), { width: widths[0]!, height: 820 }, async (page) => {
          await page.locator(`.k2-tcal-area ${opens}`).first().click();
          // later than what a movement that is still under way would take along
          await page.waitForTimeout(300);
          for (const [at, width] of widths.entries()) {
            if (at > 0) await widen(page, width);
            const seen = JSON.stringify(await standing(page, belongs));
            if (seen !== '{"focus":true,"inside":true,"near":true}') wrong.push(`${thing} ${widths.slice(0, at + 1).join("→")}: ${seen}`);
          }
          await page.keyboard.press("Escape");
          if ((await page.locator(".k2-tcal-window").count()) || !(await inCalendar(page))) wrong.push(`${thing} ${widths}: Escape`);
        });
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);
}

test("a list that someone scrolled down keeps its place and its card when the calendar gets narrow or wide", async () => {
  await pages.open(scene({ step: "list", opens: true, events: manyEvents(600) }), { width: 1126, height: 820 }, async (page) => {
    await page.locator(".k2-tcal-list").evaluate((list) => list.scrollTo(0, 900));
    await page.waitForTimeout(400);
    const id = await page.locator(".k2-tcal-list").evaluate((list) => {
      const { top } = list.getBoundingClientRect();
      const shows = [...list.querySelectorAll<HTMLElement>("[data-entry]")].filter((one) => one.getBoundingClientRect().top > top + 40);
      shows[0]!.click();
      return shows[0]!.dataset.entry!;
    });
    await page.waitForTimeout(300);
    for (const width of [500, 1126, 540]) {
      await widen(page, width);
      expect([width, await standing(page, `[data-entry="${id}"]`)]).toEqual([width, { focus: true, inside: true, near: true }]);
      expect(await page.locator(".k2-tcal-list").evaluate((list) => list.scrollTop)).toBeGreaterThan(300);
    }
  });
}, 30_000);

test("the list of a day whose button is gone stays inside of a page that gets narrow, and gives the focus back", async () => {
  await pages.open(scene({ step: "list", opens: true, omitted: { [DAY]: 3 } }), { width: 1126, height: 820 }, async (page) => {
    const button = page.locator(`.k2-tcal-list [data-more="${DAY}"]`);
    await button.click();
    await page.waitForTimeout(300);
    await page.evaluate(() => window.calendarPage.setOmitted(undefined));
    await button.waitFor({ state: "detached" });
    await widen(page, 320);
    const box = (await page.locator(".k2-tcal-window").boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    await page.keyboard.press("Escape");
    expect(await inCalendar(page)).toBe(true);
  });
}, 20_000);

/** One notch of the wheel over the picture, and not over the window. */
const turnWheel = async (page: Page) => {
  await settled(page);
  const at = await page.locator(".k2-tcal-area :is(.k2-tcal-band, .k2-tcal-hours-scroll, .k2-tcal-list)").evaluate((one) => {
    const { left, right, top, bottom } = one.getBoundingClientRect();
    for (let y = bottom - 12; y > top; y -= 12)
      for (let x = right - 24; x > left; x -= 24) if (one.contains(document.elementFromPoint(x, y))) return { x, y };
    throw new Error("the window covers everything");
  });
  await page.mouse.move(at.x, at.y);
  await page.mouse.wheel(0, 120);
};
const closes = (page: Page) =>
  page
    .locator(".k2-tcal-window")
    .waitFor({ state: "detached", timeout: 1500 })
    .then(
      () => true,
      () => false,
    );
const resized = async (page: Page, size: { width: number; height: number }) => {
  await page.setViewportSize(size);
  await page.waitForFunction(({ width, height }) => {
    const known = window.calendarPage.calendar!.size();
    return known.width === width && known.height === height;
  }, size);
  await page.waitForTimeout(400);
};
for (const step of ["month", "week", "day", "list"] as const) {
  for (const [thing, { opens }] of Object.entries(THINGS)) {
    test(`the first notch of the wheel after another size closes the ${thing}: ${step}`, async () => {
      const wrong: string[] = [];
      const events = [...shopEvents(), ...manyEvents(400)];
      for (const [width, height] of [
        [1000, 820],
        [500, 820],
        [1126, 760],
      ] as const) {
        for (const when of ["before", "after"]) {
          await pages.open(scene({ step, opens: true, events, omitted: { [DAY]: 3 } }), { width: 1126, height: 820 }, async (page) => {
            const open = page.locator(`.k2-tcal-area ${opens}`).first();
            if (when === "after") await resized(page, { width, height });
            // in a full month or a small one the event stands behind "+n more" or is a dot
            if (!(await open.count())) return;
            await open.click();
            await page.locator(".k2-tcal-window").waitFor();
            await page.waitForTimeout(300);
            if (when === "before") await resized(page, { width, height });
            const name = `opened ${when} ${width}x${height}`;
            if (!(await page.locator(".k2-tcal-window").count())) wrong.push(`${name}: closed too early`);
            await turnWheel(page);
            if (!(await closes(page))) wrong.push(`${name}: still open`);
          });
        }
      }
      expect(wrong).toEqual([]);
    }, 60_000);
  }
}

/** The list or the hours scrolled down to `to`, with the card of the first event that shows. */
const cardFurtherDown = async (page: Page, to: number, scrolls = ".k2-tcal-list") => {
  const list = page.locator(scrolls);
  await list.evaluate((one, top) => one.scrollTo({ top }), to);
  await page.waitForTimeout(400);
  await list.evaluate((one) => {
    const { top } = one.getBoundingClientRect();
    [...one.querySelectorAll<HTMLElement>("[data-entry]")].find((entry) => entry.getBoundingClientRect().top > top + 40)!.click();
  });
  await page.locator(".k2-tcal-window").waitFor();
  // nobody turns a wheel in these tests, so only a picture that rested for a second closes it
  await page.waitForTimeout(1100);
};
test("new events above the picture of a list leave its card open, and the next scroll closes it", async () => {
  await pages.open(scene({ step: "list", opens: true, events: manyEvents(600) }), { width: 1126, height: 820 }, async (page) => {
    await cardFurtherDown(page, 900);
    const early = Array.from({ length: 5 }, (_, at) => ({ id: `new${at}`, title: "Neu", start: `${DAY}T06:00`, end: `${DAY}T07:00` }));
    await page.evaluate((events) => window.calendarPage.setEvents(events), [...manyEvents(600), ...early]);
    await page.waitForTimeout(400);
    expect(await page.locator(".k2-tcal-window").count()).toBe(1);
    // a single scroll in every browser, as from someone who pulls the scrollbar
    await page.locator(".k2-tcal-list").evaluate((one) => one.scrollBy(0, 120));
    expect(await closes(page)).toBe(true);
  });
}, 20_000);

const LATE = { id: "late", title: "Spätschicht", start: `${DAY}T21:30`, end: `${DAY}T22:30` };
// The browser rolls these back then, and WebKit says so before the calendar has heard of its new size.
for (const [step, events, scrolls] of [
  ["list", manyEvents(100), ".k2-tcal-list"],
  ["week", [LATE], ".k2-tcal-hours-scroll"],
  ["day", [LATE], ".k2-tcal-hours-scroll"],
] as const) {
  test(`at its end the picture gets higher, its card stays open, and the next scroll closes it: ${step}`, async () => {
    await pages.open(scene({ step, opens: true, events: [...events] }), { width: 1126, height: 500 }, async (page) => {
      await cardFurtherDown(page, 100_000, scrolls);
      const top = () => page.locator(scrolls).evaluate((one) => one.scrollTop);
      const before = await top();
      await resized(page, { width: 1126, height: 640 });
      await settled(page);
      expect(await top()).toBeLessThan(before);
      expect(await page.locator(".k2-tcal-window").count()).toBe(1);
      await page.locator(scrolls).evaluate((one) => one.scrollBy(0, -120));
      expect(await closes(page)).toBe(true);
    });
  }, 20_000);
}

test("an event from the list of a phone goes to the day where it is put down, also from the middle of several days", async () => {
  const trip = { id: "trip", title: "Messe", start: "2027-03-09", end: "2027-03-12", allDay: true };
  const one = { id: "one", title: "Termin", start: `${DAY}T09:00`, end: `${DAY}T10:00` };
  for (const [id, days] of [
    ["one", ["2027-03-17"]],
    // The list is the one of its second day, so its second day goes there.
    ["trip", ["2027-03-16", "2027-03-17", "2027-03-18"]],
  ] as const) {
    await pages.open(scene({ events: [trip, one], edits: "apply" }), PHONE, async (page) => {
      const { x, y, width, height } = (await day(page, "2027-03-17").boundingBox())!;
      await drag(page, await inside(page, id, 60), { x: x + width / 2, y: y + height / 2 });
      const seen: string[] = [];
      for (let date = 8; date <= 21; date++) {
        const key = `2027-03-${String(date).padStart(2, "0")}`;
        await day(page, key).click();
        await settled(page);
        if (await entry(page, id).count()) seen.push(key);
      }
      expect(seen).toEqual([...days]);
    });
  }
}, 30_000);

test("nothing in the list and in the year looks as if it could be picked up, and nothing can", async () => {
  await pages.open(scene({ step: "list", edits: "wait" }), { width: 1126, height: 820 }, async (page) => {
    const signs = () => page.locator(".k2-tcal-area :is([data-movable], [data-grip])").count();
    expect(await signs()).toBe(0);
    const from = await inside(page, "costs", 60);
    await drag(page, from, { x: from.x, y: from.y + 120 });
    expect([await changes(page), await leftovers(page)]).toEqual([[], []]);
    await page.evaluate(() => window.calendarPage.setPlace({ step: "year", date: "2027-03-10" }));
    await page.locator(".k2-tcal-year").waitFor();
    expect(await signs()).toBe(0);
    // the same events in a month can
    await page.evaluate(() => window.calendarPage.setPlace({ step: "month", date: "2027-03-10" }));
    // The month opens bare, and its events come in the frames after that.
    await page.locator(".k2-tcal-weeks .k2-tcal-entry").first().waitFor();
    expect(await signs()).toBeGreaterThan(0);
  });
}, 20_000);
