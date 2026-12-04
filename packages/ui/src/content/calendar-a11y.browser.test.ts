import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type axeCore from "axe-core";
import type { Browser, Page } from "playwright";
import { browserName, browserTestConditions, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";

declare global {
  interface Window {
    axe?: typeof axeCore;
  }
}

const dist = resolve(import.meta.dir, "../../dist");
const css = readFileSync(resolve(dist, "styles.css"), "utf8");
// Reuse the axe injection used by base.browser.test.ts and the input browser suites.
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", import.meta.dir), "utf8");
const entry = resolve(import.meta.dir, "calendar-a11y.fixture.ts");
const build = await Bun.build({
  entrypoints: [entry],
  files: {
    [entry]: `
import { createComponent } from "solid-js";
import { render } from "solid-js/web";
import { Calendar } from ${JSON.stringify(resolve(dist, "browser/index.js"))};
const options = window.calendarA11yOptions;
const events = [
  { id: "past", title: "Morning review", start: "2026-11-05T07:00:00+01:00", end: "2026-11-05T08:30:00+01:00" },
  { id: "trip", title: "Autumn trip", start: "2026-10-28", end: "2026-11-12", allDay: true, color: "violet" },
  ...Array.from({ length: 12 }, (_, index) => ({
    id: "entry-" + index, title: "Planning " + (index + 1),
    start: "2026-11-05T10:00:00+01:00", end: "2026-11-05T12:00:00+01:00",
    color: ["blue", "amber", "emerald", "violet"][index % 4],
    href: "/events/entry-" + index,
    location: "Meeting room", description: "Review the delivery schedule.",
    attendees: [{ name: "Lea Berg" }], links: [{ label: "Agenda", href: "/agenda" }],
  })),
];
render(() => createComponent(Calendar, {
  view: options.view, date: "2026-11-05", events, dayHours: [6, 22],
  timeZone: "Europe/Berlin", dateConfig: { locale: "de" }, withWeekNumbers: true,
  dayBadges: { "2026-11-05": { label: "Delivery" } },
  getDateHref: (date, view) => "/calendar?date=" + date.toISOString() + "&view=" + view,
}), document.getElementById("host"));
`,
  },
  target: "browser",
  conditions: browserTestConditions,
  format: "iife",
});
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the calendar accessibility fixture.");
const script = await build.outputs[0]!.text();

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Pin Date while browser timers and animation frames keep running. */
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

const open = async (view: "month" | "week" | "day", width: number, theme: "light" | "dark") => {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    deviceScaleFactor: 2,
    timezoneId: "Europe/Berlin",
    reducedMotion: "reduce",
    hasTouch: width < 768,
    isMobile: width < 768 && browserName === "chromium",
  });
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  await page.route("http://calendar.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Calendar accessibility</title><style>${css}</style><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>body{margin:0}main{height:100vh;display:flex;flex-direction:column}h1{font-size:20px;margin:12px 16px}#host{flex:1;min-height:0;display:flex}#host>*{flex:1}</style></head><body class="k2b-ui" data-theme="${theme}"><main><h1>Calendar</h1><div id="host"></div></main></body></html>`,
    });
  });
  await page.goto("http://calendar.test/");
  await page.evaluate(pinPageClock, Date.parse("2026-11-05T10:30:00+01:00"));
  await page.addScriptTag({ content: `window.calendarA11yOptions = ${JSON.stringify({ view })};` });
  await page.addScriptTag({ content: script });
  await page.locator("[data-calendar-event]").first().waitFor();
  await page.evaluate(async () => {
    await Promise.all(["400 12px", "500 14px", "600 14px"].map((font) => document.fonts.load(`${font} 'Onest'`)));
  });
  await settled(page);
  await page.addScriptTag({ content: axeSource });
  return { page, errors };
};

const violations = (page: Page) =>
  page.evaluate(async () => {
    const result = await window.axe!.run(document, {
      resultTypes: ["violations"],
      rules: { "label-content-name-mismatch": { enabled: true } },
    });
    return result.violations.map((violation) => ({
      rule: violation.id,
      nodes: violation.nodes.map((node) => ({ target: node.target, summary: node.failureSummary, html: node.html })),
    }));
  });

for (const view of ["month", "week", "day"] as const)
  for (const width of [1440, 390])
    for (const theme of ["light", "dark"] as const)
      test(`calendar axe: ${view} at ${width} (${theme}), including overflow and event details`, async () => {
        const { page, errors } = await open(view, width, theme);
        try {
          const closed = await violations(page);
          const more = page
            .locator(
              view === "month"
                ? '.k2b-calendar-month__day[data-calendar-day-key="2026-11-05"] .k2b-calendar-month__more'
                : ".k2b-calendar-more",
            )
            .first();
          await more.click();
          await page.locator("[popover]:popover-open [data-calendar-event]").first().waitFor();
          await settled(page);
          const dayList = await violations(page);
          await page.locator("[popover]:popover-open [data-calendar-event]").filter({ hasText: "Planning" }).first().click();
          await page.locator('[data-kind="event"]:popover-open .k2b-calendar-detail').waitFor();
          await settled(page);
          const detail = await violations(page);
          expect({ closed, dayList, detail }).toEqual({ closed: [], dayList: [], detail: [] });
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }, 30_000);
