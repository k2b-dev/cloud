import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, launchHookMs, pressAcrossRebuild, settled, touchTargetMin } from "../../../test/browser";
import { type CalendarPages, calendarPages, swing, swingUnevenly, swingWithHangs } from "../../../test/time-calendar-page";
import { dayOfKey, keyOfDay } from "./days";
import { SCALE } from "./steps";

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const wide = { width: 1126 };
const step = (page: Page) => page.locator(".k2-tcal").getAttribute("data-step");
const from = (page: Page) => page.locator("[data-from]").getAttribute("data-from");
const title = (page: Page) => page.locator(".k2-tcal-heading").innerText();
const stepAt = async (page: Page, name: string) => {
  const box = (await page.locator(`.k2-tcal-step[data-step="${name}"]`).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
/**
 * Waits until nothing glides and the application has heard of it. The loop stands in the page, because `waitForFunction`
 * takes the promise of an async condition for a yes and never asks again.
 */
const rested = async (page: Page) => {
  await page.evaluate(async () => {
    const at = () => {
      const pages = document.querySelector<HTMLElement>(".trial-pages");
      const rows = document.querySelector<HTMLElement>(".trial-rows");
      const animations = document.getAnimations().filter((animation) => animation.timeline === document.timeline).length;
      const moving = pages?.dataset.gliding !== undefined || animations > 0;
      return { moving, place: [pages?.scrollLeft, pages?.scrollTop, rows?.style.cssText].join() };
    };
    for (let tries = 0; tries < 40; tries++) {
      const before = at();
      await new Promise((done) => setTimeout(done, 200));
      const now = at();
      if (!before.moving && !now.moving && before.place === now.place) return;
    }
    throw new Error(`the calendar never rested: ${JSON.stringify(at())}`);
  });
  await settled(page);
};
/** The page that shows, with how far it is from its place. */
const shown = (page: Page) =>
  page.locator(".trial-pages").evaluate((element) => {
    const [at, size] =
      element.getAttribute("data-axis") === "y" ? [element.scrollTop, element.clientHeight] : [element.scrollLeft, element.clientWidth];
    const nearest = Math.round(at / size);
    return [element.children[nearest]!.textContent, Math.abs(at - nearest * size) < 1];
  });
/** Everything of the head and the picture that someone can see, with its place. */
const visible = () =>
  [...document.querySelectorAll(".k2-tcal :is(h2, small, button, .k2-tcal-slider, .k2-tcal-area, [data-plain], .trial-rows)")].flatMap(
    (element) => {
      const box = element.getBoundingClientRect();
      // The week behind the title that found no room lies below the edge of its line.
      const line = element.closest(".k2-tcal-heading")?.getBoundingClientRect();
      if (!box.width || !box.height || (line && box.top >= line.bottom)) return [];
      const text = element.matches("h2, small, button") ? (element as HTMLElement).innerText : element.className;
      return [`${text} ${[box.left, box.top, box.width, box.height].map((value) => Math.round(value * 10) / 10).join(" ")}`];
    },
  );

test("the first picture of the server is the one the browser goes on with, at every width and in both languages", async () => {
  const scenes = [
    { width: 1440, step: "month" },
    { width: 1126, step: "week" },
    { width: 1126, step: "3weeks" },
    { width: 800, step: "year" },
    // Not a long month: what is cut off here until the browser has measured it, the server cannot know.
    { width: 600, step: "week", date: "2027-05-12" },
    { width: 390, step: "month" },
    { width: 390, step: "3weeks" },
    { width: 390, step: "week" },
  ] as const;
  for (const locale of ["de", "en"]) {
    for (const { width, ...scene } of scenes) {
      const { step } = scene;
      let server: string[] = [];
      await pages.open(
        { locale, ...scene },
        { width },
        async (page) => {
          expect({ locale, width, step, seen: await page.evaluate(visible) }).toEqual({ locale, width, step, seen: server });
          expect(server.length).toBeGreaterThan(5);
        },
        {
          early: async (page) => {
            server = await page.evaluate(visible);
          },
        },
      );
    }
  }
}, 60_000);

test("the server draws the days the browser goes on with, wherever the address says that the picture begins", async () => {
  /** The view that shows with its first day, the title where the server knows its length, whether "Today" is quiet, and the step that looks chosen. */
  const picture = () => {
    const shows = (element: Element) => element.getBoundingClientRect().width > 0;
    const view = [...document.querySelectorAll("[data-from], [data-plain]")].filter(shows);
    const slider = document.querySelector(".k2-tcal-slider")!;
    const steps = [...document.querySelectorAll<HTMLElement>(".k2-tcal-step")].filter(shows);
    const white = (step: HTMLElement) =>
      slider.hasAttribute("data-placed") ? step.ariaChecked === "true" : getComputedStyle(step).boxShadow !== "none";
    return {
      first: view.map((element) => element.getAttribute("data-from") ?? element.textContent),
      // From 560 to 760 px a long month can have no room, which only the browser measures.
      title:
        innerWidth >= 560 && innerWidth < 760
          ? []
          : [...document.querySelectorAll<HTMLElement>(".k2-tcal-heading h2")].filter(shows).map((element) => element.innerText),
      quiet: getComputedStyle(document.querySelector(".k2-tcal-today")!).backgroundColor === "rgba(0, 0, 0, 0)",
      chosen: steps.filter(white).map((step) => step.dataset.step),
    };
  };
  const cases = [390, 559, 560, 744, 1126].flatMap((width) =>
    (["day", "week", "2weeks", "3weeks", "4weeks", "month", "year", "list"] as const).flatMap((step) => {
      // From 560 px on the server draws a step that has no room there yet, because only a phone has a picture of its own.
      if (width === 560 && ["day", "2weeks", "3weeks", "4weeks"].includes(step)) return [];
      return [undefined, "2027-02-10", "2027-03-31", "2027-06-14"].map((from) => ({ width, step, from }));
    }),
  );
  let next = 0;
  const work = async () => {
    for (let at = next++; at < cases.length; at = next++) {
      const { width, ...scene } = cases[at]!;
      let server: unknown;
      await pages.open(
        { ...scene, date: "2027-03-10" },
        { width },
        async (page) =>
          expect({ width, ...scene, ...(await page.evaluate(picture)) }).toEqual({
            width,
            ...scene,
            ...(server as ReturnType<typeof picture>),
          }),
        {
          early: async (page) => {
            server = await page.evaluate(picture);
          },
        },
      );
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  // The cases that people met: a phone goes on where they had rolled to.
  for (const [step, from] of [
    ["month", "2027-05-31"],
    ["week", "2027-06-14"],
  ] as const) {
    let first: unknown;
    await pages.open({ step, from, date: "2027-03-10" }, { width: 390 }, async () => {}, {
      early: async (page) => {
        first = (await page.evaluate(picture)).first;
      },
    });
    expect([step, first]).toEqual([step, [from]]);
  }
}, 180_000);

test("a new page with the place that was told last shows what stood there, also when the chosen step had no room", async () => {
  /** Nothing but what the person sees: the first day and the title. */
  const seen = () => {
    const shows = (element: Element) => element.getBoundingClientRect().width > 0;
    return {
      first: [...document.querySelectorAll("[data-from], [data-plain]")]
        .filter(shows)
        .map((element) => element.getAttribute("data-from") ?? element.textContent),
      title: [...document.querySelectorAll<HTMLElement>(".k2-tcal-heading h2")].filter(shows).map((element) => element.innerText),
    };
  };
  const sizes = [
    { width: 390, height: 844 },
    { width: 700, height: 900 },
    { width: 844, height: 390 },
    { width: 1440, height: 900 },
  ];
  const cases = sizes.flatMap((size) => SCALE.map((step) => ({ step, size })));
  const comeBack = async ({ step, size }: (typeof cases)[number]) => {
    const start = { step, date: "2027-03-10" };
    const rolled = {
      told: start as typeof start & { from?: string },
      before: { first: [""], title: [""] } as ReturnType<typeof seen>,
      room: true,
    };
    await pages.open(start, size, async (page) => {
      await page.evaluate(() => {
        const calendar = window.calendarPage.calendar!;
        if (["weeks", "phone"].includes(calendar.view())) calendar.roll(15);
        else calendar.turn(2);
      });
      await page.waitForFunction(() => window.calendarPage.places.length > 0);
      await rested(page);
      const [place, room] = await page.evaluate(() => {
        const { places, calendar } = window.calendarPage;
        return [places.at(-1)![0], calendar!.step() === calendar!.chosen()] as const;
      });
      Object.assign(rolled, { told: { step, date: place.date, from: place.from }, before: await page.evaluate(seen), room });
    });
    const { told, before, room } = rolled;
    const at = { step, ...size };
    expect({ ...at, first: before.first }).toEqual({ ...at, first: [told.from ?? before.first[0]!] });
    let server = before;
    await pages.open(told, size, async (page) => expect({ ...at, ...(await page.evaluate(seen)) }).toEqual({ ...at, ...before }), {
      early: async (page) => {
        server = await page.evaluate(seen);
      },
    });
    // From 560 px on only the browser learns that a step has no room, a title is too long, or a low page shows fewer weeks
    // of a month. The first day is the same.
    const knows = size.width < 560 || (room && size.width >= 760 && size.height > 390);
    expect({ ...at, server: knows ? server : server.first }).toEqual({ ...at, server: knows ? before : before.first });
  };
  const work = async () => {
    for (let next = cases.shift(); next; next = cases.shift()) await comeBack(next);
  };
  await Promise.all([work(), work(), work(), work()]);
}, 120_000);

test("weeks over New Year that were told on a wide page open the year of the chosen day where only the year has room", async () => {
  const steps = ["3weeks", "year"] as const;
  let told: { step: "3weeks"; date: string; from?: string } = { step: "3weeks", date: "2027-01-15" };
  await pages.open({ ...told, steps }, { width: 1440, height: 900 }, async (page) => {
    await page.evaluate(() => window.calendarPage.calendar!.roll(-2));
    await page.waitForFunction(() => window.calendarPage.places.length > 0);
    told = await page.evaluate(() => window.calendarPage.places.at(-1)![0] as never);
  });
  expect(told).toEqual({ step: "3weeks", date: "2027-01-15", from: "2026-12-28" });
  const phone = () =>
    [...document.querySelectorAll<HTMLElement>(".k2-tcal-heading h2, [data-from]")]
      .filter((element) => element.getBoundingClientRect().width > 0)
      .map((element) => element.getAttribute("data-from") ?? element.innerText);
  let server: string[] = [];
  await pages.open(
    { ...told, steps },
    { width: 390, height: 844 },
    async (page) => expect(await page.evaluate(phone)).toEqual(["2027", "2027-01-01"]),
    {
      early: async (page) => {
        server = await page.evaluate(phone);
      },
    },
  );
  expect(server).toEqual(["2027", "2027-01-01"]);
  await pages.open({ ...told, steps }, { width: 700, height: 900 }, async (page) => {
    expect(await page.evaluate(phone)).toEqual(["2027", "2027-01-01"]);
  });
}, 20_000);

test("every step of the slider can be clicked, moves nothing beside it and says what is in the picture", async () => {
  await pages.open({ step: "month" }, wide, async (page) => {
    const places = () =>
      page.evaluate(() =>
        [".k2-tcal-slider", ".k2-tcal-nav", ".k2-tcal-list-button"].map((selector) => {
          const { left, width } = document.querySelector(selector)!.getBoundingClientRect();
          return [left, width];
        }),
      );
    const before = await places();
    const titles: Record<string, string> = {
      day: "Mittwoch, 17. März 2027\nKW 11",
      week: "15.–21. März 2027\nKW 11",
      month: "März 2027",
      year: "2027",
    };
    for (const name of ["3weeks", "day", "4weeks", "week", "2weeks", "year", "month", "day", "year", "2weeks", "month"]) {
      const { x, y } = await stepAt(page, name);
      await page.mouse.click(x, y);
      await rested(page);
      expect([name, await step(page), await places()]).toEqual([name, name, before]);
      if (titles[name]) expect(await title(page)).toBe(titles[name]);
      // The white face lies exactly under the chosen word.
      const [face, word] = await page.evaluate(() => {
        const slider = document.querySelector(".k2-tcal-slider")!;
        const cut = slider.querySelector<HTMLElement>(".k2-tcal-face > i")!.style.clipPath;
        const chosen = slider.querySelector('[aria-checked="true"]')!.getBoundingClientRect();
        return [Number(/([\d.]+)px round/.exec(cut)![1]), chosen.left - slider.getBoundingClientRect().left] as const;
      });
      expect(Math.abs(face - word)).toBeLessThan(1);
    }
  });
}, 30_000);

test("the slider can be dragged through all steps in one go, and the rows grow along with it", async () => {
  await pages.open({ step: "month" }, wide, async (page) => {
    const at = Object.fromEntries(await Promise.all(SCALE.map(async (name) => [name, await stepAt(page, name)] as const)));
    const start = at.month!;
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    const heights = new Set<string>();
    const steps: string[] = [];
    for (let x = start.x; x > at["2weeks"]!.x; x -= 4) {
      await page.mouse.move(x, start.y);
      heights.add(await page.locator(".trial-rows").evaluate((element) => element.style.getPropertyValue("--row")));
      const now = (await page.locator('.k2-tcal-step[aria-checked="true"]').getAttribute("data-step"))!;
      if (now !== steps.at(-1)) steps.push(now);
    }
    expect(heights.size).toBeGreaterThan(15);
    expect(steps).toEqual(["month", "4weeks", "3weeks", "2weeks"]);
    await page.mouse.up();
    await rested(page);
    expect([await step(page), await page.locator(".trial-rows").getAttribute("data-weeks")]).toEqual(["2weeks", "2"]);
    await page.mouse.move(at["2weeks"]!.x, start.y);
    await page.mouse.down();
    for (const name of ["week", "day", "year"] as const) {
      await page.mouse.move(at[name]!.x, start.y, { steps: name === "year" ? 24 : 6 });
      await page.waitForFunction((name) => document.querySelector(".k2-tcal")!.getAttribute("data-step") === name, name);
    }
    await page.mouse.move(at["3weeks"]!.x, start.y, { steps: 14 });
    await page.mouse.up();
    await rested(page);
    expect(await step(page)).toBe("3weeks");
    // Two gestures are two steps back in the history, whatever they passed on their way.
    const told = await page.evaluate(() => window.calendarPage.places.map(([place, history]) => `${history} ${place.step}`));
    expect(told).toEqual(["push 2weeks", "push 3weeks"]);
  });
}, 30_000);

test("the slider is seven named choices, and the arrow keys go through them with the focus", async () => {
  await pages.open({ step: "month" }, wide, async (page) => {
    const radios = page.getByRole("radiogroup", { name: "Wie viel Zeit zu sehen ist" }).getByRole("radio");
    const names = await radios.evaluateAll((all) => all.map((radio) => radio.getAttribute("aria-label")));
    expect(names).toEqual(["Tag", "Woche", "2 Wochen", "3 Wochen", "4 Wochen", "Monat", "Jahr"]);
    await page.getByRole("radio", { checked: true }).focus();
    const steps: (string | null)[] = [];
    for (let press = 0; press < 7; press++) {
      await page.keyboard.press("ArrowLeft");
      steps.push(
        await page.evaluate(() =>
          document.activeElement!.getAttribute("aria-checked") === "true" ? document.activeElement!.getAttribute("data-step") : "lost",
        ),
      );
    }
    expect(steps).toEqual(["4weeks", "3weeks", "2weeks", "week", "day", "year", "month"]);
  });
}, 20_000);

test("without room some steps go and come back, and nothing of the head is cut off", async () => {
  await pages.open({ step: "3weeks", date: "2027-05-12" }, { width: 760 }, async (page) => {
    const at = async (width: number) => {
      await page.setViewportSize({ width, height: 820 });
      await rested(page);
      return page.evaluate(() => {
        const steps = [...document.querySelectorAll<HTMLElement>(".k2-tcal-step")].filter((element) => element.getClientRects().length > 0);
        const [heading, head] = [document.querySelector("h2")!, document.querySelector(".k2-tcal-head")!];
        return [
          steps.map((element) => element.dataset.step).join(" "),
          document.querySelector(".k2-tcal")!.getAttribute("data-step"),
          // Whole px, so a part of one more is no cut.
          heading.scrollWidth <= heading.clientWidth + 1 && head.scrollWidth <= head.clientWidth ? true : heading.textContent,
        ];
      });
    };
    expect(await at(760)).toEqual([SCALE.join(" "), "3weeks", true]);
    expect(await at(700)).toEqual(["day week month year", "month", true]);
    expect(await at(600)).toEqual(["week month year", "month", true]);
    expect(await at(390)).toEqual(["week month year", "month", true]);
    expect(await at(1126)).toEqual([SCALE.join(" "), "3weeks", true]);
  });
}, 20_000);

test("for a finger every step is a word and every button large enough, also in English", async () => {
  await pages.open({ step: "3weeks", locale: "en" }, { width: 1024, touch: true }, async (page) => {
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    const steps = page.locator(".k2-tcal-step");
    expect((await steps.allInnerTexts()).map((text) => text.trim())).toEqual([
      "Day",
      "Week",
      "2 weeks",
      "3 weeks",
      "4 weeks",
      "Month",
      "Year",
    ]);
    const heights = await page.evaluate(() =>
      [".k2-tcal-slider", ".k2-tcal-today", ".k2-tcal-arrow", ".k2-tcal-list-button"].map(
        (selector) => document.querySelector(selector)!.getBoundingClientRect().height,
      ),
    );
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(touchTargetMin);
    await steps.nth(2).tap();
    await rested(page);
    expect(await step(page)).toBe("2weeks");
  });
}, 20_000);

test("quick clicks all count, Today comes back, and the list gives way to the step before it", async () => {
  await pages.open({ step: "week" }, wide, async (page) => {
    const next = page.getByRole("button", { name: "Nächste Woche" });
    const box = (await next.boundingBox())!;
    for (let click = 0; click < 12; click++) await page.mouse.click(box.x + 15, box.y + 15);
    await rested(page);
    expect([await shown(page), await title(page)]).toEqual([["2027-06-07", true], "7.–13. Juni 2027\nKW 23"]);
    expect(await page.evaluate(() => window.calendarPage.places.at(-1)![0].date)).toBe("2027-06-09");
    const today = page.getByRole("button", { name: "Heute" });
    expect(await today.getAttribute("data-here")).toBeNull();
    await today.click();
    await rested(page);
    expect([await shown(page), await today.getAttribute("data-here")]).toEqual([["2027-03-08", true], ""]);
    const list = page.getByRole("button", { name: "Liste der nächsten Termine" });
    await list.click();
    expect([await step(page), await list.getAttribute("aria-pressed"), await next.count()]).toEqual(["list", "true", 0]);
    expect(await page.locator(".k2-tcal-arrow").first().isDisabled()).toBe(true);
    await list.click();
    expect(await step(page)).toBe("week");
  });
}, 20_000);

test("one swipe is one page, also when the browser hangs while it rolls out", async () => {
  await pages.open({ step: "week" }, wide, async (page) => {
    const swipes: [number, number[]][] = [
      [40, []],
      [40, [16]],
      [40, [14, 24, 38]],
      [90, [12, 20, 30, 45]],
      [20, [15, 28]],
      [-40, [16, 30]],
    ];
    let week = dayOfKey("2027-03-15");
    for (const [index, [peak, hangs]] of swipes.entries()) {
      week += 7 * (await swingWithHangs(page, ".trial-pages", peak, hangs));
      await rested(page);
      expect([index, await shown(page), await from(page)]).toEqual([index, [keyOfDay(week), true], keyOfDay(week)]);
    }
  });
}, 30_000);

test("a swipe that hesitates after its first steps is still one page", async () => {
  await pages.open({ step: "week" }, wide, async (page) => {
    await page.locator(".trial-pages").evaluate(async (element) => {
      const swipe = (steps: number) => {
        for (let step = 0; step < steps; step++)
          element.dispatchEvent(new WheelEvent("wheel", { deltaX: 12, bubbles: true, cancelable: true }));
      };
      const letGo = new Promise((done) => new MutationObserver(done).observe(element, { attributeFilter: ["data-gliding"] }));
      swipe(4);
      // Too short for a page, so it goes back after 100 ms. The fingers go on at that very moment.
      await letGo;
      swipe(8);
    });
    await rested(page);
    expect([await shown(page), await from(page)]).toEqual([["2027-03-22", true], "2027-03-22"]);
  });
}, 20_000);

/** One strong swipe on a trackpad that rolls out for 70 steps. After the step `after` something else happens. */
const swipeWith = (page: Page, axis: "X" | "Y", after: number, between: "next" | "previous" | "today" | "day" | "year") =>
  page.evaluate(
    ({ axis, after, between }) => {
      const { clock, calendar } = window.calendarPage;
      const area = document.querySelector(".k2-tcal-area")!;
      const arrow = (at: number) => document.querySelectorAll<HTMLElement>(".k2-tcal-arrow")[at]!.click();
      clock!.run(1000);
      for (let at = 0; at < 78; at++) {
        const way = at < 8 ? 5 * (at + 1) : 40 * 0.945 ** (at - 8);
        const event = new WheelEvent("wheel", { [`delta${axis}`]: way, bubbles: true, cancelable: true });
        clock!.run(8);
        // The time of the steps is the test's own as well, so a busy machine changes nothing.
        Object.defineProperty(event, "timeStamp", { value: clock!.now() });
        area.dispatchEvent(event);
        if (at !== after) continue;
        if (between === "next") arrow(1);
        else if (between === "previous") arrow(0);
        else if (between === "today") document.querySelector<HTMLElement>(".k2-tcal-today")!.click();
        else calendar!.open(between);
      }
      clock!.run(1000);
    },
    { axis, after, between },
  );

test("a click or another view while a swipe still rolls out counts once, and the rest of the swipe does nothing", async () => {
  await pages.open({ step: "week", date: "2027-06-16", manual: true }, wide, async (page) => {
    let week = "2027-06-14";
    const weeksOn = (count: number) => keyOfDay(dayOfKey(week) + 7 * count);
    // The page turns after 21 steps, and from there on the swipe only rolls out.
    for (const after of [24, 30, 45, 60]) {
      for (const between of ["next", "previous", "today"] as const) {
        week = { next: weeksOn(2), previous: week, today: "2027-03-08" }[between];
        await swipeWith(page, "X", after, between);
        await settled(page);
        expect([after, between, await shown(page), await from(page)]).toEqual([after, between, [week, true], week]);
      }
    }
    await swipeWith(page, "X", 30, "day");
    await settled(page);
    // The day someone looked at in the week after.
    expect([await step(page), await shown(page), await from(page)]).toEqual(["day", ["2027-03-17", true], "2027-03-17"]);
  });
  // The wheel rolls the weeks, and the pages of a year lie below each other too.
  await pages.open({ step: "month", date: "2027-06-16", manual: true }, wide, async (page) => {
    await swipeWith(page, "Y", 30, "year");
    await settled(page);
    expect(await shown(page)).toEqual(["2027-01-01", true]);
  });
}, 40_000);

test("steps that come at uneven times stay one swipe", async () => {
  await pages.open({ step: "week" }, wide, async (page) => {
    const short = Array.from({ length: 12 }, (_, at) => Math.round((400 * Math.sin((Math.PI * (at + 0.6)) / 12.2) * 1.57) / 12));
    const long = Array.from({ length: 45 }, (_, at) => Math.round(at < 5 ? 14 * (at + 1) : 70 * 0.9 ** (at - 4))).filter(Boolean);
    const swipes: [number[], number[]][] = [
      [short, [8, 8, 60, 8]],
      [short, [8, 45, 8, 70, 8]],
      [long, [8, 8, 60, 8]],
      [long, [30, 8, 8, 80, 8]],
      [long.map((way) => -way), [8, 60, 8]],
    ];
    let week = dayOfKey("2027-03-15");
    for (const [ways, gaps] of swipes) {
      week += 7 * (await swingUnevenly(page, ".trial-pages", ways, gaps));
      await rested(page);
      expect(await shown(page)).toEqual([keyOfDay(week), true]);
    }
  });
}, 30_000);

test("swipes with the browser's own wheel: back and forth, five quick ones, and a tiny one that goes back", async () => {
  await pages.open({ step: "week" }, wide, async (page) => {
    await page.mouse.move(560, 400);
    let week = dayOfKey("2027-03-15");
    for (const way of [320, 320, -320, 50]) {
      week += 7 * (await swing(page, way, 0, 10));
      await page.waitForTimeout(250);
      await rested(page);
      expect([way, await shown(page)]).toEqual([way, [keyOfDay(week), true]]);
    }
    for (let count = 0; count < 5; count++) {
      week += 7 * (await swing(page, 400, 0, 10));
      await page.waitForTimeout(170);
    }
    await rested(page);
    expect(await shown(page)).toEqual([keyOfDay(week), true]);
  });
}, 30_000);

test("a small window on the picture lets swiping and zooming through, and typed text holds everything but the pages", async () => {
  await pages.open({ step: "week" }, wide, async (page) => {
    const text = page.locator("input");
    await page.evaluate(() => {
      const { calendar } = window.calendarPage;
      const small = document.createElement("div");
      small.style.cssText = "position:fixed;left:400px;top:300px;width:320px;height:200px";
      small.append(document.createElement("input"));
      document.querySelector(".k2-ui")!.append(small);
      calendar!.cover(small);
      calendar!.keep();
    });
    await text.fill("Half typed");
    await page.mouse.move(560, 400);
    const week = keyOfDay(dayOfKey("2027-03-15") + 7 * (await swing(page, 400)));
    await page.waitForTimeout(200);
    await rested(page);
    expect(await shown(page)).toEqual([week, true]);
    await swing(page, 0, 300);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 120);
    await page.keyboard.up("Control");
    await settled(page);
    const { x, y } = await stepAt(page, "month");
    await page.mouse.click(x, y);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 120, y, { steps: 8 });
    await page.mouse.up();
    await page.getByRole("button", { name: "Heute" }).click();
    await rested(page);
    expect([await step(page), await shown(page), await text.inputValue()]).toEqual(["week", [week, true], "Half typed"]);
    expect(await page.locator(".trial-pages").getAttribute("data-size")).toBe("52");
  });
}, 20_000);

test("Ctrl and the wheel go one step a notch, and one pinch changes the view once at most", async () => {
  await pages.open({ step: "month" }, wide, async (page) => {
    await page.mouse.move(560, 400);
    await page.keyboard.down("Control");
    const steps: (string | null)[] = [];
    for (let notch = 0; notch < 4; notch++) {
      await page.mouse.wheel(0, -120);
      await rested(page);
      await page.waitForTimeout(350);
      steps.push(await step(page));
    }
    expect(steps).toEqual(["4weeks", "3weeks", "2weeks", "week"]);
    // Far more than the whole way from a week to a year, in one gesture
    await page.keyboard.up("Control");
    await page.evaluate(async () => {
      // It stays while one view gives way to another.
      const area = document.querySelector(".k2-tcal-area")!;
      for (let at = 0; at < 60; at++) {
        area.dispatchEvent(
          new WheelEvent("wheel", { deltaY: 14, ctrlKey: true, clientX: 560, clientY: 400, bubbles: true, cancelable: true }),
        );
        await new Promise((done) => setTimeout(done, 8));
      }
    });
    await page.waitForTimeout(350);
    await rested(page);
    expect(await step(page)).toBe("2weeks");
    expect(await page.evaluate(() => [window.scrollX, window.scrollY, visualViewport!.scale])).toEqual([0, 0, 1]);
  });
}, 30_000);

test("a wheel that is turned calmly with Ctrl is one step back in the history", async () => {
  await pages.open({ step: "month", manual: true }, wide, async (page) => {
    const told = await page.evaluate(() => {
      const { clock, places } = window.calendarPage;
      const area = document.querySelector(".k2-tcal-area")!;
      const zoom = (notches: number, deltaY: number) => {
        for (let notch = 0; notch < notches; notch++) {
          area.dispatchEvent(new WheelEvent("wheel", { deltaY, ctrlKey: true, clientX: 560, clientY: 400, cancelable: true }));
          clock!.run(250);
        }
        clock!.run(1000);
      };
      clock!.run(1000);
      zoom(3, -120);
      zoom(2, 120);
      return places.map(([place, history]) => `${history} ${place.step}`);
    });
    expect(told).toEqual(["push 2weeks", "push 4weeks"]);
  });
}, 20_000);

test("the head says that days are missing only after a moment, and a failure offers to try again", async () => {
  const load = [{ from: "2027-03-15", to: "2027-03-22", state: "loading" as const }];
  await pages.open({ step: "week", load }, wide, async (page) => {
    const heading = page.locator(".k2-tcal-heading");
    await heading.getByText("lädt …").waitFor();
    await page.evaluate(() => window.calendarPage.setLoad([{ from: "2027-03-15", to: "2027-03-22", state: "failed" }]));
    await heading.getByText("Nicht geladen").waitFor();
    const asked = await page.evaluate(() => window.calendarPage.needs.length);
    await heading.getByRole("button", { name: "Erneut" }).click();
    expect(await page.evaluate(() => window.calendarPage.needs.at(-1)!.range)).toBe("2027-03-15 2027-03-22");
    expect(await page.evaluate(() => window.calendarPage.needs.length)).toBe(asked + 1);
    await page.evaluate(() => window.calendarPage.setLoad([{ from: "2027-01-01", to: "2027-06-01", state: "loaded" }]));
    await heading.getByText("KW 11").waitFor();
  });
}, 20_000);

test("the year loads itself and the two beside it, each of them once", async () => {
  await pages.open({ step: "year", load: [], answers: 400 }, wide, async (page) => {
    await page.waitForFunction((day) => window.calendarPage.calendar?.isLoaded(day), dayOfKey("2026-01-01"));
    // Long enough for several more requests, if there were any.
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => window.calendarPage.needs.map(({ range, aborted }) => [range, aborted()]))).toEqual([
      ["2027-01-01 2028-01-01", false],
      ["2028-01-01 2029-01-01", false],
      ["2026-01-01 2027-01-01", false],
    ]);
  });
}, 20_000);

