import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, marksOnceOver, recordMarks, settled } from "../../test/browser";
import { layoutProblems } from "../../test/layout-check";
import { scrolledAfterOneFrameDrag } from "../../test/one-frame-drag";
import { overflowFixture, testCalendarOverflow } from "./calendar-overflow.browser-suite";

// Uniform weeks, sticky geometry, pinned focus, and edge autoscroll need a real engine and the shipped CSS.
const packageRoot = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(packageRoot, "dist/styles.css"), "utf8");
const entry = resolve(import.meta.dir, "calendar-month.fixture.ts");
const fixture = `
import { batch, createComponent, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Calendar } from ${JSON.stringify(resolve(packageRoot, "dist/browser/index.js"))};
const [from, setFrom] = createSignal("2026-08-31");
const [to, setTo] = createSignal("2026-12-21");
const [date, setDate] = createSignal("2026-10-09");
const [items, setItems] = createSignal([
  { id: "trip", title: "Autumn trip", start: "2026-10-28", end: "2026-11-11", allDay: true },
  { id: "setup", title: "Fair setup", start: "2026-10-07", end: "2026-10-14", allDay: true },
]);
const key = (date) => new Intl.DateTimeFormat("en-CA", {timeZone: "Europe/Berlin"}).format(date);
const add = (key, days) => { const d = new Date(key + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
let gates = [];
const api = window.monthFixture = { loads: [], visible: [], drops: [], copies: [], selections: [], commands: [], setDate,
  setRange: (first, end) => batch(() => { setFrom(first); setTo(end); }),
  release: () => { const waiting = gates; gates = []; for (const done of waiting) done(); return waiting.length; },
};
const load = (edge) => {
  api.loads.push(edge);
  return new Promise((done) => gates.push(() => {
    batch(() => {
      const first = edge === "earlier" ? add(from(), -56) : to();
      setItems((current) => [...current, { id: edge + first, title: "Loaded " + edge, start: first, end: add(first, 7), allDay: true }]);
      if (edge === "earlier") setFrom(first); else setTo(add(to(), 56));
    });
    done();
  }));
};
render(() => createComponent(Calendar, {
  view: "month", get date() { return date(); }, get events() { return items(); },
  get range() { return { from: from(), to: to() }; }, timeZone: "Europe/Berlin", withWeekNumbers: true,
  onDateChange: (day) => setDate(key(day)),
  onSelectionChange: (range) => api.selections.push(range ? [key(range.start), key(range.end)] : null),
  onEventDrop: (event, next) => api.drops.push([event.id, key(next.start), key(next.end)]),
  onEventCopy: (event, next) => api.copies.push([event.id, key(next.start), key(next.end)]),
  onVisibleDateChange: (first, last, focus) => api.visible.push([key(first), key(last), key(focus)]),
  onLoadEarlier: () => load("earlier"), onLoadLater: () => load("later"),
  onCommandsChange: (commands) => { api.commands = commands; },
}), document.getElementById("host"));
const grid = document.querySelector(".k2b-calendar-month");
api.initial = { top: grid.scrollTop, height: grid.querySelector(".k2b-calendar-month__week").getBoundingClientRect().height };
window.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.target.closest?.("input,textarea,[popover]")) return;
  const command = api.commands.find((command) => command.shortcut?.toLowerCase() === event.key.toLowerCase());
  if (command) { event.preventDefault(); command.run(); }
});
`;
const build = await Bun.build({
  entrypoints: [entry],
  files: { [entry]: fixture },
  target: "browser",
  conditions: ["browser"],
  format: "iife",
});
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the continuous month fixture.");
const script = await build.outputs[0]!.text();

