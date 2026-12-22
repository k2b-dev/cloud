import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, settled } from "../../test/browser";

// #924: the period title zooms out. The day and the week go to the month, the month to the year, and the year opens
// Go to; a host with links gets a link, a host with callbacks a button. The text stays where it was.
const packageRoot = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(packageRoot, "dist/styles.css"), "utf8");
const entry = resolve(import.meta.dir, "calendar-title-zoom.fixture.ts");
const fixture = `
import { createComponent } from "solid-js";
import { render } from "solid-js/web";
import { Calendar } from ${JSON.stringify(resolve(packageRoot, "dist/browser/index.js"))};
const options = window.zoomOptions;
const key = (date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(date);
const api = (window.zoomFixture = { changes: [] });
render(() => createComponent(Calendar, {
  view: options.view, date: "2026-10-09", timeZone: "Europe/Berlin", events: [], dayHours: [6, 22],
  ...(options.views ? { views: options.views } : {}),
  ...(options.links
    ? {
        getDateHref: (date, view) => "/calendar?view=" + view + "&date=" + key(date),
        getViewHref: (view) => "/calendar?view=" + view,
        onNavigateHref: (href) => api.changes.push(["link", href]),
      }
    : {
        onViewChange: (view) => api.changes.push(["view", view]),
        onDateChange: (date, view) => api.changes.push(["date", key(date), view]),
      }),
}), document.getElementById("host"));
`;
const build = await Bun.build({
  entrypoints: [entry],
  files: { [entry]: fixture },
  target: "browser",
  conditions: ["browser"],
  format: "iife",
});
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the title zoom fixture.");
const script = await build.outputs[0]!.text();

type Options = { view: "day" | "week" | "month" | "year"; views?: string[]; links?: boolean };
type ZoomFixture = { changes: string[][] };

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

/**
 * Starts the page's wall clock on the fixture's Friday and lets it flow from there. Only `Date` changes: the calendar
 * reads today from it, and the test needs no fake timers, animation frames or `performance`.
 */
const pinDate = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

const open = async (options: Options): Promise<Page> => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, timezoneId: "Europe/Berlin", reducedMotion: "reduce" });
  if (options.links) {
    await page.route("https://calendar.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
    await page.goto("https://calendar.test/calendar");
  }
  await page.setContent(
    `<!doctype html><html lang="en"><head><style>${css}</style><style>body{margin:0}#host{height:100vh;display:flex;flex-direction:column}#host>*{flex:1}</style></head><body class="k2b-ui"><div id="host"></div><script>(${pinDate})(${Date.parse("2026-10-09T08:48:00Z")});window.zoomOptions = ${JSON.stringify(options)}</script><script>${script}</script></body></html>`,
  );
  await page.locator(".k2b-calendar-header__zoom").waitFor();
  return page;
};
const recorded = (page: Page) => page.evaluate(() => (window as unknown as { zoomFixture: ZoomFixture }).zoomFixture);

for (const [view, target] of [
  ["day", "month"],
  ["week", "month"],
  ["month", "year"],
] as const)
  test(`the ${view} view's title shows the ${target} at the shown date, as a button and as a link`, async () => {
    const page = await open({ view });
    try {
      const zoom = page.locator("button.k2b-calendar-header__zoom");
      expect(await zoom.getAttribute("title")).toBe(`Switch the calendar to the ${target} view`);
      // the title's text keeps the place it had as plain text: at the start of the title's padding
      const place = await page.locator(".k2b-calendar-header__title").evaluate((title) => {
        const text = title.querySelector(".k2b-calendar-header__zoom")!.firstChild!;
        const range = document.createRange();
        range.selectNodeContents(text);
        return Math.round(
          range.getBoundingClientRect().left - title.getBoundingClientRect().left - Number.parseFloat(getComputedStyle(title).paddingLeft),
        );
      });
      expect(place).toBe(0);
      await zoom.click();
      await settled(page);
      // the day and the week open the month at the day they show, as the view switcher does; the month keeps the date
      const shown = view === "week" ? "2026-10-05" : "2026-10-09";
      expect((await recorded(page)).changes).toEqual(
        view === "month"
          ? [["view", target]]
          : [
              ["view", target],
              ["date", shown, target],
            ],
      );
    } finally {
      await page.close();
    }
    // a host with links gets the address of the larger view at the shown date, which also works before any script
    const linked = await open({ view, links: true });
    try {
      const shown = view === "week" ? "2026-10-05" : "2026-10-09";
      expect(await linked.locator("a.k2b-calendar-header__zoom").getAttribute("href")).toBe(`/calendar?view=${target}&date=${shown}`);
    } finally {
      await linked.close();
    }
  }, 20_000);

test("zooming leaves another window to the browser and takes a same-frame link exactly once", async () => {
  const page = await open({ view: "day", links: true });
  try {
    const zoom = page.locator("a.k2b-calendar-header__zoom");
    const handled = await zoom.evaluate((link) => {
      document.head.insertAdjacentHTML("beforeend", '<base target="_blank">');
      let taken = false;
      window.addEventListener(
        "click",
        (event) => {
          taken = event.defaultPrevented;
          event.preventDefault();
        },
        { once: true },
      );
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      return taken;
    });
    expect(handled).toBe(false);
    expect((await recorded(page)).changes).toEqual([]);
    await zoom.evaluate((link) => link.setAttribute("target", "_SELF"));
    await zoom.click();
    expect((await recorded(page)).changes).toEqual([["link", "/calendar?view=month&date=2026-10-09"]]);
    expect(page.url()).toBe("https://calendar.test/calendar");
  } finally {
    await page.close();
  }
}, 20_000);

test("the year's title opens Go to, and a day without a month view zooms to the year", async () => {
  const page = await open({ view: "year" });
  try {
    const zoom = page.locator("button.k2b-calendar-header__zoom");
    expect(await zoom.getAttribute("title")).toBe("Jump to a date or a week number");
    await zoom.click();
    await page.getByRole("dialog", { name: "Go to" }).waitFor();
  } finally {
    await page.close();
  }
  const day = await open({ view: "day", views: ["day", "week", "year"] });
  try {
    await day.locator("button.k2b-calendar-header__zoom").click();
    await settled(day);
    expect((await recorded(day)).changes[0]).toEqual(["view", "year"]);
  } finally {
    await day.close();
  }
}, 20_000);