test("a calendar that the page hides tells and asks for nothing, and when it shows it catches up once", async () => {
  const heard = (page: Page) =>
    page.evaluate(() => {
      const { places, ranges, needs } = window.calendarPage;
      return { places: places.splice(0), ranges: ranges.splice(0), needs: needs.splice(0).map(({ range }) => range) };
    });
  const show = (page: Page, shows: boolean) =>
    page.evaluate((shows) => {
      document.getElementById("root")!.style.display = shows ? "" : "none";
    }, shows);
  const nothing = { places: [], ranges: [], needs: [] };
  await pages.open({ step: "month", load: [] }, wide, async (page) => {
    await page.waitForFunction(() => window.calendarPage.needs.length > 0);
    await heard(page);
    await show(page, false);
    await page.evaluate(() => window.calendarPage.setPlace({ step: "year", date: "2028-09-20" }));
    await page.waitForTimeout(700);
    await page.evaluate(() => window.calendarPage.setLoad([{ from: "2028-01-01", to: "2029-01-01", state: "loaded" }]));
    await page.waitForTimeout(700);
    expect(await heard(page)).toEqual(nothing);
    // Nobody hears of a picture that nobody sees either.
    const read = () => [...document.querySelectorAll('[aria-live="polite"]')].map((region) => region.textContent).join();
    expect(await page.evaluate(read)).not.toContain("2028");
    await show(page, true);
    await page.waitForFunction(() => window.calendarPage.ranges.length > 0);
    await page.waitForTimeout(500);
    expect(await heard(page)).toEqual({ places: [], ranges: ["2028-01-01 2029-01-01"], needs: ["2029-01-01 2030-01-01"] });
    // Shown again, its title is read out like before.
    await page.evaluate(() => window.calendarPage.setPlace({ step: "year", date: "2030-09-20" }));
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[aria-live="polite"]')].some((region) => region.textContent!.includes("2030")),
    );
    await page.waitForTimeout(500);
    await heard(page);
    // Hidden only for a moment, with a new place in between.
    await page.evaluate(async () => {
      const root = document.getElementById("root")!;
      root.style.display = "none";
      window.calendarPage.setPlace({ step: "list", date: "2027-03-10" });
      await new Promise((done) => setTimeout(done, 200));
      root.style.display = "";
    });
    await page.waitForFunction(() => window.calendarPage.ranges.length > 0);
    expect((await heard(page)).ranges).toEqual(["2027-03-10 2027-05-05"]);
  });
  // On a phone three weeks are a month, but hidden from the start nobody knows that it is one.
  await pages.open(
    { step: "3weeks", load: [] },
    { width: 390 },
    async (page) => {
      await page.waitForTimeout(700);
      expect(await heard(page)).toEqual(nothing);
      await show(page, true);
      await page.waitForFunction(() => window.calendarPage.needs.length > 0);
      await page.waitForTimeout(500);
      expect(await heard(page)).toEqual({ places: [], ranges: ["2027-03-01 2027-04-12"], needs: ["2027-01-25 2027-05-17"] });
    },
    { early: (page) => show(page, false) },
  );
  // The place that came last counts, not the one it was made with.
  await pages.open(
    { step: "month", date: "2027-03-10" },
    { width: 390 },
    async (page) => {
      await page.evaluate(() => window.calendarPage.setPlace({ step: "month", date: "2027-03-10", from: "2027-05-31" }));
      await show(page, true);
      await page.waitForFunction(() => window.calendarPage.ranges.length > 0);
      expect(await heard(page)).toEqual({ places: [], ranges: ["2027-05-31 2027-07-12"], needs: [] });
    },
    { early: (page) => show(page, false) },
  );
}, 30_000);

