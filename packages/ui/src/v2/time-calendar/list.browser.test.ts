import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { hoverInPlace, launchHookMs, pressAcrossRebuild, settled } from "../../../test/browser";
import { manyEvents, shopEvents, signEvents } from "../../../test/time-calendar-events";
import { axeFaultsInBothThemes, type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import { dayOfKey, keyOfDay } from "./days";
import type { TimeCalendarLoad } from "./types";

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const scene = (rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  step: "list",
  date: "2027-03-10",
  events: shopEvents(),
  ...rest,
});
const step = (page: Page) => page.locator(".k2-tcal").getAttribute("data-step");
const days = (page: Page) => page.locator("[data-list-day]").evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.listDay!));
const line = (one: Element) => (one as HTMLElement).innerText.replace(/\s+/g, " ").trim();
const entries = (page: Page, key: string) =>
  page
    .locator(`[data-list-day="${key}"] [data-entry]`)
    .evaluateAll((all) => all.map((one) => (one as HTMLElement).innerText.replace(/\s+/g, " ").trim()));
const foot = (page: Page) => page.locator(".k2-tcal-list > p").innerText();
const toEnd = (page: Page) =>
  page.locator(".k2-tcal-list").evaluate((list) => list.scrollTo({ top: list.scrollHeight, behavior: "instant" }));
const picture = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      ".k2-tcal-list :is(h3 span, b, small, .k2-tcal-entry, .k2-tcal-title, .k2-tcal-time, .k2-tcal-place, p)",
    ),
  ]
    .map((one) => ({ text: one.innerText.replace(/\s+/g, " ").trim(), box: one.getBoundingClientRect() }))
    .filter(({ box }) => box.top < innerHeight)
    .map(({ text, box }) => `${text} ${[box.left, box.top, box.width, box.height].map(Math.round).join(" ")}`);

test("the list starts today, shows only days with entries, and says until when a bar goes on", async () => {
  let server: string[] = [];
  await pages.open(
    scene({ date: "2027-08-01" }),
    WIDE,
    async (page) => {
      expect(await page.evaluate(picture)).toEqual(server);
      expect(server.length).toBeGreaterThan(30);
      expect((await days(page)).slice(0, 6)).toEqual(["2027-03-10", "2027-03-11", "2027-03-12", "2027-03-13", "2027-03-15", "2027-03-19"]);
      expect(await page.locator('[data-list-day="2027-03-10"] h3').evaluate(line)).toBe("10 Heute März");
      expect(await page.locator('[data-list-day="2027-03-11"] h3').evaluate(line)).toBe("11 Morgen März");
      expect(await page.locator('[data-list-day="2027-03-15"] h3').evaluate(line)).toBe("15 Montag März");
      expect(await entries(page, "2027-03-10")).toEqual([
        "Angebote einholen",
        "09:30–11:00 Kalkulation für den Herbst",
        "16:00–16:30 Gespräch mit der Druckerei Telefon",
      ]);
      expect(await entries(page, "2027-03-11")).toEqual(["Ferien bis Mi, 17. März", "13:00–15:30 Stand skizzieren Werkstatt"]);
      expect(await page.locator(".k2-tcal-heading").innerText()).toStartWith("Nächste Termine");
      // everything there is was given, so the calendar knows the end
      await toEnd(page);
      expect((await days(page)).at(-1)).toBe("2027-04-19");
      expect(await foot(page)).toBe("Danach ist nichts mehr geplant.");
    },
    {
      early: async (page) => {
        server = await page.evaluate(picture);
      },
    },
  );
}, 20_000);

test("the button and every step lead back, and pressing a day opens it", async () => {
  await pages.open(scene({ step: "3weeks" }), WIDE, async (page) => {
    const button = page.locator(".k2-tcal-list-button");
    await button.click();
    expect([await step(page), await button.getAttribute("aria-pressed")]).toEqual(["list", "true"]);
    await button.click();
    expect(await step(page)).toBe("3weeks");
    await button.click();
    await page.locator('.k2-tcal-step[data-step="year"]').click();
    expect(await step(page)).toBe("year");
    await button.click();
    await page.locator('[data-open-day="2027-03-19"]').click();
    expect(await step(page)).not.toBe("list");
    await page.locator('.k2-tcal-area [data-day="2027-03-19"]').first().waitFor();
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.day)).toBe("2027-03-19");
  });
}, 20_000);

