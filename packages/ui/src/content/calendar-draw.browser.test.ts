import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { browserName, browserTestConditions, launchBrowser, settled } from "../../test/browser";

// Drawing a new entry on free time with the mouse, a finger, or the keyboard: the range it gives, the ghost while it
// is drawn, and the quick create it opens are layout and input results, so a real engine renders the shipped
// stylesheet. The fixture shows Tuesday, 6 October 2026 in Berlin (UTC+2), with the clock on Monday 08:00, so the
// Tuesday is ahead. Tuesday has a meeting 09:00–10:00, so its free time from 10:00 to 14:00 proposes 10:00–11:00.
const packageRoot = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(packageRoot, "dist/styles.css"), "utf8");
const entry = resolve(import.meta.dir, "calendar-draw.fixture.ts");
const fixture = `
import { createComponent } from "solid-js";
import { render } from "solid-js/web";
import { Calendar } from ${JSON.stringify(resolve(packageRoot, "dist/browser/index.js"))};

const options = window.fixtureOptions;
const event = (id, title, start, end) => ({ id, title, start: start + ":00+02:00", end: end + ":00+02:00", colorHex: "#0ea5e9" });
window.creates = [];
window.slots = [];
render(
  () =>
    createComponent(Calendar, {
      view: options.view,
      date: "2026-10-06",
      events: [
        event("sync", "Weekly sync", "2026-10-06T09:00", "2026-10-06T10:00"),
        event("review", "Design review", "2026-10-06T14:00", "2026-10-06T15:00"),
      ],
      range: { from: "2026-10-05", to: "2026-10-12" },
      timeZone: "Europe/Berlin",
      dayHours: [6, 22],
      onSlotActivate: (slot) => window.slots.push([slot.start.toISOString(), slot.end.toISOString()]),
      renderQuickCreate: (range) => {
        window.creates.push([range.start.toISOString(), range.end.toISOString()]);
        const element = document.createElement("div");
        element.className = "quick";
        element.textContent = range.start.toISOString() + "|" + range.end.toISOString();
        return element;
      },
    }),
  document.getElementById("host"),
);
`;
const build = await Bun.build({
  entrypoints: [entry],
  files: { [entry]: fixture },
  target: "browser",
  conditions: browserTestConditions,
  format: "iife",
});
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the calendar draw fixture for the browser.");
const script = await build.outputs[0]!.text();

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

type Fixture = { creates: string[][]; slots: string[][] };
const desktop: BrowserContextOptions = { viewport: { width: 1280, height: 800 } };
const phone: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: browserName === "chromium",
  hasTouch: true,
};
const TUESDAY = "2026-10-06";
/** 10:00 and 11:30 in Berlin on that Tuesday. */
const TEN = "2026-10-06T08:00:00.000Z";
const HALF_PAST_ELEVEN = "2026-10-06T09:30:00.000Z";
const QUICK = ".k2b-calendar-popover[data-kind='create']";

/**
 * Starts the page's wall clock at `at` and lets it flow from there. Only `Date` changes: Playwright's clock would also
 * replace the timers that time a finger's long press.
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

const open = async (context: BrowserContextOptions, view: "day" | "week") => {
  const page = await browser.newPage({ ...context, timezoneId: "Europe/Berlin", reducedMotion: "reduce" });
  // setContent writes into this same window, so the pin holds for the fixture.
  await page.evaluate(pinPageClock, Date.parse("2026-10-05T06:00:00Z"));
  await page.setContent(
    `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style>` +
      "<style>html, body { margin: 0 } #host { height: 100vh; display: flex; flex-direction: column } #host > * { flex: 1 }</style></head>" +
      `<body class="k2b-ui"><div id="host"></div><script>window.fixtureOptions = ${JSON.stringify({ view })}</script><script>${script}</script></body></html>`,
  );
  await page.locator(`[data-calendar-body="${TUESDAY}"]`).waitFor();
  // 09:00 near the top of the view, so 10:00 to 12:00 lie in it.
  await page.evaluate((key) => {
    const body = document.querySelector<HTMLElement>(`[data-calendar-body="${key}"]`)!;
    let scroller: HTMLElement | null = body.parentElement;
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight && getComputedStyle(scroller).overflowY !== "visible"))
      scroller = scroller.parentElement;
    scroller?.setAttribute("data-test-scroller", "");
    const hour = Number.parseFloat(getComputedStyle(body).getPropertyValue("--k2b-calendar-hour")) * 16;
    if (scroller) scroller.scrollTop += body.getBoundingClientRect().top + 3 * hour - scroller.getBoundingClientRect().top - 120;
  }, TUESDAY);
  await settled(page);
  return page;
};
/** The element that scrolls the hours, as `open` found it. */
const SCROLLER = "[data-test-scroller]";