test("two quick swipes both count when the page gives every place back with the height of an hour", async () => {
  for (const step of ["year", "week"] as const) {
    // The first page rests and is told 150 ms later, so its place comes back before, in and after the second swipe.
    for (const pause of [20, 50, 150, 300, 450, 600]) {
      await pages.open({ step, date: "2027-03-17", remembers: { hourHeight: 60, minute: 400 }, manual: true }, wide, async (page) => {
        const first = await page.evaluate(
          ({ pause, axis }) => {
            const { clock, calendar } = window.calendarPage;
            const area = document.querySelector(".k2-tcal-area")!;
            const swipe = () => {
              for (let at = 0; at < 12; at++) {
                const way = 50 * Math.sin((Math.PI * (at + 0.6)) / 12.2);
                const event = new WheelEvent("wheel", { [`delta${axis}`]: way, bubbles: true, cancelable: true });
                clock!.run(8);
                Object.defineProperty(event, "timeStamp", { value: clock!.now() });
                area.dispatchEvent(event);
              }
            };
            clock!.run(1000);
            swipe();
            clock!.run(pause);
            swipe();
            clock!.run(2000);
            return calendar!.from();
          },
          { pause, axis: step === "week" ? ("X" as const) : ("Y" as const) },
        );
        await settled(page);
        const last = { year: "2029-01-01", week: "2027-03-29" }[step];
        expect([step, pause, keyOfDay(first), await shown(page)]).toEqual([step, pause, last, [last, true]]);
      });
    }
  }
}, 40_000);

