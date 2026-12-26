import { expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type axeCore from "axe-core";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled, waitInPage } from "./browser";
import { bundleV2Entry } from "./v2-bundle";
import type { CalendarScene } from "./v2-time-calendar.fixture";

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
type Size = { width: number; height?: number; touch?: boolean; reducedMotion?: "reduce" };

const styles = ["v2.css", "time-calendar/time-calendar.css"];
/** The trial views and the icons, whose font is not part of the library. */
const trial = `
  html, body { height: 100%; margin: 0 }
  #root { height: 100% }
  .ti { display: inline-block; width: 1em; height: 1em }
  .trial-pages { flex: 1; min-height: 0; overflow: hidden; display: flex }
  .trial-pages[data-axis="y"] { flex-direction: column }
  .trial-pages > div { flex: 0 0 100% }
  .trial-rows { flex: 1; overflow: hidden; margin-top: 28px }
  .trial-rows > div { box-sizing: border-box; height: var(--row, 100px); border-top: 1px solid var(--k2-line); transform: translateY(var(--shift, 0)) }`;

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
  const css = styles.map((name) => readFileSync(resolve(import.meta.dir, "../src/v2", name), "utf8")).join("\n");
  return {
    async open(scene, { width, height = 820, touch = false, reducedMotion }, run, { early } = {}) {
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
          `<!doctype html><html lang="${scene.locale ?? "de"}"><head><meta name="viewport" content="width=device-width">${server.script}<style>${css}${trial}</style></head>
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

const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", import.meta.dir), "utf8");

/** What axe finds on the page, in the light and in the dark theme. */
export const axeFindings = async (page: Page): Promise<string[]> => {
  await page.addScriptTag({ content: axeSource });
  const found: string[] = [];
  for (const theme of ["light", "dark"]) {
    await page.evaluate((name) => {
      document.body.setAttribute("data-theme", name);
      document.body.style.background = "var(--k2-surface)";
    }, theme);
    // Some parts fade to their new color, and axe would measure one in between.
    await settled(page);
    const here = await page.evaluate(async (name) => {
      const { violations } = await (window as unknown as { axe: typeof axeCore }).axe.run(document.querySelector("#root")!, {
        // It wants the words in the order they stand on the screen. A name here begins with the title and ends with the time.
        rules: { "label-content-name-mismatch": { enabled: false } },
        resultTypes: ["violations"],
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      });
      return violations.flatMap(({ id, nodes }) =>
        nodes.map(({ html, failureSummary }) => `${name} ${id}: ${html.slice(0, 160)} ${failureSummary}`),
      );
    }, theme);
    found.push(...here);
  }
  return found;
};
