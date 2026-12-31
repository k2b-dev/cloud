import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchHookMs } from "../../../test/browser";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import type { TimeCalendarStep } from "./types";

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const STEPS = ["day", "week", "2weeks", "3weeks", "4weeks", "month", "year", "list"] as const;
/** The weeks as the real band draws them, not the trial views. */
const BAND = { views: "real" } as const;

/**
 * What a person sees: the title, the first day, how many weeks, which step looks chosen, and where all of it stands. The
 * weeks are those of the trial views or of the real band, which has more of them ready above and below.
 */
const picture = () => {
  // What finds no room in the line of the title lies below its edge.
  const line = document.querySelector(".k2-tcal-heading")!.getBoundingClientRect();
  const shows = (element: Element) => {
    const { top, width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0 && !(element.matches("h2, [data-title], small") && top >= line.bottom);
  };
  const all = <T extends Element = HTMLElement>(selector: string) =>
    [...document.querySelectorAll<T>(`.k2-tcal ${selector}`)].filter(shows);
  const slider = document.querySelector(".k2-tcal-slider");
  const white = (step: HTMLElement) =>
    slider?.hasAttribute("data-placed") ? step.ariaChecked === "true" : getComputedStyle(step).boxShadow !== "none";
  const whole = (row: Element) => {
    const box = row.getBoundingClientRect();
    const room = row.closest(".trial-rows, .k2-tcal-band")!.getBoundingClientRect();
    return box.bottom <= room.bottom + 0.5 && box.top >= room.top - 0.5;
  };
  const weeks = all(":is(.trial-rows > div, .k2-tcal-week)").filter(whole);
  return {
    title: all(":is(h2, [data-title])").map((element) => element.innerText),
    aside: all("small").map((element) => element.innerText),
    first: weeks[0]?.dataset.week
      ? [weeks[0].dataset.week]
      : all(":is([data-from], [data-plain])").map((element) => element.getAttribute("data-from") ?? element.textContent),
    weeks: weeks.length,
    chosen: all(".k2-tcal-step")
      .filter(white)
      .map((step) => step.dataset.step),
    quiet: getComputedStyle(document.querySelector(".k2-tcal-today")!).backgroundColor === "rgba(0, 0, 0, 0)",
    places: [
      ...all(":is(h2, [data-title], button:not(.k2-tcal-week *), .k2-tcal-slider, .k2-tcal-area, .k2-tcal-picture)"),
      ...weeks,
      ...weeks.flatMap((week) => [...week.querySelectorAll(".k2-tcal-number, .k2-tcal-week-number > *")]),
    ].map((element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return `${element.className || "title"} ${[left, top, width, height].map((value) => Math.round(value * 10) / 10).join(" ")}`;
    }),
  };
};

type Size = { width: number; height: number; touch?: boolean };
type Case = Size & Pick<CalendarScene, "chooser" | "date" | "from" | "load" | "locale" | "steps" | "views"> & { step: TimeCalendarStep };

/** Opens every page and compares what stands there before the scripts start with what stands there afterwards. */
const sameBeforeAndAfter = async (cases: readonly Case[]) => {
  const jumps: string[] = [];
  let next = 0;
  const work = async () => {
    for (let at = next++; at < cases.length; at = next++) {
      const { width, height, touch, ...scene } = cases[at]!;
      let before: ReturnType<typeof picture> | undefined;
      await pages.open(
        scene,
        { width, height, touch },
        async (page) => {
          const after = await page.evaluate(picture);
          expect(after.title).toHaveLength(1);
          expect(after.first).toHaveLength(1);
          const changed = (["title", "aside", "first", "weeks", "chosen", "quiet", "places"] as const).flatMap((part) =>
            JSON.stringify(before?.[part]) === JSON.stringify(after[part])
              ? []
              : [`${part}: ${JSON.stringify(before?.[part])} -> ${JSON.stringify(after[part])}`],
          );
          if (changed.length > 0) jumps.push(`${JSON.stringify(cases[at])} ${changed.join("; ")}`);
        },
        {
          early: async (page) => {
            before = await page.evaluate(picture);
          },
        },
      );
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  expect(jumps).toEqual([]);
};

test("a page of any size keeps its title, its days and its place when the scripts start, at every step", async () => {
  const sizes: Size[] = [
    { width: 1440, height: 900 },
    { width: 1126, height: 480 },
    { width: 844, height: 390 },
    { width: 700, height: 900 },
    { width: 600, height: 900 },
    { width: 390, height: 844 },
  ];
  // The 28th lies in the fifth week of April, where a low page has no room for it.
  const places = [{ date: "2027-04-28" }, { date: "2027-04-28", from: "2027-06-14" }];
  // Two, three and four weeks have room on the two large pages only, and there a month shows its own number of weeks.
  const band = [...sizes, { width: 1126, height: 540 }].flatMap((size) => {
    const roomy = size.width >= 720 && size.height >= 484;
    const steps = roomy ? (["2weeks", "3weeks", "4weeks", "month"] as const) : (["3weeks", "month"] as const);
    return steps.flatMap((step) => places.map((place) => ({ ...size, ...BAND, step, ...place })));
  });
  // Below 560 px the real calendar has no hours. There the month stands in for them from the start.
  const noHours = [390, 550].flatMap((width) =>
    (["day", "week"] as const).flatMap((step) => places.map((place) => ({ width, height: 844, ...BAND, step, ...place }))),
  );
  await sameBeforeAndAfter([
    ...sizes.flatMap((size) => STEPS.flatMap((step) => places.map((place) => ({ ...size, step, ...place })))),
    ...band,
    ...noHours,
  ]);
}, 120_000);

test("also a very low page, a tablet for fingers and an application with other steps keep their first picture", async () => {
  const date = "2027-04-28";
  const low = [560, 430, 340, 280].flatMap((height) =>
    (["month", "3weeks"] as const).flatMap((step) =>
      [{ date }, { date, from: "2027-04-05" }].map((place) => ({ width: 1000, height, step, ...place })),
    ),
  );
  // As long as there is no picture for a phone, the band of weeks also stands on a page as narrow as one.
  const band = [1000, 390].flatMap((width) =>
    [560, 430, 340, 280].map((height) => ({ width, height, ...BAND, step: "month" as const, date })),
  );
  const fingers = (["month", "2weeks", "day"] as const).map((step) => ({ width: 800, height: 1000, touch: true, step, date }));
  const others = [
    { width: 700, height: 900 },
    { width: 600, height: 900 },
    { width: 1126, height: 480 },
    { width: 390, height: 844 },
  ].flatMap((size) => [
    { ...size, step: "3weeks" as const, date: "2027-05-20", from: "2027-05-10", steps: ["day", "3weeks", "year"] as const },
    { ...size, step: "3weeks" as const, date: "2027-01-15", from: "2026-12-28", steps: ["day", "week", "3weeks", "year"] as const },
    { ...size, step: "month" as const, date, steps: ["month"] as const },
  ]);
  await sameBeforeAndAfter([...low, ...band, ...fingers, ...others]);
}, 120_000);

test("a control of the page has its final place in the first picture, beside the longest titles and down to 320 px", async () => {
  // 720 and 320 px are 1440 and 640 px at 200 %.
  const sizes: Size[] = [1440, 1160, 1024, 960, 720, 640, 559, 390, 320].map((width) => ({ width, height: 900 }));
  const places = [
    // The month with the longest name, and a week from one year to the next.
    { step: "month", date: "2027-09-15" },
    { step: "week", date: "2026-12-30" },
    { step: "list", date: "2027-09-15" },
  ] as const;
  await sameBeforeAndAfter(
    sizes.flatMap((size) =>
      (["de", "en"] as const).flatMap((locale) =>
        places.map((place) => ({ ...size, ...place, locale, chooser: place.step === "week" ? [] : ["Laden"] })),
      ),
    ),
  );
}, 120_000);

test("weeks that a low page cuts off count neither as today nor as days that failed to load", async () => {
  const sizes: Size[] = [
    { width: 1440, height: 900 },
    { width: 1126, height: 480 },
    { width: 844, height: 390 },
    { width: 700, height: 900 },
    { width: 390, height: 844 },
  ];
  // Today is March 10. From February 1 it lies in the sixth week, and from the 15th in the fourth.
  const today = ["2027-02-01", "2027-02-15", "2027-02-28", "2027-03-10"].map((date) => ({ date }));
  // Only the fifth or the sixth week of March failed. All other days are there, so nothing is on its way.
  const failed = [
    { from: "2027-03-29", to: "2027-04-05" },
    { from: "2027-04-05", to: "2027-04-12" },
  ].map((week) => ({
    date: "2027-03-10",
    load: [
      { from: "2027-01-01", to: week.from, state: "loaded" as const },
      { ...week, state: "failed" as const },
      { from: week.to, to: "2027-07-01", state: "loaded" as const },
    ],
  }));
  const band = [
    { width: 1126, height: 480 },
    { width: 844, height: 390 },
    // Its head is 4 px lower than the one the server counts with, so a few px below 484 it is one week off.
    { width: 390, height: 500 },
  ].flatMap((size) => [...today, ...failed].map((place) => ({ ...size, ...BAND, step: "month" as const, ...place })));
  await sameBeforeAndAfter([
    ...sizes.flatMap((size) =>
      (["month", "4weeks", "3weeks"] as const).flatMap((step) => [...today, ...failed].map((place) => ({ ...size, step, ...place }))),
    ),
    ...band,
  ]);
}, 120_000);
