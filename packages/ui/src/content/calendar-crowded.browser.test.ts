import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, browserTestConditions, launchBrowser, settled } from "../../test/browser";
import { overflowFixture, testCalendarOverflow } from "./calendar-overflow.browser-suite";

// A day with 30 entries that overlap many deep (the worst week and day of Spaces, W3): in the day and week views a
// band is filled in its colour with a fine edge of the same hue all around, never a stripe at its start, its title (at
// most two whole lines) never ends in a cut line or in "…" after every word, and from the third overlapping entry on the
// rest collapse into "+n", which opens their list. The "+n" never cover each other or a band, an open list stays open
// while the clock runs, and a right-to-left page draws the "+n" on its side.
const packageRoot = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(packageRoot, "dist/styles.css"), "utf8");
const entry = resolve(import.meta.dir, "calendar-crowded.fixture.ts");
const fixture = `
import { createComponent } from "solid-js";
import { render } from "solid-js/web";
import { Calendar, MONTH_MAX_LANES, CALENDAR_TIME_MAX_LANES, planCalendarSnapshot } from ${JSON.stringify(resolve(packageRoot, "dist/browser/index.js"))};
const options = window.fixtureOptions;
${overflowFixture}
const titles = [
  "Jährliche Sicherheitsunterweisung für alle Lagermitarbeitenden einschließlich Aushilfen und Nachtschicht",
  "X",
  "Benachrichtigungseinstellungen im Lagerverwaltungssystem prüfen",
  "Standup",
  "Lieferantencall Spedition Nord",
  "Đặng Thị Ngọc Hân · Rückruf",
];
const pad = (value) => String(value).padStart(2, "0");
const at = (minute) => "2026-11-05T" + pad(Math.floor(minute / 60)) + ":" + pad(minute % 60) + ":00+01:00";
const events = Array.from({ length: 30 }, (_, index) => {
  const start = 7 * 60 + Math.floor(index / 3) * 40 + (index % 3) * 10;
  return {
    id: "e" + index,
    title: titles[index % titles.length] + " " + (index + 1),
    start: at(start),
    end: at(start + 90 + (index % 4) * 30),
    color: ["blue", "amber", "emerald", "violet"][index % 4],
    // a colour the host got wrong: the band keeps a fill and an edge
    ...(index === 0 ? { colorHex: "rot" } : {}),
  };
});
// alone in the evening, 50 minutes: on a phone its hour is lower than on a wide screen, and its title still fits whole
events.push({
  id: "e30",
  title: "Rückruf Steuerbüro wegen Jahresabschluss und Umsatzsteuervoranmeldung",
  start: at(19 * 60),
  end: at(19 * 60 + 50),
  color: "cyan",
  // faces and a link count beside the time stay inside the band
  attendees: [{ name: "Lea Berg" }, { name: "Jonas Hahn" }],
  links: [{ label: "Agenda", href: "https://example.org/agenda" }],
});
render(() => createComponent(Calendar, { view: options.view, date: "2026-11-05", events: overflowOptions.fullDay ? overflowDaySnapshot : events, timeZone: "Europe/Berlin", dayHours: overflowOptions.legacy ? undefined : [7, 21], range: overflowOptions.omittedByDay ? { from: "2026-11-05", to: "2026-11-09" } : undefined, omittedByDay: overflowOptions.fullDay ? { ...overflowDayOmitted, ...overflowOptions.omittedByDay } : overflowOptions.omittedByDay, loadDay: overflowOptions.load ? window.calendarOverflowFixture.loadDay : undefined }), document.getElementById("host"));
`;
const build = await Bun.build({
  entrypoints: [entry],
  files: { [entry]: fixture },
  target: "browser",
  conditions: browserTestConditions,
  format: "iife",
});
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the crowded calendar fixture.");
const script = await build.outputs[0]!.text();

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