type MonthFixture = {
  loads: string[];
  visible: string[][];
  drops: string[][];
  copies: string[][];
  selections: (string[] | null)[];
  initial: { top: number; height: number };
  setDate: (key: string) => void;
  setRange: (from: string, to: string) => void;
  release: () => number;
};
type Edges = { top: number; bottom: number };
/** What the first picture showed: today's cell, the area below the weekday row, and the scroll position with the row height. */
type FirstPicture = { today: Edges; area: Edges; rows: { top: number; height: number } };
declare global {
  interface Window {
    monthFixture: MonthFixture;
    firstPicture: FirstPicture;
  }
}
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});
const GRID = ".k2b-calendar-month[data-continuous]";
const cell = (key: string) => `[data-calendar-day-key="${key}"]`;
const title = (page: Page) => page.locator(".k2b-calendar-header__title > span").first().textContent();
/**
 * Starts the page's wall clock at `at` and lets it flow from there. Only `Date` changes: Playwright's `clock` also replaces
 * timers, animation frames, and `performance`, and the month title then lagged behind the scroll in WebKit (#1139).
 */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now();
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};
const open = async (motion: "reduce" | "no-preference" = "reduce", touch = false) => {
  const page = await browser.newPage({
    viewport: touch ? { width: 1024, height: 768 } : { width: 1280, height: 800 },
    // Chromium's mobile mode scrolls like a touch device; WebKit has no such mode.
    isMobile: touch && browserName === "chromium",
    hasTouch: touch,
    timezoneId: "Europe/Berlin",
    reducedMotion: motion,
  });
  // setContent writes into this same window, so the pin holds for the fixture.
  await page.evaluate(pinPageClock, Date.parse("2026-10-09T08:00:00Z"));
  await page.setContent(
    `<!doctype html><html lang="en"><head><style>${css}</style><style>body{margin:0}#host{height:100vh;display:flex;flex-direction:column}#host>*{flex:1}</style></head><body class="k2b-ui"><div id="host"></div><script>${script}</script></body></html>`,
  );
  await page.waitForFunction(() => window.monthFixture.visible.length > 0);
  return page;
};
const scrollRow = async (page: Page, week: string, fraction = 0) => {
  await page.locator(GRID).evaluate(
    (grid, target) => {
      const row = grid.querySelector<HTMLElement>("[data-week-key]")!;
      const height = row.getBoundingClientRect().height;
      const dayNumber = (key: string) => Date.parse(`${key}T00:00:00Z`) / 86_400_000;
      const index =
        Number(row.style.getPropertyValue("--k2b-calendar-week-index")) + (dayNumber(target.week) - dayNumber(row.dataset.weekKey!)) / 7;
      grid.scrollTop = (index + target.fraction) * height;
    },
    { week, fraction },
  );
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
};
/** Waits until the grid rests with `week` on top and, when given, the header names `month`; otherwise reports what it shows. */
const atWeek = async (page: Page, week: string, month?: string) => {
  const rests = await page
    .waitForFunction(
      ({ key, month }) => {
        const grid = document.querySelector(".k2b-calendar-month")!;
        const row = grid.querySelector<HTMLElement>(`[data-week-key="${key}"]`);
        const top =
          !!row &&
          Math.abs(grid.scrollTop - Number(row.style.getPropertyValue("--k2b-calendar-week-index")) * row.getBoundingClientRect().height) <=
            1;
        return top && (month === null || document.querySelector(".k2b-calendar-header__title > span")?.textContent === month);
      },
      { key: week, month: month ?? null },
      { timeout: 10_000 },
    )
    .then(
      () => true,
      () => false,
    );
  if (rests) return;
  const shown = await page.locator(GRID).evaluate((grid) => {
    const top = Array.from(grid.querySelectorAll<HTMLElement>("[data-week-key]")).find(
      (row) =>
        Math.abs(grid.scrollTop - Number(row.style.getPropertyValue("--k2b-calendar-week-index")) * row.getBoundingClientRect().height) <=
        1,
    );
    return { week: top?.dataset.weekKey ?? null, title: document.querySelector(".k2b-calendar-header__title > span")?.textContent ?? null };
  });
  expect(shown).toEqual({ week, title: month ?? shown.title });
};
/** Week keys not at their week's place in the track, and the track's height against the height its declared weeks need. */
const placement = (page: Page) =>
  page.locator(GRID).evaluate((grid) => {
    const weeks = Array.from(grid.querySelectorAll(".k2b-calendar-month__week"));
    const track = grid.querySelector(".k2b-calendar-month__track")?.getBoundingClientRect() ?? null;
    const rowHeight = Math.round(weeks[0]!.getBoundingClientRect().height);
    return {
      misplaced: weeks
        .filter(
          (row) =>
            !track ||
            Math.round(row.getBoundingClientRect().top - track.top) !== (Number(row.getAttribute("aria-rowindex")) - 2) * rowHeight,
        )
        .map((row) => row.getAttribute("data-week-key")),
      trackHeight: track ? Math.round(track.height) : null,
      weeksHeight: (Number(grid.getAttribute("aria-rowcount")) - 1) * rowHeight,
    };
  });
