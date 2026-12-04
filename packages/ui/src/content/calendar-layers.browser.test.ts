import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, browserTestConditions, launchBrowser, settled } from "../../test/browser";

// The layers of a day or week (maintainer on the approved calendar, grids-v2-neu v11): the hour lines lie behind the
// entries, which are opaque, so no line runs through an entry; only the blue now line lies above them, also above a
// running entry it crosses and above one that holds the focus.
const dist = resolve(import.meta.dir, "../../dist");
const css = `${readFileSync(resolve(dist, "styles.css"), "utf8")}\n${readFileSync(resolve(dist, "v2.css"), "utf8")}`;
const entry = resolve(import.meta.dir, "calendar-layers.fixture.ts");
const fixture = `
import { createComponent } from "solid-js";
import { render } from "solid-js/web";
import { Calendar } from ${JSON.stringify(resolve(dist, "browser/index.js"))};
import { Canvas } from ${JSON.stringify(resolve(dist, "browser/v2/index.js"))};
const events = [
  { id: "run", title: "Inspektion annehmen", start: "2026-11-30T09:00:00+01:00", end: "2026-11-30T10:30:00+01:00", colorHex: "#2563eb", href: "#run" },
  { id: "long", title: "Lastenrad, Bremse vorne", start: "2026-12-01T08:30:00+01:00", end: "2026-12-01T12:00:00+01:00", colorHex: "#008f4c", href: "#long" },
];
const calendar = () => createComponent(Calendar, {
  view: window.fixtureView,
  date: "2026-11-30",
  events,
  timeZone: "Europe/Berlin",
  firstDayOfWeek: 1,
  dayHours: [8, 18],
  getEventHref: (event) => event.href,
});
// in a v2 screen the calendar is the drawing of a Canvas
render(() => createComponent(Canvas, { label: "Kalender", height: "fill", get children() { return calendar(); } }), document.getElementById("host"));
`;
const build = await Bun.build({
  entrypoints: [entry],
  files: { [entry]: fixture },
  target: "browser",
  conditions: browserTestConditions,
  format: "iife",
});
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the calendar layers fixture.");
const script = await build.outputs[0]!.text();

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

const open = async (view: "week" | "day"): Promise<Page> => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, timezoneId: "Europe/Berlin" });
  page.setDefaultTimeout(4000);
  // Monday 30.11.2026, 10:18: the entry "Inspektion annehmen" runs
  await page.clock.install({ time: new Date("2026-11-30T10:18:00+01:00") });
  await page.setContent(
    `<!doctype html><html lang="de"><head><style>${css}</style><style>body{margin:0}#host{height:100vh;display:flex;flex-direction:column}#host>*{flex:1}</style></head><body class="k2b-ui k2-ui"><div id="host"></div><span id="grip" style="position:fixed;z-index:3;left:-5px;top:440px;width:11px;height:20px;background:#ccc"></span><script>window.fixtureView = ${JSON.stringify(view)}</script><script>${script}</script></body></html>`,
  );
  await page.locator(".k2b-calendar-band").first().waitFor();
  await page.addStyleTag({ content: ".k2b-calendar-now { pointer-events: auto !important; }" });
  await settled(page);
  return page;
};

/**
 * What lies on top at a point: the entry it belongs to or the now line. The now line lets the pointer through
 * (`pointer-events: none`), so the page hit-tests it for the test, which then sees what is painted on top.
 */
const topAt = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([x, y]) => {
      const element = document.elementFromPoint(x, y);
      return {
        entry: element?.closest("[data-calendar-entry]")?.getAttribute("data-calendar-entry") ?? null,
        now: Boolean(element?.closest(".k2b-calendar-now")),
      };
    },
    [x, y] as const,
  );

for (const view of ["week", "day"] as const)
  test(`${view} (${browserName}): the entries cover the hour lines, the now line lies above them`, async () => {
    const page = await open(view);
    try {
      const running = page.locator('[data-calendar-entry="run"]');
      const box = (await running.boundingBox())!;
      // an opaque fill: no alpha below 1 in its colour (`rgba(…, 0.x)` or `color(srgb … / 0.x)`)
      expect(await running.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toMatch(/rgba|transparent|\/\s*0?\.\d/);
      // the hour line of 10:00 runs behind the entry
      const lines = await page.evaluate(
        ([top, bottom]) =>
          [...document.querySelectorAll(".k2b-calendar-week__line, .k2b-calendar-day__line, [class*='__line']")]
            .map((line) => line.getBoundingClientRect().top)
            .filter((y) => y > top + 2 && y < bottom - 2),
        [box.y, box.y + box.height] as const,
      );
      expect(lines.length).toBeGreaterThanOrEqual(1);
      for (const y of lines) expect((await topAt(page, box.x + box.width / 2, y + 0.5)).entry).toBe("run");
      // the now line at 10:18 crosses the running entry and stays on top of it, also while the entry holds the focus
      const now = (await page.locator(".k2b-calendar-now").first().boundingBox())!;
      expect(now.y).toBeGreaterThan(box.y);
      expect(now.y).toBeLessThan(box.y + box.height);
      expect((await topAt(page, box.x + box.width / 2, now.y + now.height / 2)).now).toBe(true);
      await running.locator("a").first().focus();
      await settled(page);
      expect((await topAt(page, box.x + box.width / 2, now.y + now.height / 2)).now).toBe(true);
      // a part of the page that overlaps the drawing's edge, as the workspace's grip overlaps a pane, stays above the
      // calendar's sticky hour gutter: the drawing's layers stay inside its Canvas
      expect(await page.evaluate(() => document.elementFromPoint(3, 450)?.id)).toBe("grip");
    } finally {
      await page.close();
    }
  });