const open = async (view: "week" | "day", width: number, dir: "ltr" | "rtl" = "ltr", time = "2026-11-05T06:30:00+01:00"): Promise<Page> => {
  const touch = width < 768;
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    timezoneId: "Europe/Berlin",
    reducedMotion: "reduce",
    hasTouch: touch,
    isMobile: touch && browserName === "chromium",
  });
  page.setDefaultTimeout(4000);
  // the clock runs, so the free time and now move as they do for a reader
  await page.clock.install({ time: new Date(time) });
  await page.setContent(
    `<!doctype html><html lang="de" dir="${dir}"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>body{margin:0}#host{height:100vh;display:flex;flex-direction:column}#host>*{flex:1}</style></head><body class="k2b-ui"><div id="host"></div><script>window.fixtureOptions = ${JSON.stringify({ view })}</script><script>${script}</script></body></html>`,
  );
  await page.locator(".k2b-calendar-band").first().waitFor();
  await settled(page);
  return page;
};

/** Every band of 5 November: its title's lines, how far the title reaches, and whether a line is wider than the band. */
const bands = (page: Page) =>
  page.evaluate(() => {
    const all = [...document.querySelectorAll<HTMLElement>(".k2b-calendar-band")];
    return all.flatMap((band, index) => {
      const title = band.querySelector<HTMLElement>(".k2b-calendar-event__title");
      const event = band.querySelector<HTMLElement>(".k2b-calendar-event");
      if (!title || !event || band.getBoundingClientRect().width === 0) return [];
      const inner = event.getBoundingClientRect();
      const padding = Number.parseFloat(getComputedStyle(event).paddingBottom);
      const box = title.getBoundingClientRect();
      const line = Number.parseFloat(getComputedStyle(title).lineHeight);
      const rect = band.getBoundingClientRect();
      const meta = band.querySelector<HTMLElement>(".k2b-calendar-event__meta");
      const metaBottom = meta && getComputedStyle(meta).display !== "none" ? meta.getBoundingClientRect().bottom : box.bottom;
      // the bands painted over this one: later in its column, starting lower, where they meet it
      const over = all.slice(index + 1).filter((other) => {
        const next = other.getBoundingClientRect();
        return (
          other.parentElement === band.parentElement &&
          next.top > rect.top + 0.5 &&
          next.top < rect.bottom &&
          next.left < rect.right - 0.5 &&
          rect.left < next.right - 0.5
        );
      });
      return [
        {
          id: band.dataset.calendarEntry ?? "",
          top: rect.top,
          bottom: rect.bottom,
          // the title ends inside the band's padding box, not cut by its edge
          inside: box.bottom <= inner.bottom - padding + 0.5,
          // a whole number of lines
          whole: Math.abs(box.height / line - Math.round(box.height / line)) < 0.05,
          // a title of several lines has no line wider than itself: then no word ends in "…" of its own (a title of one
          // line may end in "…" once)
          wide: getComputedStyle(title).whiteSpace !== "nowrap" && title.scrollWidth > title.clientWidth + 1,
          titleFirst: Boolean(
            // the time follows the title, alone or in the row beside faces and links
            title.nextElementSibling?.matches(".k2b-calendar-event__meta, .k2b-calendar-event__row") ||
              !band.querySelector(".k2b-calendar-event__meta"),
          ),
          lines: Math.round(box.height / line),
          // a title on one line is one line of text cut once at its end, never a wrapped first word with the rest hidden
          cutOnce:
            Math.round(box.height / line) !== 1 ||
            (() => {
              const range = document.createRange();
              range.selectNodeContents(title);
              return new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top))).size <= 1;
            })(),
          // a time is never cut inside its digits: what does not fit beside the start time drops whole
          timesWhole: [...band.querySelectorAll<HTMLElement>(".k2b-calendar-event__meta")]
            .filter((meta) => getComputedStyle(meta).display !== "none" && /\d\d:\d\d/.test(meta.textContent ?? ""))
            .every((meta) => {
              const outer = meta.getBoundingClientRect();
              const pieces = [...meta.children].map((piece) => piece.getBoundingClientRect());
              return (
                pieces.length > 0 &&
                pieces.every(
                  (piece) => piece.top >= outer.bottom - 0.5 || (piece.left >= outer.left - 0.5 && piece.right <= outer.right + 0.5),
                )
              );
            }),
          // faces and the link count beside the time stay inside the band
          extrasInside: [...band.querySelectorAll<HTMLElement>(".k2b-calendar-event__extras")]
            .filter((extras) => getComputedStyle(extras).display !== "none" && extras.getClientRects().length > 0)
            .every((extras) => extras.getBoundingClientRect().right <= rect.right + 0.5),
          // filled in its colour, with a fine edge of 1 px all around and no stripe at its start
          filled: getComputedStyle(band).backgroundColor !== "rgb(255, 255, 255)",
          edge:
            getComputedStyle(band).boxShadow.includes("0px 0px 0px 1px inset") &&
            !/ -?[1-9][\d.]*px 0px 0px/.test(getComputedStyle(band).boxShadow),
          // a band laid over this one (a phone's week) starts below its title and time
          clear: over.every((other) => Math.max(box.bottom, metaBottom) <= other.getBoundingClientRect().top + 0.5),
        },
      ];
    });
  });

