import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { browserName, browserTestConditions, launchBrowser, settled } from "../../test/browser";

// An entry of the day and week views is its tinted box in its colour with a fine edge in the same hue, never an
// accent stripe at its start; free time is a quiet tinted pill with its text only. The shipped stylesheet decides.
const packageRoot = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(packageRoot, "dist/styles.css"), "utf8");
const entry = resolve(import.meta.dir, "calendar-entry-look.fixture.ts");
const build = await Bun.build({
  entrypoints: [entry],
  files: {
    [entry]: `
import { createComponent } from "solid-js";
import { render } from "solid-js/web";
import { Calendar } from ${JSON.stringify(resolve(packageRoot, "dist/browser/index.js"))};
const event = (id, title, start, end, colorHex) => ({ id, title, start: start + ":00+02:00", end: end + ":00+02:00", colorHex });
render(
  () =>
    createComponent(Calendar, {
      view: window.fixtureView,
      date: "2026-10-06",
      events: [
        event("sync", "Weekly sync", "2026-10-06T09:00", "2026-10-06T10:00", "#0ea5e9"),
        event("plan", "Planning", "2026-10-06T09:30", "2026-10-06T11:00", "#8b5cf6"),
        event("review", "Design review", "2026-10-06T14:00", "2026-10-06T15:30", "#ec4899"),
        // running at the pinned clock, Monday 08:00
        event("call", "Supplier call", "2026-10-05T07:30", "2026-10-05T09:00", "#8b5cf6"),
      ],
      range: { from: "2026-10-05", to: "2026-10-12" },
      timeZone: "Europe/Berlin",
      dayHours: [6, 22],
      renderQuickCreate: () => document.createElement("div"),
    }),
  document.getElementById("host"),
);
`,
  },
  target: "browser",
  conditions: browserTestConditions,
  format: "iife",
});
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the calendar entry fixture.");
const script = await build.outputs[0]!.text();

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

/** Starts the page's wall clock on Monday 5 October 2026, 08:00 in Berlin, so Tuesday's free time lies ahead and shows. */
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

describe(`calendar entries in ${browserName}`, () => {
  for (const view of ["week", "day"] as const)
    for (const width of [1440, 390])
      test(`${view}, ${width} px: entries draw no stripe at their start, a running one no fill, and free time is a tinted pill with text only`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 900 }, timezoneId: "Europe/Berlin", reducedMotion: "reduce" });
        try {
          // setContent writes into this same window, so the pin holds for the fixture.
          await page.evaluate(pinPageClock, Date.parse("2026-10-05T06:00:00Z"));
          await page.setContent(
            `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style>` +
              "<style>html, body { margin: 0 } #host { height: 100vh; display: flex; flex-direction: column } #host > * { flex: 1 }</style></head>" +
              `<body class="k2b-ui"><div id="host"></div><script>window.fixtureView = ${JSON.stringify(view)}</script><script>${script}</script></body></html>`,
          );
          await page.locator(".k2b-calendar-band").first().waitFor();
          await settled(page);
          const look = await page.evaluate(() => {
            // Each shadow as its four lengths and whether it is inset; colours may carry commas, lengths never do.
            const shadows = (value: string) =>
              [...value.matchAll(/(-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px( inset)?/g)].map((match) => ({
                x: Number(match[1]),
                y: Number(match[2]),
                spread: Number(match[4]),
                inset: Boolean(match[5]),
              }));
            const bands = [...document.querySelectorAll<HTMLElement>(".k2b-calendar-band")].map((band) => {
              const style = getComputedStyle(band);
              const list = shadows(style.boxShadow);
              return {
                stripe: list.some((shadow) => shadow.inset && shadow.x !== 0),
                ring: list.some((shadow) => shadow.inset && shadow.x === 0 && shadow.y === 0 && shadow.spread === 1),
                borders: [style.borderLeftWidth, style.borderRightWidth],
              };
            });
            const probe = document.createElement("span");
            probe.style.background = "var(--k2b-surface)";
            document.querySelector(".k2b-ui")!.append(probe);
            const surface = getComputedStyle(probe).backgroundColor;
            probe.remove();
            const pills = [...document.querySelectorAll<HTMLElement>(".k2b-calendar-gap:not([data-past]) .k2b-calendar-gap__button")].map(
              (pill) => {
                const style = getComputedStyle(pill);
                return {
                  icon: pill.querySelector("i") !== null,
                  border: style.borderTopWidth,
                  tinted: style.backgroundColor !== surface && style.backgroundColor !== "rgba(0, 0, 0, 0)",
                };
              },
            );
            // The running entry keeps one even tint: nothing paints the time that passed over it.
            const running = [...document.querySelectorAll<HTMLElement>(".k2b-calendar-band[data-running='true']")].map((band) => ({
              fill: band.querySelector(".k2b-calendar-band__fill") !== null,
              progress: band.style.getPropertyValue("--k2b-calendar-progress"),
            }));
            return { bands, pills, running };
          });
          // Monday's running entry shows only in the week on a desktop; the phone and the day view open on Tuesday.
          if (view === "week" && width === 1440) expect(look.running.length).toBe(1);
          expect(look.running.filter((band) => band.fill || band.progress)).toEqual([]);
          expect(look.bands.length).toBeGreaterThan(0);
          expect(look.bands.filter((band) => band.stripe || band.borders[0] !== band.borders[1])).toEqual([]);
          expect(look.bands.every((band) => band.ring)).toBe(true);
          expect(look.pills.length).toBeGreaterThan(0);
          expect(look.pills.filter((pill) => pill.icon || pill.border !== "0px" || !pill.tinted)).toEqual([]);
        } finally {
          await page.close();
        }
      });
});