test("another start of the week draws the picture again, with the chosen day in it", async () => {
  await pages.open({ step: "week", date: "2027-03-21" }, wide, async (page) => {
    expect([await from(page), await shown(page)]).toEqual(["2027-03-15", ["2027-03-15", true]]);
    await page.evaluate(() => window.calendarPage.setWeekStart(0));
    await rested(page);
    expect([await from(page), await shown(page)]).toEqual(["2027-03-21", ["2027-03-21", true]]);
    await page.getByRole("button", { name: "Nächste Woche" }).click();
    await rested(page);
    expect([await from(page), await shown(page)]).toEqual(["2027-03-28", ["2027-03-28", true]]);
    const { x, y } = await stepAt(page, "month");
    await page.mouse.click(x, y);
    await rested(page);
    expect(await from(page)).toBe("2027-02-28");
    await page.evaluate(() => window.calendarPage.setWeekStart(1));
    await rested(page);
    expect([await from(page), await title(page)]).toEqual(["2027-03-01", "März 2027"]);
  });
}, 20_000);

test("less motion: a page and a step are there at once", async () => {
  await pages.open({ step: "week" }, { ...wide, reducedMotion: "reduce" }, async (page) => {
    await page.getByRole("button", { name: "Nächste Woche" }).click();
    expect(await shown(page)).toEqual(["2027-03-22", true]);
    await settled(page);
    const { x, y } = await stepAt(page, "month");
    await page.mouse.click(x, y);
    const moving = () => document.getAnimations().filter((animation) => animation.timeline === document.timeline).length;
    expect(await page.evaluate(moving)).toBe(0);
  });
}, 20_000);