/** The point on Tuesday's column at a wall time, from the column's top and its hour height. */
const at = (page: Page, time: string) =>
  page.evaluate(
    ({ key, time }) => {
      const body = document.querySelector<HTMLElement>(`[data-calendar-body="${key}"]`)!;
      const rect = body.getBoundingClientRect();
      const value = getComputedStyle(body).getPropertyValue("--k2b-calendar-hour").trim();
      const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const hour = value.endsWith("rem") ? Number.parseFloat(value) * root : Number.parseFloat(value);
      const [hours, minutes] = time.split(":").map(Number);
      const minute = (hours! - 6) * 60 + minutes!;
      // A third into the column, away from the free time's label in its middle.
      return { x: rect.left + rect.width * 0.3, y: rect.top + (minute / 60) * hour };
    },
    { key: TUESDAY, time },
  );
const fixtureOf = (page: Page) =>
  page.evaluate(() => {
    const { creates, slots } = window as unknown as Fixture;
    return { creates, slots };
  });
const quickText = async (page: Page) => {
  await page.locator(`${QUICK}:popover-open .quick`).waitFor();
  return page.locator(`${QUICK} .quick`).textContent();
};
/** Every column's and entry's box, to show that drawing moves nothing. */
const boxes = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-calendar-body], [data-calendar-entry], .k2b-calendar-band")].map((element) => {
      const rect = element.getBoundingClientRect();
      return [rect.left, rect.top, rect.width, rect.height].map(Math.round).join(",");
    }),
  );