const clickDay = async (page: Page, key: string) => {
  const bounds = (await page.locator(cell(key)).boundingBox())!;
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height - 8);
};

describe(`continuous month in ${browserName}`, () => {
  test("mount positions the first's week before paint; outside days and each first name their month", async () => {
    const page = await open();
    try {
      const initial = await page.evaluate(() => window.monthFixture.initial);
      expect(Math.abs(initial.top - 4 * initial.height)).toBeLessThanOrEqual(1);
      await atWeek(page, "2026-09-28");
      const placed = await placement(page);
      expect(placed.misplaced).toEqual([]);
      expect(placed.trackHeight).toBe(placed.weeksHeight);
      expect(await title(page)).toBe("October 2026");
      expect(await page.locator(cell("2026-09-30")).getAttribute("data-outside")).toBe("true");
      expect(await page.locator(cell("2026-10-01")).getAttribute("data-outside")).toBeNull();
      expect(await page.locator(`${cell("2026-11-01")} .k2b-calendar-month__day-number`).textContent()).toBe("Nov 1");
      expect(await page.locator(".k2b-calendar-month__scroll-label").getAttribute("data-show")).toBe("false");
      expect(await page.evaluate(() => window.monthFixture.visible.at(-1))).toEqual(["2026-09-28", "2026-11-08", "2026-10-09"]);
    } finally {
      await page.close();
    }
  }, 30_000);
  test("bar titles keep their descenders inside the box that clips them, at the lane's height", async () => {
    const page = await open();
    try {
      await page.locator(".k2b-calendar-month__segment .k2b-calendar-event__title").first().waitFor();
      const titles = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2b-calendar-month__segment .k2b-calendar-event__title")].map((title) => {
          const box = title.getBoundingClientRect();
          // A text range's box is the font's ascent to descent, whatever the line-height: what the title must hold.
          const range = document.createRange();
          range.selectNodeContents(title);
          const glyphs = range.getBoundingClientRect();
          return {
            text: title.textContent,
            fits: glyphs.top >= box.top && glyphs.bottom <= box.bottom,
            lane: title.closest(".k2b-calendar-month__segment")!.getBoundingClientRect().height,
          };
        }),
      );
      expect(titles.map((title) => title.text)).toContain("Fair setup");
      for (const title of titles) expect(title).toMatchObject({ fits: true, lane: 20 });
    } finally {
      await page.close();
    }
  }, 30_000);
  test("scrolling names the center month's days, reports visible rows and focus, and lets the label rest", async () => {
    const page = await open();
    try {
      // The label shows the new month while the view moves; it may leave again before the host hears of the month.
      await page.evaluate(() => {
        const label = document.querySelector<HTMLElement>(".k2b-calendar-month__scroll-label")!;
        new MutationObserver(() => {
          if (label.dataset.show === "true") label.dataset.seen = label.textContent ?? "";
        }).observe(label, { attributes: true, attributeFilter: ["data-show"] });
      });
      await scrollRow(page, "2026-10-26");
      await page.waitForFunction(
        () => document.querySelector<HTMLElement>(".k2b-calendar-month__scroll-label")?.dataset.seen === "November 2026",
      );
      await page.waitForFunction(() => window.monthFixture.visible.at(-1)?.[2] === "2026-11-01");
      expect(await title(page)).toBe("November 2026");
      expect(await page.locator(cell("2026-10-31")).getAttribute("data-outside")).toBe("true");
      expect(await page.locator(cell("2026-11-01")).getAttribute("data-outside")).toBeNull();
      expect(await page.evaluate(() => window.monthFixture.visible.at(-1))).toEqual(["2026-10-26", "2026-12-06", "2026-11-01"]);
      await page.waitForFunction(() => document.querySelector(".k2b-calendar-month__scroll-label")?.getAttribute("data-show") === "false");
    } finally {
      await page.close();
    }
  }, 30_000);
  test("prepending eight weeks asks once and preserves the same cells and their pixels while loading", async () => {
    const page = await open();
    try {
      await scrollRow(page, "2026-09-07", 0.25);
      await page.waitForFunction(() => window.monthFixture.loads.includes("earlier"));
      const before = (await page.locator(cell("2026-09-14")).boundingBox())!;
      await page.locator(cell("2026-09-14")).evaluate((element) => {
        element.setAttribute("data-retained", "true");
      });
      await scrollRow(page, "2026-09-07", 0.3);
      expect(await page.evaluate(() => window.monthFixture.loads.filter((edge) => edge === "earlier").length)).toBe(1);
      const position = (await page.locator(cell("2026-09-14")).boundingBox())!;
      await page.evaluate(() => window.monthFixture.release());
      const after = (await page.locator(cell("2026-09-14")).boundingBox())!;
      expect(Math.abs(after.y - position.y)).toBeLessThanOrEqual(1);
      expect(await page.locator(cell("2026-09-14")).getAttribute("data-retained")).toBe("true");
      expect(before.height).toBe(after.height);
      expect(await page.locator(".k2b-calendar-event", { hasText: "Fair setup" }).count()).toBeGreaterThan(0);
    } finally {
      await page.close();
    }
  }, 30_000);
  test("arrows align the first's week, and rapid steps accumulate across three months", async () => {
    const page = await open("no-preference");
    try {
      await page.getByRole("button", { name: "Next", exact: true }).click();
      await atWeek(page, "2026-10-26", "November 2026");
      await page.getByRole("button", { name: "Previous", exact: true }).click();
      await atWeek(page, "2026-09-28");
      await page.evaluate(() => window.monthFixture.setRange("2026-08-31", "2027-04-12"));
      await page.getByRole("button", { name: "Next", exact: true }).evaluate((button) => {
        if (button instanceof HTMLElement) {
          button.click();
          button.click();
          button.click();
        }
      });
      await atWeek(page, "2026-12-28", "January 2027");
    } finally {
      await page.close();
    }
  }, 30_000);
  test("a step that lands at the first loaded week asks for earlier weeks, and the next step waits for them", async () => {
    const page = await open("no-preference");
    try {
      await page.getByRole("button", { name: "Previous", exact: true }).click();
      await atWeek(page, "2026-08-31");
      await page.waitForFunction(() => window.monthFixture.loads.includes("earlier"));
      await page.getByRole("button", { name: "Previous", exact: true }).click();
      expect(await title(page)).toBe("September 2026");
      // The glide away from October also passed the last weeks, so both ends wait for their weeks.
      expect(await page.evaluate(() => window.monthFixture.loads.filter((edge) => edge === "earlier").length)).toBe(1);
      await page.evaluate(() => window.monthFixture.release());
      await atWeek(page, "2026-07-27", "August 2026");
    } finally {
      await page.close();
    }
  }, 30_000);
  test("a step keeps gliding on a 1024 px touch screen while weeks load below it", async () => {
    const page = await open("no-preference", true);
    try {
      // The reader's own scroll near the last weeks asks for more; they arrive while the step glides.
      await scrollRow(page, "2026-10-05", 0.25);
      await page.waitForFunction(() => window.monthFixture.loads.includes("later"));
      expect(await page.evaluate(() => window.monthFixture.loads)).toEqual(["later"]);
      const start = await page.locator(GRID).evaluate((grid) => grid.scrollTop);
      await page.getByRole("button", { name: "Next", exact: true }).click();
      // The weeks arrive once the glide is on its way.
      await page.waitForFunction((from) => document.querySelector(".k2b-calendar-month")!.scrollTop > from + 20, start);
      expect(await page.evaluate(() => window.monthFixture.release())).toBe(1);
      await atWeek(page, "2026-10-26", "November 2026");
    } finally {
      await page.close();
    }
  }, 30_000);
  test("Today and H align October and pulse once; reduced motion jumps without a pulse", async () => {
    const page = await open("no-preference");
    try {
      await scrollRow(page, "2026-11-09");
      // The pulse ends by itself after a second, possibly before the test gets to look.
      await page.evaluate(recordMarks, { selector: "[data-pulse='true']", name: "data-calendar-day-key" });
      const pulse = "2026-10-09";
      const lasting = 600;
      await page.getByRole("button", { name: "Today", exact: true }).click();
      await atWeek(page, "2026-09-28");
      expect(await marksOnceOver(page, { lasting })).toEqual([pulse]);
      await settled(page);
      await scrollRow(page, "2026-11-09");
      await page.locator("body").click({ position: { x: 1, y: 1 } });
      await page.keyboard.press("h");
      await atWeek(page, "2026-09-28");
      expect(await marksOnceOver(page, { lasting, count: 2 })).toEqual([pulse, pulse]);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await settled(page);
      await scrollRow(page, "2026-11-09");
      await page.getByRole("button", { name: "Today", exact: true }).click();
      await atWeek(page, "2026-09-28");
      expect(await marksOnceOver(page, { lasting, count: 2 })).toEqual([pulse, pulse]);
    } finally {
      await page.close();
    }
  }, 30_000);
  test("keyboard extends across month boundaries, PageDown selects Nov 9, and virtual scrolling pins focus and selection", async () => {
    const page = await open();
    try {
      await scrollRow(page, "2026-10-26");
      await clickDay(page, "2026-10-31");
      await page.keyboard.press("Shift+ArrowRight");
      expect(await page.locator(`${cell("2026-10-31")}[aria-selected='true']`).count()).toBe(1);
      expect(await page.locator(`${cell("2026-11-01")}[aria-selected='true']`).count()).toBe(1);
      await page.getByRole("button", { name: "Today", exact: true }).click();
      await clickDay(page, "2026-10-09");
      await page.keyboard.press("PageDown");
      await atWeek(page, "2026-10-26");
      expect(await page.locator(`${cell("2026-11-09")}[aria-selected='true']`).count()).toBe(1);
      await page.evaluate(() => window.monthFixture.setRange("2026-08-31", "2027-06-07"));
      // A wheel actually scrolls without a snapping rule, keeping the offscreen focus element connected.
      const grid = (await page.locator(GRID).boundingBox())!;
      await page.mouse.move(grid.x + grid.width / 2, grid.y + grid.height / 2);
      await page.mouse.wheel(0, 4500);
      await page.waitForFunction(() => document.querySelector(".k2b-calendar-month")!.scrollTop > 3000);
      expect(await page.locator(cell("2026-11-09")).evaluate((element) => element === document.activeElement)).toBe(true);
      await page.mouse.wheel(0, -4500);
      await scrollRow(page, "2026-10-26");
      expect(await page.locator(`${cell("2026-11-09")}[aria-selected='true']`).count()).toBe(1);
      expect(await page.locator(cell("2026-11-09")).evaluate((element) => element === document.activeElement)).toBe(true);
    } finally {
      await page.close();
    }
  }, 30_000);
  test("grabbing a middle day moves a bar by that day offset, and drawing at the edge autoscrolls", async () => {
    const page = await open();
    try {
      const bar = (await page.locator(".k2b-calendar-event", { hasText: "Fair setup" }).first().boundingBox())!;
      const middle = (await page.locator(cell("2026-10-09")).boundingBox())!;
      const target = (await page.locator(cell("2026-10-16")).boundingBox())!;
      await page.mouse.move(middle.x + middle.width / 2, bar.y + bar.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x + target.width / 2, target.y + bar.y - middle.y + bar.height / 2, { steps: 8 });
      await page.mouse.up();
      expect(await page.evaluate(() => window.monthFixture.drops)).toEqual([["setup", "2026-10-14", "2026-10-21"]]);
      const start = (await page.locator(cell("2026-10-16")).boundingBox())!;
      const grid = (await page.locator(GRID).boundingBox())!;
      const top = await page.locator(GRID).evaluate((element) => element.scrollTop);
      await page.mouse.move(start.x + start.width / 2, start.y + start.height - 8);
      await page.mouse.down();
      await page.mouse.move(start.x + start.width / 2, grid.y + grid.height - 4, { steps: 8 });
      await page.waitForFunction((old) => document.querySelector(".k2b-calendar-month")!.scrollTop > old + 30, top);
      await page.mouse.up();
      expect(await page.locator('[aria-selected="true"]').count()).toBeGreaterThan(7);
    } finally {
      await page.close();
    }
  }, 30_000);
  // #6727: a busy machine delivers a whole quick drag between two frames, which left the view still at the edge.
  for (const gesture of ["selection", "entry"] as const)
    for (const edge of ["top", "bottom"] as const)
      test(`a drag of ${gesture === "entry" ? "an entry" : "a selection"} to the ${edge} edge before the first frame scrolls on`, async () => {
        const page = await open();
        try {
          const grid = (await page.locator(GRID).boundingBox())!;
          const day = (await page.locator(cell(gesture === "entry" ? "2026-10-09" : "2026-10-16")).boundingBox())!;
          const bar = (await page.locator(".k2b-calendar-event", { hasText: "Fair setup" }).first().boundingBox())!;
          const x = day.x + day.width / 2;
          const scrolled = await scrolledAfterOneFrameDrag(page, GRID, async () => {
            await page.mouse.move(x, gesture === "entry" ? bar.y + bar.height / 2 : day.y + day.height - 8);
            await page.mouse.down();
            await page.mouse.move(x, edge === "top" ? grid.y + 4 : grid.y + grid.height - 4, { steps: 8 });
          });
          if (edge === "top") expect(scrolled).toBeLessThan(-30);
          else expect(scrolled).toBeGreaterThan(30);
          await page.mouse.up();
        } finally {
          await page.close();
        }
      }, 30_000);

  test("a drag along the last row on screen selects its days and leaves the view still", async () => {
    const page = await open();
    try {
      const grid = (await page.locator(GRID).boundingBox())!;
      const from = (await page.locator(cell("2026-10-09")).boundingBox())!;
      const to = (await page.locator(cell("2026-10-06")).boundingBox())!;
      const y = grid.y + grid.height - 20;
      const scrolled = await scrolledAfterOneFrameDrag(page, GRID, async () => {
        await page.mouse.move(from.x + from.width / 2, y);
        await page.mouse.down();
        await page.mouse.move(to.x + to.width / 2, y, { steps: 8 });
      });
      expect(scrolled).toBe(0);
      await page.mouse.up();
      expect(await page.locator('[aria-selected="true"]').count()).toBe(4);
    } finally {
      await page.close();
    }
  }, 30_000);

  // #922: Alt (Option) held when the bar is let go copies it; the bar keeps its place and look while Alt is held.
  test("a drag with Alt copies a bar and leaves it in place; letting Alt go on the way moves it", async () => {
    const page = await open();
    try {
      const bar = page.locator(".k2b-calendar-event", { hasText: "Fair setup" }).first();
      const drag = async (alt: "held" | "let go") => {
        const box = (await bar.boundingBox())!;
        const middle = (await page.locator(cell("2026-10-09")).boundingBox())!;
        const target = (await page.locator(cell("2026-10-16")).boundingBox())!;
        await page.mouse.move(middle.x + middle.width / 2, box.y + box.height / 2);
        await page.keyboard.down("Alt");
        await page.mouse.down();
        await page.mouse.move(target.x + target.width / 2, target.y + box.y - middle.y + box.height / 2, { steps: 8 });
        // while Alt is held the grid shows a copy: the bar stays as it is
        expect(await page.locator(GRID).getAttribute("data-copying")).toBe("");
        expect(await bar.getAttribute("data-moving")).toBeNull();
        if (alt === "let go") {
          await page.keyboard.up("Alt");
          await page.waitForFunction(() => !document.querySelector(".k2b-calendar-month")!.hasAttribute("data-copying"));
          expect(await bar.getAttribute("data-moving")).toBe("true");
        }
        await page.mouse.up();
        if (alt === "held") await page.keyboard.up("Alt");
      };
      await drag("held");
      expect(await page.evaluate(() => window.monthFixture.copies)).toEqual([["setup", "2026-10-14", "2026-10-21"]]);
      expect(await page.evaluate(() => window.monthFixture.drops)).toEqual([]);
      await settled(page);
      await drag("let go");
      expect(await page.evaluate(() => window.monthFixture.drops)).toEqual([["setup", "2026-10-14", "2026-10-21"]]);
      expect(await page.evaluate(() => window.monthFixture.copies)).toHaveLength(1);
    } finally {
      await page.close();
    }
  }, 30_000);
});