test("it draws a few days, draws on while someone scrolls, and Today goes back up", async () => {
  await pages.open(scene({ events: manyEvents(3000) }), WIDE, async (page) => {
    const first = (await days(page)).length;
    expect(first).toBeLessThanOrEqual(12);
    await page.locator(".k2-tcal-list [data-entry]").first().click();
    expect(await page.locator(".k2-tcal-window").count()).toBe(1);
    await page.keyboard.press("Escape");
    await hoverInPlace(page.locator(".k2-tcal-list"));
    for (let at = 0; at < 10; at++) await page.mouse.wheel(0, 2500);
    await page.waitForFunction((count) => document.querySelectorAll("[data-list-day]").length > count, first);
    const seen = await days(page);
    expect(seen).toEqual(seen.map((_, at) => keyOfDay(dayOfKey("2027-03-10") + at)));
    await page.locator(".k2-tcal-today").click();
    await page.waitForFunction(() => document.querySelector(".k2-tcal-list")!.scrollTop === 0);
  });
}, 20_000);

test("Today is quiet at the top of the list, and gray once someone scrolled away from it", async () => {
  await pages.open(scene({ events: manyEvents(3000) }), WIDE, async (page) => {
    const today = page.locator(".k2-tcal-today");
    const here = () => page.evaluate(() => document.querySelector(".k2-tcal-today")!.hasAttribute("data-here"));
    const scrollTo = (to: number) => page.locator(".k2-tcal-list").evaluate((list, top) => list.scrollTo({ top, behavior: "instant" }), to);
    const turns = (quiet: boolean) =>
      page.waitForFunction((value) => document.querySelector(".k2-tcal-today")!.hasAttribute("data-here") === value, quiet);
    expect(await here()).toBe(true);
    await scrollTo(900);
    await turns(false);
    await scrollTo(0);
    await turns(true);
    await scrollTo(900);
    await turns(false);
    await today.click();
    await turns(true);
    // it belongs to the list alone
    await scrollTo(900);
    await turns(false);
    await page.locator('.k2-tcal-step[data-step="month"]').click();
    expect(await here()).toBe(true);
  });
}, 20_000);

test("all titles begin at the same place, with short and long times of every kind, large and on a phone", async () => {
  const at = (id: string, start: string, end?: string, rest = {}) => ({
    id,
    title: `Termin ${id}`,
    start: `2027-03-${start}`,
    ...(end && { end: `2027-03-${end}` }),
    ...rest,
  });
  const events = [
    at("short", "10T09:00", "10T10:00"),
    at("wide", "10T10:30", "10T22:30"),
    at("night", "10T22:30", "11T01:00"),
    at("noon", "10T12:30", "10T13:30"),
    at("ones", "10T11:11", "10T11:41"),
    at("point", "10T16:00"),
    at("task", "10T14:00", undefined, { kind: "task" as const }),
    at("day-task", "10", undefined, { kind: "task" as const }),
    at("over", "09T20:00", "10T10:30"),
    at("later", "12T09:30", "12T10:15"),
  ];
  const wrong: unknown[] = [];
  for (const locale of ["de", "en"]) {
    for (const [step, width] of [
      ["list", 1126],
      ["list", 390],
      ["month", 390],
    ] as const) {
      await pages.open(scene({ step, locale, events, checks: true }), { width, height: 900 }, async (page) => {
        const seen = await page.locator('[data-look="row"]:not([data-bar])').evaluateAll((all) =>
          all.map((one) => {
            const [title, time] = [".k2-tcal-title", ".k2-tcal-time"].map((name) => one.querySelector(name)!.getBoundingClientRect());
            const text = document.createRange();
            text.selectNodeContents(one.querySelector(".k2-tcal-time")!);
            return {
              id: (one as HTMLElement).dataset.entry,
              left: Math.round(title!.left * 10) / 10,
              begins: Math.round(time!.left * 10) / 10,
              tight: text.getBoundingClientRect().right > title!.left - 5,
              apart: / [AP]M/.test(one.querySelector(".k2-tcal-time")!.textContent!),
              lines: Math.round(text.getBoundingClientRect().height / 22) || 1,
            };
          }),
        );
        expect(seen.length).toBeGreaterThanOrEqual(step === "list" ? 9 : 8);
        const [first] = seen;
        const off = seen.filter((one) => one.left !== first!.left || one.begins !== first!.begins || one.tight || one.apart);
        // Only a time that goes on past noon or midnight takes two lines, and only on a phone.
        const long = seen.filter(({ lines }) => lines > 1).map(({ id }) => id);
        expect({ locale, width, long: long.sort() }).toEqual({
          locale,
          width,
          long: locale === "en" && width < 560 ? ["night", "wide"] : [],
        });
        if (off.length > 0) wrong.push({ locale, step, width, first, off });
      });
    }
  }
  expect(wrong).toEqual([]);
}, 40_000);