/** A button that can be dragged, and what happened to it. */
const pressed = async (page: Page) => {
  await page.evaluate(() => {
    document.body.innerHTML = '<div id="press" style="width:300px;height:200px"><button style="width:100px;height:40px"></button></div>';
    const root = document.getElementById("press")!;
    const log: string[] = [];
    const click = () => log.push("click");
    root.firstElementChild!.addEventListener("click", click);
    const { watchPress, clock } = window.calendarPress;
    watchPress(root, clock, (event) => ({
      on: { element: event.target as Element, click },
      lift: (_at, { finger }) => {
        log.push(finger ? "lift with a finger" : "lift");
        return { move: () => {}, drop: () => log.push("drop"), cancel: () => log.push("cancel") };
      },
    }));
    Object.assign(window, { log, click });
  });
  return {
    log: () => page.evaluate(() => (Reflect.get(window, "log") as string[]).splice(0)),
    button: page.locator("#press button").last(),
  };
};

test("a press: a click counts when new data draws its element again, a drag swallows it, and Escape gives everything back", async () => {
  await pages.open({}, wide, async (page) => {
    const { log, button } = await pressed(page);
    await button.click();
    expect(await log()).toEqual(["click"]);
    await settled(page);
    const box = (await button.boundingBox())!;
    await pressAcrossRebuild(page, button, () =>
      page.evaluate(() => {
        const old = document.querySelector("#press button")!;
        const next = old.cloneNode(true);
        next.addEventListener("click", Reflect.get(window, "click"));
        old.replaceWith(next);
      }),
    );
    expect(await log()).toEqual(["click"]);
    const [x, y] = [box.x + 20, box.y + 20];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 3, y);
    await page.mouse.up();
    expect(await log()).toEqual(["click"]);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 30, y, { steps: 4 });
    await page.mouse.up();
    expect(await log()).toEqual(["lift", "drop"]);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 30, y, { steps: 4 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await log()).toEqual(["lift", "cancel"]);
    await button.click();
    expect(await log()).toEqual(["click"]);
  });
}, 20_000);