// The paged month: a crowded day keeps its row as high as the others and counts the rest, on every width.
const crowdedEntry = resolve(import.meta.dir, "calendar-month-crowded.fixture.ts");
const crowdedBuild = await Bun.build({
  entrypoints: [crowdedEntry],
  files: {
    [crowdedEntry]: `
import { createComponent, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Calendar, MONTH_MAX_LANES, CALENDAR_TIME_MAX_LANES, planCalendarSnapshot } from ${JSON.stringify(resolve(packageRoot, "dist/browser/index.js"))};
${overflowFixture}
const crowded = Array.from({ length: 9 }, (_, index) => ({
  id: "busy" + index, title: "Meeting " + (index + 1), start: "2026-11-05T" + String(8 + index).padStart(2, "0") + ":00:00",
  end: "2026-11-05T" + String(9 + index).padStart(2, "0") + ":00:00", color: index % 2 ? "amber" : "blue",
}));
const [snapshot, setSnapshot] = createSignal(overflowOptions.fullDay ? overflowDaySnapshot : [...crowded, { id: "fair", title: "Fair", start: "2026-11-03", end: "2026-11-07", allDay: true, color: "emerald" }]);
window.calendarOverflowFixture.refreshSnapshot = (title) => setSnapshot(snapshot().map((event) => event.id === "event-0" ? { ...event, title } : event));
render(() => createComponent(Calendar, {
  view: "month", date: "2026-11-05", timeZone: "Europe/Berlin",
  range: overflowOptions.continuous ? { from: "2026-10-26", to: "2026-12-07" } : undefined,
  omittedByDay: overflowOptions.fullDay ? { ...overflowDayOmitted, ...overflowOptions.omittedByDay } : overflowOptions.omittedByDay, loadDay: overflowOptions.load ? window.calendarOverflowFixture.loadDay : undefined,
  get events() { return snapshot(); },
}), document.getElementById("host"));
`,
  },
  target: "browser",
  conditions: ["browser"],
  format: "iife",
});
if (!crowdedBuild.success) throw new AggregateError(crowdedBuild.logs, "Could not bundle the crowded month fixture.");
const crowdedScript = await crowdedBuild.outputs[0]!.text();