test("the place gives way to the title, whose words break only when one is wider than all of the room", async () => {
  const places = ["Main building, second floor, room 12", "Besprechungsraum im Nebengebäude an der Straße"];
  const titles = ["Lunch", "Mittagessen", "Abstimmung", "Kalkulation für den Herbst", "Donaudampfschifffahrtsgesellschaftskapitänsmütze"];
  const events = titles.flatMap((title, at) =>
    places.map((place, other) => ({
      id: `${at}-${other}`,
      title,
      start: `2027-03-1${at}T09:30`,
      end: `2027-03-1${at}T10:15`,
      lines: [place],
    })),
  );
  const bar = { id: "bar", title: "Ferien im Frühling", start: "2027-03-20", end: "2027-03-28", lines: [places[1]!] };
  for (const locale of ["de", "en"]) {
    for (const width of [390, 320]) {
      await pages.open(scene({ locale, events: [...events, bar] }), { width, height: 1400 }, async (page) => {
        const rows = await page.locator(".k2-tcal-list [data-entry]").evaluateAll((all) =>
          all.map((one) => {
            const [title, place] = [".k2-tcal-title", ".k2-tcal-place"].map((name) => one.querySelector<HTMLElement>(name)!);
            const text = [...title!.childNodes].find((node) => node.nodeType === Node.TEXT_NODE)!;
            const broken = [...text.textContent!.matchAll(/\S+/g)].filter(({ 0: word, index }) => {
              const range = document.createRange();
              range.setStart(text, index);
              range.setEnd(text, index + word.length);
              return new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size > 1;
            });
            return {
              title: text.textContent!,
              broken: broken.length > 0,
              lines: Math.round(title!.getBoundingClientRect().height / 22),
              place: place!.getBoundingClientRect().width,
              over: one.scrollWidth - one.clientWidth,
            };
          }),
        );
        expect(rows.length).toBe(11);
        const wrong = rows.filter(({ title, broken, lines, place, over }) => {
          const endless = title === titles.at(-1);
          // a second line only once nothing of the place is left
          return broken !== endless || over > 0 || (lines > 1 && place > 1) || (title === "Lunch" && place < 40);
        });
        expect({ locale, width, wrong }).toEqual({ locale, width, wrong: [] });
        expect(await page.locator(".k2-tcal-list").evaluate((list) => list.scrollWidth - list.clientWidth)).toBe(0);
      });
    }
  }
}, 40_000);

test("times above each other have digits of one width, and the date at the end of a bar has normal ones", async () => {
  for (const [step, width] of [
    ["list", 1126],
    ["list", 390],
    ["month", 390],
  ] as const) {
    await pages.open(scene({ step, date: "2027-03-11" }), { width, height: 820 }, async (page) => {
      const digits = (id: string) =>
        page.locator(`[data-look="row"][data-entry="${id}"] .k2-tcal-time`).evaluate((time) => getComputedStyle(time).fontVariantNumeric);
      expect([step, width, await digits("holidays"), await digits("sketch")]).toEqual([step, width, "normal", "tabular-nums"]);
    });
  }
}, 20_000);