describe(`drawing a new entry in ${browserName}`, () => {
  for (const view of ["week", "day"] as const)
    test(`${view}: a mouse drawn from 10:00 to 11:30 shows a ghost, moves nothing, and opens the quick create at that range`, async () => {
      const page = await open(desktop, view);
      try {
        const before = await boxes(page);
        const from = await at(page, "10:00");
        const to = await at(page, "11:30");
        await page.mouse.move(from.x, from.y + 1);
        await page.mouse.down();
        for (let step = 1; step <= 6; step++) await page.mouse.move(from.x, from.y + ((to.y - from.y) * step) / 6 - 1);
        await page.locator(".k2b-calendar-ghost[data-live]").waitFor();
        expect(await page.locator(".k2b-calendar-ghost__time").textContent()).toStartWith("10:00–11:30");
        expect(await boxes(page)).toEqual(before);
        await page.mouse.up();
        expect(await quickText(page)).toBe(`${TEN}|${HALF_PAST_ELEVEN}`);
        expect((await fixtureOf(page)).slots).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);

  test("a drawn range snaps to the quarter hour: 10:07 to 11:22 gives 10:00 to 11:30", async () => {
    const page = await open(desktop, "week");
    try {
      const from = await at(page, "10:07");
      const to = await at(page, "11:22");
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      for (let step = 1; step <= 6; step++) await page.mouse.move(from.x, from.y + ((to.y - from.y) * step) / 6);
      await page.mouse.up();
      expect(await quickText(page)).toBe(`${TEN}|${HALF_PAST_ELEVEN}`);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("Escape while drawing cancels: no ghost and no quick create, also after the button goes up", async () => {
    const page = await open(desktop, "week");
    try {
      const from = await at(page, "10:00");
      const to = await at(page, "11:30");
      await page.mouse.move(from.x, from.y + 1);
      await page.mouse.down();
      for (let step = 1; step <= 4; step++) await page.mouse.move(from.x, from.y + ((to.y - from.y) * step) / 4);
      await page.locator(".k2b-calendar-ghost[data-live]").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".k2b-calendar-ghost").waitFor({ state: "detached" });
      await page.mouse.up();
      await settled(page);
      expect(await page.locator(`${QUICK}:popover-open`).count()).toBe(0);
      expect((await fixtureOf(page)).creates).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  for (const view of ["week", "day"] as const)
    test(`${view}: on free time Shift+Down extends the proposed hour by quarter hours, says the range, and Enter creates it`, async () => {
      const page = await open(desktop, view);
      try {
        const gap = page.locator(`[data-calendar-body="${TUESDAY}"] .k2b-calendar-gap__button[aria-label*="10:00 to 14:00"]`);
        await gap.focus();
        await page.keyboard.press("Shift+ArrowDown");
        await page.keyboard.press("Shift+ArrowDown");
        await page.keyboard.press("Shift+ArrowDown");
        await page.keyboard.press("Shift+ArrowUp");
        // The focus stays on the free time, and the ghost shows the range in the shape of an entry.
        expect(await gap.evaluate((element) => element === document.activeElement)).toBe(true);
        expect(await page.locator(".k2b-calendar-ghost__time").textContent()).toStartWith("10:00–11:30");
        await page.waitForFunction(() =>
          [...document.querySelectorAll("[aria-live]")].some((region) => /Tuesday, October 6, 10:00–11:30/.test(region.textContent ?? "")),
        );
        await page.keyboard.press("Enter");
        expect(await quickText(page)).toBe(`${TEN}|${HALF_PAST_ELEVEN}`);
      } finally {
        await page.close();
      }
    }, 30_000);

  test("a finger draws after a long press, and a quick swipe still scrolls the week", async () => {
    const page = await open(phone, "week");
    try {
      // A finger near an entry's edge lands on the entry, so it holds half an hour below the 09:00 meeting; the
      // quarter-hour grid gives 10:30 to 12:00.
      const from = await at(page, "10:32");
      const to = await at(page, "11:58");
      const points = Array.from({ length: 7 }, (_, step) => ({ x: from.x, y: from.y + ((to.y - from.y) * step) / 6 }));
      if (browserName === "chromium") {
        // Keep the native sequence outside the page too: Bun may close it when the ghost wait times out (#5324).
        const trace: string[] = [];
        const traceLimit = 128;
        const tracePrefix = "calendar-long-press:";
        page.on("console", (message) => {
          const text = message.text();
          if (!text.startsWith(tracePrefix)) return;
          if (trace.length === traceLimit) trace.shift();
          trace.push(text.slice(tracePrefix.length));
        });
        await page.evaluate((prefix) => {
          const scroller = document.querySelector<HTMLElement>("[data-test-scroller]");
          const record = (type: string, event?: Event) => {
            const pointer = event instanceof PointerEvent ? event : null;
            const target = event?.target instanceof Element ? event.target : null;
            const ghost = document.querySelector(".k2b-calendar-ghost[data-live]");
            console.debug(
              prefix +
                JSON.stringify({
                  type,
                  now: performance.now(),
                  target: target ? `${target.tagName}.${target.className}`.slice(0, 200) : null,
                  trusted: event?.isTrusted,
                  id: pointer?.pointerId,
                  pointerType: pointer?.pointerType,
                  primary: pointer?.isPrimary,
                  button: pointer?.button,
                  x: pointer?.clientX,
                  y: pointer?.clientY,
                  top: scroller?.scrollTop,
                  left: scroller?.scrollLeft,
                  ghost: Boolean(ghost),
                }),
            );
          };
          for (const type of [
            "pointerdown",
            "pointermove",
            "pointerup",
            "pointercancel",
            "touchstart",
            "touchend",
            "touchcancel",
            "scroll",
            "scrollend",
            "contextmenu",
          ])
            document.addEventListener(type, (event) => record(type, event), { capture: true, passive: true });
          let live = Boolean(document.querySelector(".k2b-calendar-ghost[data-live]"));
          new MutationObserver(() => {
            const next = Boolean(document.querySelector(".k2b-calendar-ghost[data-live]"));
            if (next === live) return;
            live = next;
            record("ghost");
          }).observe(document.body, { subtree: true, childList: true, attributes: true });
          record("start");
        }, tracePrefix);
        const cdp = await page.context().newCDPSession(page);
        try {
          // A swipe without holding scrolls and draws nothing.
          const scroller = SCROLLER;
          const top = await page.locator(scroller).evaluate((element) => element.scrollTop);
          await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y }] });
          for (let step = 1; step <= 6; step++)
            await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x, y: from.y + step * 15 }] });
          await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await page.waitForFunction(
            ({ selector, top }) => document.querySelector(selector)!.scrollTop !== top,
            { selector: scroller, top },
            { timeout: 10_000 },
          );
          expect(await page.locator(".k2b-calendar-ghost").count()).toBe(0);
          // Back to where 10:00 was, then hold and draw.
          await page.locator(scroller).evaluate((element, value) => {
            element.scrollTop = value;
          }, top);
          await settled(page);
          await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [points[0]!] });
          try {
            await page.locator(".k2b-calendar-ghost[data-live]").waitFor();
          } catch (error) {
            throw new Error(`Long-press ghost wait failed. Last ${traceLimit} native calendar events:\n${trace.join("\n")}`, {
              cause: error,
            });
          }
          for (const point of points.slice(1)) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point] });
          await page.waitForFunction(() => document.querySelector(".k2b-calendar-ghost__time")?.textContent?.startsWith("10:30–12:00"));
          await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        } finally {
          if (!page.isClosed()) await cdp.detach();
        }
      } else {
        // Playwright drives WebKit touch only as a whole tap; synthetic events exercise the held pointer's lifecycle.
        await page.evaluate(async (points) => {
          const init = (point: { x: number; y: number }): PointerEventInit => ({
            pointerType: "touch",
            isPrimary: true,
            pointerId: 7,
            bubbles: true,
            cancelable: true,
            clientX: point.x,
            clientY: point.y,
          });
          const target = document.elementFromPoint(points[0]!.x, points[0]!.y)!;
          target.dispatchEvent(new PointerEvent("pointerdown", init(points[0]!)));
          await new Promise((done) => setTimeout(done, 700));
          for (const point of points.slice(1)) {
            target.dispatchEvent(new PointerEvent("pointermove", init(point)));
            await new Promise((done) => requestAnimationFrame(done));
          }
          target.dispatchEvent(new PointerEvent("pointerup", init(points.at(-1)!)));
        }, points);
      }
      expect(await quickText(page)).toBe("2026-10-06T08:30:00.000Z|2026-10-06T10:00:00.000Z");
    } finally {
      await page.close();
    }
  }, 30_000);
});