describe(`crowded month in ${browserName}`, () => {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1024, height: 768 },
    { width: 390, height: 844 },
  ]) {
    test(`a day with nine entries keeps its row's height at ${viewport.width} px and counts what does not fit`, async () => {
      const page = await browser.newPage({ viewport, timezoneId: "Europe/Berlin" });
      try {
        await page.setContent(
          `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>body{margin:0}#host{height:100vh;display:flex;flex-direction:column}#host>*{flex:1}</style></head><body class="k2b-ui"><div id="host"></div><script>${crowdedScript}</script></body></html>`,
        );
        await page.locator(".k2b-calendar-month__more:visible").first().waitFor();
        const rows = await page.evaluate(() => {
          const weeks = Array.from(document.querySelectorAll(".k2b-calendar-month__week"));
          const day = document.querySelector('[data-calendar-day-key="2026-11-05"]')!.getBoundingClientRect();
          const entries = Array.from(document.querySelectorAll('[data-calendar-day-key="2026-11-05"] [data-calendar-event]'));
          return {
            heights: new Set(weeks.map((week) => Math.round(week.getBoundingClientRect().height))).size,
            inside: entries.every((entry) => entry.getBoundingClientRect().bottom <= day.bottom + 0.5),
            more: document.querySelector<HTMLElement>('[data-calendar-day-key="2026-11-05"] .k2b-calendar-month__more')?.innerText ?? "",
          };
        });
        expect(rows.heights).toBe(1);
        expect(rows.inside).toBe(true);
        expect(rows.more).toMatch(/\+\d/);
      } finally {
        await page.close();
      }
    }, 30_000);
  }
});