test("a click counts once, for what lay under the pointer when it was pressed, also when the picture rolls on below it", async () => {
  await pages.open({}, wide, async (page) => {
    const { log, button } = await pressed(page);
    /** Rolls the button away under the pointer. Another one that says so comes in its place, or free ground. */
    const roll = (other: boolean) =>
      page.evaluate((other) => {
        const next = document.createElement(other ? "button" : "div");
        next.style.cssText = "display:block;width:100px;height:40px";
        next.addEventListener("click", () => (Reflect.get(window, "log") as string[]).push("another one"));
        document.getElementById("press")!.prepend(next);
      }, other);
    for (const other of [true, false]) {
      await settled(page);
      const box = (await button.boundingBox())!;
      const [x, y] = [box.x + 20, box.y + 20];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await roll(other);
      await page.mouse.up();
      await settled(page);
      expect([other, await log()]).toEqual([other, ["click"]]);
    }
    // The click after it is the browser's own again.
    await button.click();
    expect(await log()).toEqual(["click"]);
  });
}, 20_000);

test("a click counts once when only something inside the pressed element was drawn again or moved", async () => {
  await pages.open({}, wide, async (page) => {
    await page.evaluate(() => {
      document.body.innerHTML =
        '<div id="press" style="width:300px;height:200px"><button style="width:200px;height:80px;padding:0"><span style="display:block;height:80px">Hall 1</span></button></div>';
      const root = document.getElementById("press")!;
      const log: string[] = [];
      root.addEventListener("click", ({ ctrlKey }) => log.push(ctrlKey ? "click with Ctrl" : "click"));
      root.addEventListener("auxclick", () => log.push("middle"));
      const { watchPress, clock } = window.calendarPress;
      watchPress(root, clock, () => ({
        on: { element: root.firstElementChild!, click: () => log.push("click") },
        lift: () => undefined,
      }));
      Object.assign(window, { log });
    });
    const log = () => page.evaluate(() => (Reflect.get(window, "log") as string[]).splice(0));
    const redraws: Record<string, () => void> = {
      nothing: () => {},
      "another word": () => {
        const old = document.querySelector("#press span")!;
        old.replaceWith(old.cloneNode(true));
      },
      "another text": () => {
        document.querySelector("#press span")!.textContent = "Hall 2";
      },
      "a word that moved": () => {
        document.querySelector<HTMLElement>("#press span")!.style.marginTop = "30px";
      },
      "a word that is gone": () => document.querySelector("#press span")!.remove(),
    };
    for (const [name, redraw] of Object.entries(redraws)) {
      const box = (await page.locator("#press button").boundingBox())!;
      await page.mouse.move(box.x + 20, box.y + 20);
      await page.mouse.down();
      await page.evaluate(redraw);
      await page.mouse.up();
      await settled(page);
      expect([name, await log()]).toEqual([name, ["click"]]);
    }
    // Ctrl and the middle button are the browser's own: the calendar never adds a click to them.
    await page.evaluate(() => {
      document.querySelector("#press button")!.innerHTML = '<span style="display:block;height:80px">Hall 1</span>';
    });
    const button = page.locator("#press button");
    if (process.platform !== "darwin") {
      await button.click({ modifiers: ["Control"] });
      expect(await log()).toEqual(["click with Ctrl"]);
    }
    await button.click({ button: "middle" });
    expect(await log()).toEqual(["middle"]);
  });
}, 20_000);

test.skipIf(browserName === "webkit")(
  "a finger that holds still lifts, and one that moves on scrolls",
  async () => {
    await pages.open({}, { width: 390, touch: true }, async (page) => {
      const { log, button } = await pressed(page);
      const box = (await button.boundingBox())!;
      const cdp = await page.context().newCDPSession(page);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", way = 0) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: box.x + 20 + way, y: box.y + 20 }] });
      await touch("touchStart");
      await page.waitForFunction(() => (Reflect.get(window, "log") as string[]).includes("lift with a finger"));
      await touch("touchMove", 30);
      await touch("touchEnd");
      expect(await log()).toEqual(["lift with a finger", "drop"]);
      await touch("touchStart");
      await touch("touchMove", 30);
      await page.waitForTimeout(450);
      await touch("touchEnd");
      expect(await log()).toEqual([]);
    });
  },
  20_000,
);