test("when all events were given, no gap is too long to show what comes after it", async () => {
  const far = (id: string, day: string) => ({ id, title: "Fern", start: `${day}T10:00`, end: `${day}T11:00` });
  const cases: { what: string; scene: CalendarScene; last: string; first: string }[] = [
    {
      what: "in the middle",
      scene: { events: [...shopEvents(), far("a", "2029-01-10")] },
      first: "2027-03-10",
      last: "2029-01-10",
    },
    {
      what: "at the start",
      scene: { events: [far("a", "2029-01-10"), far("b", "2029-01-12"), far("c", "2031-05-02")] },
      first: "2029-01-10",
      last: "2031-05-02",
    },
    { what: "before the only one", scene: { events: [far("a", "2029-01-10")] }, first: "2029-01-10", last: "2029-01-10" },
    { what: "before a counted one", scene: { events: [], omitted: { "2029-01-10": 2 } }, first: "2029-01-10", last: "2029-01-10" },
  ];
  for (const { what, scene: rest, first, last } of cases) {
    let early: string[] = [];
    await pages.open(
      scene(rest),
      WIDE,
      async (page) => {
        await toEnd(page);
        await page.waitForFunction((key) => document.querySelector(`[data-list-day="${key}"]`), last);
        const shown = await days(page);
        expect({ what, early: early[0], first: shown[0], last: shown.at(-1) }).toEqual({ what, early: first, first, last });
        expect(await foot(page)).toBe("Danach ist nichts mehr geplant.");
        // the page hears how far the picture reaches
        const until = `2027-03-10 ${keyOfDay(dayOfKey(last) + 1)}`;
        await page.waitForFunction((range) => window.calendarPage.ranges.at(-1) === range, until);
      },
      {
        early: async (page) => {
          early = await days(page);
        },
      },
    );
  }
}, 40_000);

test('"+n more" opens the day where the button is, and the focus comes back to it', async () => {
  for (const width of [1126, 390]) {
    await pages.open(scene({ omitted: { "2027-03-13": 2 } }), { width, height: 820 }, async (page) => {
      const more = page.locator('[data-list-day="2027-03-13"] [data-more]');
      expect(await more.innerText()).toBe("+2 weitere");
      await more.click();
      const window = page.locator('.k2-tcal-window[data-kind="day"]');
      expect(await window.locator("h4").innerText()).toBe("Samstag, 13. März");
      const known = await window.locator("[data-entry]").count();
      await settled(page);
      const [button, box] = [(await more.boundingBox())!, (await window.boundingBox())!];
      expect({
        width,
        beside: Math.abs(button.x - 8 - box.x) <= 1,
        above: box.y <= button.y,
        below: box.y + box.height > button.y,
      }).toEqual({
        width,
        beside: true,
        above: true,
        below: true,
      });
      const at = (id: string, title: string) => ({ id, title, start: "2027-03-13T17:00", end: "2027-03-13T18:00" });
      await page.evaluate((events) => globalThis.window.calendarPage.days[0]!.answer(events), [at("one", "Eins"), at("two", "Zwei")]);
      await page.waitForFunction(
        () => document.querySelectorAll('.k2-tcal-window :is([data-entry="one"], [data-entry="two"])').length === 2,
      );
      expect(await window.locator("[data-entry]").count()).toBe(known + 2);
      await page.keyboard.press("Escape");
      expect(await window.count()).toBe(0);
      expect(await more.evaluate((button) => button === document.activeElement)).toBe(true);
    });
  }
}, 20_000);

test("scrolling closes the card, and a click counts when new data arrives before letting go", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const window = page.locator(".k2-tcal-window");
    const later = shopEvents().map((event) => (event.id === "costs" ? { ...event, title: "Kalkulation neu" } : event));
    await pressAcrossRebuild(page, page.locator('.k2-tcal-list [data-entry="costs"]'), () =>
      page.evaluate((next) => globalThis.window.calendarPage.setEvents(next), later),
    );
    expect(await window.locator("h4").innerText()).toBe("Kalkulation neu");
    // nobody turns a wheel here, so only a picture that rested for a second closes it
    await page.waitForTimeout(1100);
    await page.locator(".k2-tcal-list").evaluate((list) => {
      list.scrollTop = 60;
    });
    await page.waitForFunction(() => !document.querySelector(".k2-tcal-window"));
  });
}, 20_000);