// A scrolling month whose first picture is a six-week month with today in its last week: November 2026 starts on
// Monday 26 October, and today is Monday 30 November. Spaces loads five weeks before the month's first week and eleven
// from it, so mount must scroll past the weeks the first paint left out. The head carries about as much as Spaces'
// "Filter" and count.
const firstEntry = resolve(import.meta.dir, "calendar-month-first.fixture.ts");
const firstBuild = await Bun.build({
  entrypoints: [firstEntry],
  files: {
    [firstEntry]: `
import { createComponent } from "solid-js";
import { render } from "solid-js/web";
import { Calendar } from ${JSON.stringify(resolve(packageRoot, "dist/browser/index.js"))};
render(() => createComponent(Calendar, {
  view: "month", date: "2026-11-30", range: { from: "2026-09-21", to: "2027-01-11" }, timeZone: "Europe/Berlin",
  events: [], onLoadEarlier: () => new Promise(() => {}), onLoadLater: () => new Promise(() => {}),
  get toolbarContent() {
    const content = document.createElement("span");
    content.className = "head-content";
    content.style.cssText = "display:inline-block;width:172px;white-space:nowrap";
    content.textContent = "Filter · 5 shown";
    return content;
  },
}), document.getElementById("host"));
const grid = document.querySelector(".k2b-calendar-month");
const box = (element) => { const rect = element.getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom }; };
window.firstPicture = {
  today: box(grid.querySelector('[data-calendar-day-key="2026-11-30"]')),
  area: { top: box(grid.querySelector(".k2b-calendar-month__weekdays")).bottom, bottom: box(grid).bottom },
  rows: { top: grid.scrollTop, height: grid.querySelector(".k2b-calendar-month__week").getBoundingClientRect().height },
};
`,
  },
  target: "browser",
  conditions: ["browser"],
  format: "iife",
});
if (!firstBuild.success) throw new AggregateError(firstBuild.logs, "Could not bundle the first picture fixture.");
const firstScript = await firstBuild.outputs[0]!.text();