/** The boxes of the "+n" buttons and of the bands, in the page's pixels. */
const boxes = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((elements) =>
    elements
      .map((element) => element.getBoundingClientRect())
      .filter((rect) => rect.width > 0)
      .map((rect) => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom })),
  );

type Box = { left: number; right: number; top: number; bottom: number };
const cover = (one: Box, other: Box) =>
  one.left < other.right - 0.5 && other.left < one.right - 0.5 && one.top < other.bottom - 0.5 && other.top < one.bottom - 0.5;

for (const view of ["week", "day"] as const)
  for (const width of [1440, 390])
    test(`${view}, ${width} px: 30 overlapping entries keep whole lines, no "…" per word, and the rest collapse into "+n"`, async () => {
      // 07:50: the first entries run, so their time says how much is left ("noch 40 Min")
      const page = await open(view, width, "ltr", "2026-11-05T07:50:00+01:00");
      try {
        const shown = await bands(page);
        expect(shown.length).toBeGreaterThan(0);
        for (const band of shown) {
          expect({
            id: band.id,
            inside: band.inside,
            whole: band.whole,
            wide: band.wide,
            titleFirst: band.titleFirst,
            twoLinesAtMost: band.lines <= 2,
            filled: band.filled,
            edge: band.edge,
            clear: band.clear,
            cutOnce: band.cutOnce,
            timesWhole: band.timesWhole,
            extrasInside: band.extrasInside,
          }).toEqual({
            id: band.id,
            inside: true,
            whole: true,
            wide: false,
            titleFirst: true,
            twoLinesAtMost: true,
            filled: true,
            edge: true,
            clear: true,
            cutOnce: true,
            timesWhole: true,
            extrasInside: true,
          });
        }
        // at most two bands at any time; the rest are counted in "+n" buttons, and together they are all 31
        for (const band of shown)
          expect(shown.filter((other) => other.top <= band.top + 0.5 && other.bottom > band.top + 0.5).length).toBeLessThanOrEqual(2);
        const more = page.locator(".k2b-calendar-more");
        expect(await more.count()).toBeGreaterThan(0);
        const counts = await more.evaluateAll((buttons) => buttons.map((button) => Number(button.textContent?.replace("+", "") ?? 0)));
        expect(shown.length + counts.reduce((sum, count) => sum + count, 0)).toBe(31);
        // no "+n" covers another or a band
        const chips = await boxes(page, ".k2b-calendar-more");
        // each "+n" lies whole inside its day's column
        const outside = await page.locator(".k2b-calendar-more").evaluateAll(
          (buttons) =>
            buttons.filter((button) => {
              const rect = button.getBoundingClientRect();
              const column = button.parentElement?.getBoundingClientRect();
              return !column || rect.left < column.left - 0.5 || rect.right > column.right + 0.5;
            }).length,
        );
        expect(outside).toBe(0);
        const drawn = await boxes(page, ".k2b-calendar-band");
        for (const [index, chip] of chips.entries()) {
          expect(chips.filter((other, each) => each !== index && cover(chip, other))).toEqual([]);
          expect(drawn.filter((band) => cover(chip, band))).toEqual([]);
        }
        // "+n" opens the list of the entries it stands for; Escape closes it and gives the focus back to the "+n"
        const first = more.first();
        // its name starts with what it shows (WCAG 2.5.3)
        const name = (await first.getAttribute("aria-label")) ?? "";
        expect(name).toMatch(/^\+(1 weiterer Termin|\d+ weitere Termine) ab \d\d:\d\d$/);
        expect(name.startsWith((await first.textContent()) ?? "-")).toBe(true);
        await first.click();
        // the list is named by its heading, without the "+" the button shows
        const list = page.locator(".k2b-calendar-popover:popover-open");
        await list.waitFor();
        expect(await list.getAttribute("aria-label")).toMatch(/^(1 weiterer Termin|\d+ weitere Termine) ab \d\d:\d\d$/);
        expect(await list.getAttribute("aria-label")).toBe(await list.locator(".k2b-calendar-day-list__title").innerText());
        expect(await list.locator("[data-calendar-event]").count()).toBe(counts[0] ?? 0);
        // the list opens towards the days, from the column's end where the "+n" stands, never past the calendar's edge
        const chipRight = await first.evaluate((button) => button.getBoundingClientRect().right);
        const placed = await list.evaluate((element) => element.getBoundingClientRect());
        // on a phone there is not always room towards the days: then it stands at the screen's start
        expect(placed.right <= chipRight + 0.5 || placed.left <= 8.5).toBe(true);
        await page.keyboard.press("Escape");
        await list.waitFor({ state: "hidden" });
        expect(await first.evaluate((button) => document.activeElement === button)).toBe(true);
        // a click with no press before it right after Escape (a screen reader's) opens it again
        await first.dispatchEvent("click", { detail: 1 });
        await list.waitFor();
        await page.keyboard.press("Escape");
        await list.waitFor({ state: "hidden" });
        // pressing the "+n" of an open list closes it, and it stays closed
        await first.click();
        await list.waitFor();
        await first.click();
        await list.waitFor({ state: "hidden" });
        await settled(page);
        expect(await list.isVisible()).toBe(false);
        // an activation without a press before it (a screen reader's click) opens it
        await first.dispatchEvent("click", { detail: 1 });
        await list.waitFor();
        await page.keyboard.press("Escape");
        await list.waitFor({ state: "hidden" });
      } finally {
        await page.close();
      }
    });

