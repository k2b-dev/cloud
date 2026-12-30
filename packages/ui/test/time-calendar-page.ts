import { expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type axeCore from "axe-core";
import type { Browser, Page } from "playwright";
import { shippedV2Sheet } from "../scripts/v2-island-css";
import { launchBrowser, pageErrors, settled, waitInPage } from "./browser";
import { bundleV2Entry } from "./v2-bundle";
import type { CalendarScene } from "./v2-time-calendar.fixture";

declare global {
  interface Window {
    axe?: typeof axeCore;
  }
}
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", import.meta.dir), "utf8");

/** Pages with one time calendar, drawn by the server and taken over by the browser, for every browser test of it. */
export type CalendarPages = {
  open: (
    scene: CalendarScene,
    size: Size,
    run: (page: Page) => Promise<void>,
    options?: { early?: (page: Page) => Promise<void> },
  ) => Promise<void>;
  close: () => Promise<void>;
};
type Size = { width: number; height?: number; touch?: boolean; reducedMotion?: "reduce"; dark?: boolean };

/**
 * The trial views and the icons, whose font is not part of the library. Before the calendar is measured the page gives the
 * weeks their height and cuts off those that do not fit, as the real ones do it.
 */
const trial = `
  html, body { height: 100%; margin: 0 }
  #root { height: 100% }
  .ti { display: inline-block; width: 1em; height: 1em }
  .trial-pages { flex: 1; min-height: 0; overflow: hidden; display: flex }
  .trial-pages[data-axis="y"] { flex-direction: column }
  .trial-pages > div { flex: 0 0 100% }
  .trial-rows { flex: 1; overflow: hidden; margin-top: 28px }
  .trial-rows > div { box-sizing: border-box; height: var(--row, 100px); border-top: 1px solid var(--k2-line); transform: translateY(var(--shift, 0)) }
  .k2-tcal:not([data-measured]) .trial-rows > div { height: round(down, calc((100cqh - 84px) / var(--fit, var(--month, 6)) + 0.01px), 1px) }
  @container k2-tcal (height < 612px) { .trial-rows { --month: 5 } }
  @container k2-tcal (height < 484px) { .trial-rows { --month: 4 } }
  @container k2-tcal (height < 404px) { .trial-rows { --month: 3 } }
  @container k2-tcal (height < 324px) { .trial-rows { --month: 2 } }`;

export const calendarPages = async (): Promise<CalendarPages> => {
  const folder = mkdtempSync(resolve(tmpdir(), "k2-time-calendar-"));
  const file = resolve(folder, "server.js");
  const [serverCode, client, browser] = await Promise.all([
    bundleV2Entry("v2-time-calendar.server.tsx", "ssr"),
    bundleV2Entry("v2-time-calendar.client.tsx", "dom"),
    launchBrowser() as Promise<Browser>,
  ]);
  await Bun.write(file, serverCode);
  const server: { render: (scene: CalendarScene) => string; script: string } = await import(file);
  const css = shippedV2Sheet(resolve(import.meta.dir, ".."));
  return {
    async open(scene, { width, height = 820, touch = false, reducedMotion, dark = false }, run, { early } = {}) {
      const page = await browser.newPage({
        viewport: { width, height },
        hasTouch: touch,
        isMobile: touch,
        reducedMotion,
        timezoneId: "America/New_York",
      });
      page.setDefaultTimeout(5000);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="${scene.locale ?? "de"}"${dark ? ' class="dark"' : ""}><head><meta name="viewport" content="width=device-width">${server.script}<style>${css}${trial}</style></head>
           <body class="k2-ui"><div id="root">${server.render(scene)}</div></body></html>`,
        );
        await page.evaluate(likeTrackpad);
        await early?.(page);
        await page.evaluate((value) => Reflect.set(window, "calendarScene", value), scene as never);
        await page.addScriptTag({ content: client });
        await waitInPage(
          page,
          "the calendar to take over",
          () => document.body.hasAttribute("data-hydrated"),
          () => errors,
        );
        await settled(page);
        await run(page);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    },
    async close() {
      await browser.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
};

/**
 * What axe finds wrong in the calendar as it stands. Targets that match `low` are smaller than it wants by design, and what
 * lies in `faded` stands back on purpose.
 */
export const axeFaults = async (page: Page, low: string, faded?: string): Promise<string[]> => {
  if (!(await page.evaluate(() => "axe" in window))) await page.addScriptTag({ content: axeSource });
  return page.evaluate(
    async ({ low, faded }) => {
      // The face of the slider is cut out of a box as wide as all steps. axe does not see the cut and measures every word on
      // that box. As in the first picture of the server, the chosen step gets the color itself, and the others lie on the track.
      const slider = document.querySelector(".k2-tcal-slider[data-placed]")!;
      slider.removeAttribute("data-placed");
      const result = await window.axe!.run(document.querySelector("#root")!, {
        elementRef: true,
        // It wants the words in the order they stand on the screen. A name here begins with the title or the whole weekday.
        rules: { "label-content-name-mismatch": { enabled: false } },
        resultTypes: ["violations"],
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      });
      slider.setAttribute("data-placed", "");
      return result.violations.flatMap(({ id, nodes }) =>
        nodes
          .filter(({ element }) => !(id === "target-size" && element?.matches(low)) && !(faded && element?.closest(faded)))
          .map(({ html, failureSummary }) => `${id}: ${html.slice(0, 160)} ${failureSummary}`),
      );
    },
    { low, faded },
  );
};

/** The same in the light and in the dark theme, where every target has to be large enough. */
export const axeFaultsInBothThemes = async (page: Page): Promise<string[]> => {
  const found: string[] = [];
  for (const theme of ["light", "dark"]) {
    await page.evaluate((name) => {
      document.body.setAttribute("data-theme", name);
      document.body.style.background = "var(--k2-surface)";
    }, theme);
    // Some parts fade to their new color, and axe would measure one in between.
    await settled(page);
    found.push(...(await axeFaults(page, ":not(*)")).map((fault) => `${theme} ${fault}`));
  }
  return found;
};

/**
 * Playwright reports every step of a wheel like a notch. Here 120 px are a notch and everything else is a trackpad, which
 * reports three times its way. The page also notes when each step came.
 */
const likeTrackpad = () => {
  const steps: { time: number; way: number }[] = [];
  Reflect.set(window, "wheelSteps", steps);
  const longer = ({ deltaX, deltaY }: WheelEvent) => (Math.abs(deltaY) > Math.abs(deltaX) ? deltaY : deltaX);
  window.addEventListener("wheel", (event) => steps.push({ time: event.timeStamp, way: longer(event) }), {
    capture: true,
    passive: true,
  });
  for (const axis of ["X", "Y"] as const) {
    Object.defineProperty(WheelEvent.prototype, `wheelDelta${axis}`, {
      configurable: true,
      get(this: WheelEvent) {
        const way = this[`delta${axis}`];
        return Math.abs(way) === 120 ? -way : Math.round(-3 * way);
      },
    });
  }
};

/**
 * The pages that a swipe has to turn. That is one, unless the machine paused for longer than 140 ms in the middle of it:
 * then nobody can tell its two parts from two swipes, and each of at least 70 px counts.
 */
const pagesOf = async (page: Page, swipe: () => Promise<unknown>): Promise<number> => {
  await page.evaluate(() => Reflect.get(window, "wheelSteps").splice(0));
  await swipe();
  const steps: { time: number; way: number }[] = await page.evaluate(() => Reflect.get(window, "wheelSteps"));
  const ways: number[] = [];
  for (const [at, { time, way }] of steps.entries()) {
    if (at === 0 || time - steps[at - 1]!.time > 140) ways.push(0);
    ways[ways.length - 1]! += way;
  }
  return ways.reduce((pages, way) => pages + (Math.abs(way) >= 70 ? Math.sign(way) : 0), 0);
};

/** One swipe on a trackpad at the pointer, sent by the browser itself, and the pages it has to turn. */
export const swing = (page: Page, across: number, down = 0, steps = 12): Promise<number> =>
  pagesOf(page, async () => {
    for (let step = 0; step < steps; step++) {
      await page.mouse.wheel(across / steps, down / steps);
      await page.waitForTimeout(8);
    }
  });

/**
 * A strong swipe that rolls out for a long time in a browser that is busy now and then: at the steps in `hangs` it stands
 * still for 40 ms. The fingers go on meanwhile, one step every 8 ms, and like a browser the page gets all steps that
 * came since the last one as a single one. Returns the pages it has to turn.
 */
export const swingWithHangs = (page: Page, target: string, peak: number, hangs: readonly number[]): Promise<number> =>
  strongSwing(page, target, peak, hangs, "deltaX");
/** The same swipe upwards or down. */
export const swingDown = (page: Page, target: string, peak: number, hangs: readonly number[]): Promise<number> =>
  strongSwing(page, target, peak, hangs, "deltaY");
const strongSwing = (page: Page, target: string, peak: number, hangs: readonly number[], axis: "deltaX" | "deltaY"): Promise<number> =>
  pagesOf(page, () =>
    page.evaluate(
      async ({ target, peak, hangs, axis }) => {
        const element = document.querySelector(target)!;
        const box = element.getBoundingClientRect();
        const [clientX, clientY] = [box.left + box.width / 2, box.top + box.height / 2];
        const steps = [
          ...Array.from({ length: 8 }, (_, at) => (peak * (at + 1)) / 8),
          ...Array.from({ length: 70 }, (_, at) => peak * 0.945 ** at),
        ];
        const start = performance.now();
        const waiting = [...hangs];
        for (let at = 0; at < steps.length; ) {
          if (waiting[0] !== undefined && at >= waiting[0]) {
            waiting.shift();
            for (const end = performance.now() + 40; performance.now() < end; );
          } else await new Promise((done) => setTimeout(done, start + 8 * (at + 1) - performance.now()));
          const come = Math.min(steps.length, Math.floor((performance.now() - start) / 8));
          if (come <= at) continue;
          const way = steps.slice(at, come).reduce((sum, step) => sum + step, 0);
          const event = new WheelEvent("wheel", { [axis]: way, clientX, clientY, bubbles: true, cancelable: true });
          // A browser says when the fingers took the last of these steps, not when the page got to hear of it.
          Object.defineProperty(event, "timeStamp", { value: start + 8 * come });
          element.dispatchEvent(event);
          at = come;
        }
      },
      { target, peak, hangs, axis },
    ),
  );

/** Steps of one size after the other at uneven times, as a busy machine hands them over: `gaps` in ms, again and again. */
export const swingUnevenly = (page: Page, target: string, ways: readonly number[], gaps: readonly number[]): Promise<number> =>
  pagesOf(page, () =>
    page.evaluate(
      async ({ target, ways, gaps }) => {
        const element = document.querySelector(target)!;
        const box = element.getBoundingClientRect();
        const [clientX, clientY] = [box.left + box.width / 2, box.top + box.height / 2];
        for (const [at, deltaX] of ways.entries()) {
          element.dispatchEvent(new WheelEvent("wheel", { deltaX, clientX, clientY, bubbles: true, cancelable: true }));
          await new Promise((done) => setTimeout(done, gaps[at % gaps.length]));
        }
      },
      { target, ways, gaps },
    ),
  );

/** One finger or two on the glass, given where they are at a share of their way from 0 to 1. Only Chromium lets a test send them. */
export const fingers = async (page: Page) => {
  const cdp = await page.context().newCDPSession(page);
  return async (way: (share: number) => { x: number; y: number }[], ms: number, middle?: () => Promise<unknown>) => {
    // Each touch says when it was meant to come: on a busy machine a quick swipe would arrive as a slow one. With more than
    // about 40 ms between two touches Chromium gives it no speed, and a page that only its speed turns stays where it is.
    const moves = Math.round(ms / 12);
    let begin = Date.now(); // real clock: the browser measures the speed of a touch by these time stamps
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", at: number) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : way(at / moves).map((point, id) => ({ id, ...point })),
        timestamp: (begin + at * 12) / 1000,
      });
    await touch("touchStart", 0);
    for (let at = 1; at <= moves; at++) {
      await touch("touchMove", at);
      if (middle && at === Math.round(moves / 2)) {
        // The fingers rest for as long as this really takes, and then go on as quickly as before.
        const rests = Date.now(); // real clock: the page lives through this rest, so the time stamps have to hold it too
        await middle();
        begin += Date.now() - rests; // real clock: as above
      }
      await page.waitForTimeout(12);
    }
    await touch("touchEnd", moves + 0.5);
  };
};