describe(`first picture of a six-week month in ${browserName}`, () => {
  const openFirst = async (viewport: { width: number; height: number }) => {
    const page = await browser.newPage({ viewport, timezoneId: "Europe/Berlin", reducedMotion: "reduce" });
    await page.evaluate(pinPageClock, Date.parse("2026-11-30T09:40:00Z"));
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>body{margin:0}#host{height:100vh;display:flex;flex-direction:column}#host>*{flex:1}</style></head><body class="k2b-ui"><div id="host"></div><script>${firstScript}</script></body></html>`,
    );
    return page;
  };
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    test(`today's week shows whole in the first picture at ${viewport.width} px`, async () => {
      const page = await openFirst(viewport);
      try {
        const first = await page.evaluate(() => window.firstPicture);
        // Mount puts the month's first week, the sixth loaded one, on top: the browser clamps nothing.
        expect(Math.abs(first.rows.top - 5 * first.rows.height)).toBeLessThanOrEqual(1);
        expect(first.today.top).toBeGreaterThanOrEqual(first.area.top - 0.5);
        expect(first.today.bottom).toBeLessThanOrEqual(first.area.bottom + 0.5);
      } finally {
        await page.close();
      }
    }, 30_000);
  }
  test("at 390 px the head content takes a row of its own, so nothing covers the arrows", async () => {
    const page = await openFirst({ width: 390, height: 844 });
    try {
      await settled(page);
      expect((await page.evaluate(layoutProblems, { root: ".k2b-calendar-header" })).problems).toEqual([]);
      const rows = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        return { navigation: box(".k2b-calendar-header__navigation").bottom, content: box(".k2b-calendar-header__content").top };
      });
      expect(rows.content).toBeGreaterThanOrEqual(rows.navigation);
      for (const label of ["Previous", "Next"]) {
        const hit = await page.locator(`.k2b-calendar-header__nav-button[aria-label="${label}"]`).evaluate((button) => {
          const rect = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
        });
        expect({ label, hit }).toEqual({ label, hit: true });
      }
      await page.locator('.k2b-calendar-header__nav-button[aria-label="Next"]').click();
      await page.waitForFunction(() => document.querySelector(".k2b-calendar-header__title > span")?.textContent === "December 2026");
      await page.locator('.k2b-calendar-header__nav-button[aria-label="Previous"]').click();
      await page.waitForFunction(() => document.querySelector(".k2b-calendar-header__title > span")?.textContent === "November 2026");
    } finally {
      await page.close();
    }
  }, 30_000);
});

testCalendarOverflow({ browser: () => browser, css, script: crowdedScript, view: "month" });