for (const view of ["week", "day"] as const)
  test(`${view}: an open "+n" list stays open with its focus while the clock moves the free time`, async () => {
    // 16:14, after the last entry: the free time starts at 16:15, two minutes later at 16:30
    const page = await open(view, 1440, "ltr", "2026-11-05T16:14:00+01:00");
    try {
      const first = page.locator(".k2b-calendar-more").first();
      await first.click();
      const list = page.locator(".k2b-calendar-popover:popover-open");
      await list.waitFor();
      await list.locator("[data-calendar-event]").first().focus();
      await list.evaluate((element) => element.setAttribute("data-mark", "1"));
      // two minutes on: now moves, and with it the free time of the day
      await page.clock.runFor(120_000);
      await settled(page);
      expect(
        await page.evaluate(() => {
          const open = document.querySelector<HTMLElement>(".k2b-calendar-popover:popover-open");
          return { open: open?.dataset.mark === "1", focus: Boolean(open?.contains(document.activeElement)) };
        }),
      ).toEqual({ open: true, focus: true });
    } finally {
      await page.close();
    }
  });

test('right to left: a band has its edge all around and no stripe on either side, also when selected, and the "+n" on the left', async () => {
  const page = await open("week", 1440, "rtl");
  try {
    const band = page.locator(".k2b-calendar-band[data-calendar-entry='e1']");
    const edge = () => band.evaluate((element) => getComputedStyle(element).boxShadow);
    const stripe = / -?[1-9][\d.]*px 0px 0px/;
    expect(await edge()).toContain("0px 0px 0px 1px inset");
    expect(await edge()).not.toMatch(stripe);
    await band.locator(".k2b-calendar-event").click();
    await page.waitForFunction(() => document.querySelector(".k2b-calendar-band[data-calendar-entry='e1'] [data-selected='true']"));
    expect(await edge()).toContain("0px 0px 0px 1px inset");
    expect(await edge()).not.toMatch(stripe);
    // the "+n" at the column's end: on the left of the bands beside it
    const chip = (await boxes(page, ".k2b-calendar-more"))[0]!;
    const beside = (await boxes(page, ".k2b-calendar-band")).filter((rect) => rect.top < chip.bottom && rect.bottom > chip.top);
    expect(beside.length).toBeGreaterThan(0);
    for (const rect of beside) expect(chip.right).toBeLessThanOrEqual(rect.left + 0.5);
  } finally {
    await page.close();
  }
});