/** Answers every question of the calendar at once, as an application whose server has nothing more would. */
const answerAll = (page: Page) =>
  page.evaluate(() => {
    const { calendarPage } = window;
    const known = ({ from, to }: { from: string; to: string }): TimeCalendarLoad => ({ from, to, state: "loaded" });
    const loaded: TimeCalendarLoad[] = [known({ from: "2027-03-10", to: "2027-05-05" })];
    let seen = 0;
    const answer = () => {
      const { needs } = calendarPage;
      if (needs.length > seen) {
        for (const { range } of needs.slice(seen)) {
          const [from, to] = range.split(" ") as [string, string];
          loaded.push(known({ from, to }));
        }
        seen = needs.length;
        calendarPage.setLoad([...loaded]);
      }
      Reflect.set(window, "answering", setTimeout(answer, 20));
    };
    answer();
  });

test("it loads on in blocks and never claims an end that nobody told it", async () => {
  const load: TimeCalendarLoad[] = [{ from: "2027-03-10", to: "2027-05-05", state: "loaded" }];
  await pages.open(scene({ load }), WIDE, async (page) => {
    await toEnd(page);
    await page.waitForFunction(() => window.calendarPage.needs.length === 1);
    expect(await page.evaluate(() => window.calendarPage.needs[0]!.range)).toBe("2027-05-05 2027-06-30");
    expect(await foot(page)).toBe("lädt …");
    // it goes on looking for a year, and then says how far it has looked
    await answerAll(page);
    await page.waitForFunction(() => document.querySelector(".k2-tcal-list > p")?.textContent?.startsWith("Bis "), undefined, {
      timeout: 8000,
    });
    const asked = await page.evaluate(() => window.calendarPage.needs.length);
    expect(asked).toBeLessThanOrEqual(7);
    expect(await foot(page)).toMatch(/^Bis \d+\. \S+ 2028 ist nichts mehr geplant\. Weiter suchen$/);
    await page.getByRole("button", { name: "Weiter suchen" }).click();
    await page.waitForFunction((before) => window.calendarPage.needs.length > before, asked);
  });
  // told by the application, it asks for nothing after the last day
  await pages.open(scene({ load, lastDay: "2027-04-19" }), WIDE, async (page) => {
    await toEnd(page);
    await page.waitForTimeout(400);
    expect(await foot(page)).toBe("Danach ist nichts mehr geplant.");
    expect(await page.evaluate(() => window.calendarPage.needs.length)).toBe(0);
  });
}, 40_000);

test("what did not load is said with a way to try again, and an empty list says so", async () => {
  const load: TimeCalendarLoad[] = [
    { from: "2027-03-10", to: "2027-03-20", state: "loaded" },
    { from: "2027-03-20", to: "2027-05-05", state: "failed" },
  ];
  await pages.open(scene({ load }), WIDE, async (page) => {
    await toEnd(page);
    expect(await page.locator('.k2-tcal-list [role="alert"]').innerText()).toBe("Die nächsten Tage wurden nicht geladen. Erneut");
    await page.locator(".k2-tcal-list").getByRole("button", { name: "Erneut" }).click();
    await page.waitForFunction(() => window.calendarPage.needs.length === 1);
  });
  await pages.open(scene({ events: [] }), WIDE, async (page) => {
    expect(await foot(page)).toBe("Ab heute ist nichts geplant.");
  });
}, 20_000);

test("the list passes axe, light and dark, and nothing sticks out on a narrow page", async () => {
  const long = {
    id: "long",
    title: `Ein Titel ohne Ende ${"unzertrennbar".repeat(8)}`,
    start: "2027-03-10T11:00",
    end: "2027-03-10T12:00",
    lines: ["Ein langer Ort mit vielen Worten und noch mehr davon"],
  };
  await pages.open(scene({ events: [...shopEvents(), ...signEvents(), long], checks: true }), WIDE, async (page) => {
    for (const width of [1126, 600, 390, 320]) {
      await page.setViewportSize({ width, height: 820 });
      await settled(page);
      const over = await page.locator(".k2-tcal-list").evaluate((list) => list.scrollWidth - list.clientWidth);
      expect({ width, over }).toEqual({ width, over: 0 });
    }
    expect(await axeFaultsInBothThemes(page)).toEqual([]);
    await page.setViewportSize(WIDE);
    expect(await axeFaultsInBothThemes(page)).toEqual([]);
  });
}, 60_000);