for (const view of ["week", "day"] as const)
  test(`${view}, 390 px: the head is one row, and the views are a menu, never a segmented control`, async () => {
    const page = await open(view, 390);
    try {
      // every control of the head crosses one line across it: one row
      const oneRow = await page.locator(".k2b-calendar-header").evaluate((head) => {
        const boxes = [...head.querySelectorAll<HTMLElement>("a, button")]
          .filter((element) => element.getClientRects().length > 0 && !element.closest("[popover], [role='menu']"))
          .map((element) => element.getBoundingClientRect());
        return Math.max(...boxes.map((box) => box.top)) < Math.min(...boxes.map((box) => box.bottom));
      });
      expect(oneRow).toBe(true);
      expect(await page.locator(".k2b-calendar-header .k2b-segmented-control").isVisible()).toBe(false);
      // the menu names the view on screen and offers the others
      const trigger = page.locator(".k2b-calendar-view-menu__trigger");
      expect(await trigger.textContent()).toContain(view === "week" ? "Woche" : "Tag");
      await trigger.click();
      const options = page.locator(".k2b-calendar-view-menu__list:popover-open .k2b-calendar-view-menu__item");
      await options.first().waitFor();
      expect(await options.allTextContents()).toEqual(["Tag", "Woche", "Monat", "Jahr"]);
      expect(await options.filter({ hasText: view === "week" ? "Woche" : "Tag" }).getAttribute("aria-current")).toBe("true");
      // the list stands below its button, inside the screen
      const list = await page.locator(".k2b-calendar-view-menu__list").evaluate((element) => element.getBoundingClientRect().toJSON());
      const button = await trigger.evaluate((element) => element.getBoundingClientRect().toJSON());
      expect(list.top).toBeGreaterThanOrEqual(button.bottom);
      expect(list.right).toBeLessThanOrEqual(390);
    } finally {
      await page.close();
    }
  });

test('right to left, 390 px: the view list stays on the screen, and "+n" reads "+2"', async () => {
  const page = await open("week", 390, "rtl");
  try {
    await page.locator(".k2b-calendar-view-menu__trigger").click();
    const list = page.locator(".k2b-calendar-view-menu__list:popover-open");
    await list.waitFor();
    const box = await list.evaluate((element) => element.getBoundingClientRect().toJSON());
    expect(box.left).toBeGreaterThanOrEqual(7.5);
    expect(box.right).toBeLessThanOrEqual(390 - 7.5);
    // a resize closes it: its button may have moved
    await page.setViewportSize({ width: 380, height: 900 });
    await list.waitFor({ state: "hidden" });
    expect(
      await page
        .locator(".k2b-calendar-more bdi")
        .first()
        .evaluate((element) => getComputedStyle(element).direction),
    ).toBe("ltr");
  } finally {
    await page.close();
  }
});

for (const view of ["week", "day"] as const) testCalendarOverflow({ browser: () => browser, css, script, view });
