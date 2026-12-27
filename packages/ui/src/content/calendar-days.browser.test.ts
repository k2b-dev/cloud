import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { browserName, launchBrowser, settled } from "../../test/browser";
import { scrolledAfterOneFrameDrag } from "../../test/one-frame-drag";
import type { CalendarCommand, CalendarEvent } from "./Calendar";
import { GESTURE_GAP_MS } from "./calendar-day-scroll";

// Stops at day starts, the axis of a gesture, and what stays in place while days load are layout and input results,
// so a real engine renders the shipped stylesheet. The fixture shows Friday, 9 October 2026, 10:48 in Berlin, with
// the days from Friday 2 to Friday 30 October loaded.
const packageRoot = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(packageRoot, "dist/styles.css"), "utf8");
const entry = resolve(import.meta.dir, "calendar-days.fixture.ts");
const fixture = `
import { batch, createComponent, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Calendar } from ${JSON.stringify(resolve(packageRoot, "dist/browser/index.js"))};

const options = window.fixtureOptions ?? {};
const offset = (wall) => (wall < "2026-10-25T03:00" ? "+02:00" : "+01:00");
const at = (wall) => (wall.length === 10 ? wall : wall + ":00" + offset(wall));
const event = (id, title, start, end, more = {}) => ({ id, title, start: at(start), end: at(end), colorHex: "#0ea5e9", ...more });
const week = (shift, tag, offsite = false) => {
  const day = (value) => {
    const date = new Date(value + "T12:00:00Z");
    date.setUTCDate(date.getUTCDate() + shift);
    return date.toISOString().slice(0, 10);
  };
  return [
    event("standup" + tag, "Stand-up", day("2026-10-05") + "T09:00", day("2026-10-05") + "T09:30"),
    event("review" + tag, "Design review", day("2026-10-07") + "T14:00", day("2026-10-07") + "T15:30"),
    // Two all-day entries over the same days need two rows of the week's all-day row.
    ...(offsite
      ? [
          event("offsite" + tag, "Offsite", day("2026-10-05"), day("2026-10-08"), { allDay: true }),
          event("audit" + tag, "Audit", day("2026-10-06"), day("2026-10-09"), { allDay: true }),
        ]
      : []),
  ];
};
const base = [
  ...week(0, ""),
  event("call", "Supplier call", "2026-10-09T10:30", "2026-10-09T11:15"),
  event("lunch", "Team lunch", "2026-10-09T12:30", "2026-10-09T13:15"),
  event("planning", "Route planning", "2026-10-09T14:00", "2026-10-09T15:30"),
  { id: "invoices", title: "Check invoices", start: at("2026-10-09T16:00"), display: "marker", checked: false, colorHex: "#f59e0b" },
  event("shift", "Night shift", "2026-10-13T23:00", "2026-10-14T01:30"),
  event("fair", "Trade fair", "2026-10-22", "2026-10-28", { allDay: true, colorHex: "#ec4899" }),
  ...week(14, "+2"),
  ...(options.events ?? []),
];
const [from, setFrom] = createSignal("2026-10-02");
const [to, setTo] = createSignal("2026-10-31");
const [date, setDate] = createSignal(options.date ?? "2026-10-09");
const [items, setItems] = createSignal(options.empty ? [] : base);
window.loads = [];
window.slots = [];
window.drops = [];
window.moves = [];
window.copies = [];
window.resizes = [];
window.checks = [];
window.visible = [];
window.hiddenVisible = [];
const [hiddenDate, setHiddenDate] = createSignal("2026-10-09");
const [hiddenRange, setHiddenRange] = createSignal({ from: "2026-09-28", to: "2026-10-19" });
window.setHiddenDate = setHiddenDate;
window.setHiddenRange = setHiddenRange;
// Spaces keeps its desktop week grid mounted behind the phone agenda. Mount that hidden peer first;
// the visible calendar's first report below is the readiness signal for checking both calendars.
if (options.hiddenPeer) {
  const hidden = document.createElement("div");
  hidden.id = "hidden-week-peer";
  hidden.style.display = "none";
  document.body.append(hidden);
  render(() => createComponent(Calendar, {
    view: "week", get date() { return hiddenDate(); }, get range() { return hiddenRange(); },
    dayHours: [6, 22], timeZone: "Europe/Berlin", events: base,
    onVisibleDateChange: (date) => window.hiddenVisible.push(date.toISOString()),
    onCommandsChange: (commands) => { window.hiddenCommands = commands; },
  }), hidden);
}
window.setDate = setDate;
window.setRange = (from, to) => batch(() => { setFrom(from); setTo(to); });
window.addEvent = (id, day) => setItems((current) => [...current, event(id, "New meeting", day + "T11:00", day + "T12:00")]);
window.removeEvent = (id) => setItems((current) => current.filter((event) => event.id !== id));
const dateKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" });
let gates = [];
let earlier = 0;
const gate = (apply) => new Promise((done) => gates.push(() => (apply(), done())));
window.dispose = render(
  () =>
    createComponent(Calendar, {
      view: options.view ?? "day",
      get date() {
        return date();
      },
      get events() {
        return items();
      },
      get range() {
        return { from: from(), to: to() };
      },
      timeZone: "Europe/Berlin",
      dayHours: [6, 22],
      getDateHref: (date, view) => "?view=" + view + "&date=" + date.toISOString(),
      getViewHref: (view) => "?view=" + view,
      ...(options.bounded ? { onNavigateHref: (href) => { window.opened = href; } } : {}),
      onSlotActivate: (slot) => window.slots.push([slot.start.toISOString(), slot.end.toISOString()]),
      onEventActivate: () => {},
      onEventCheck: (event, checked) => { window.checks.push([event.id, checked]); },
      ...(options.movable
        ? {
            onEventDrop: (event, change) => {
              window.moves.push([event.id, change.start.toISOString(), change.end.toISOString(), Boolean(change.allDay)]);
              // a host that shows the move at once, as Spaces does
              if (options.showMoves) setItems((current) => current.map((item) => item.id === event.id ? { ...item, start: change.start.toISOString(), end: change.end.toISOString() } : item));
            },
            ...(options.resizable
              ? {
                  onEventResize: (event, change) => {
                    window.resizes.push([event.id, change.start.toISOString(), change.end.toISOString()]);
                    setItems((current) => current.map((item) => item.id === event.id ? { ...item, start: change.start.toISOString(), end: change.end.toISOString() } : item));
                  },
                }
              : {}),
            onEventCopy: (event, change) => { window.copies.push([event.id, change.start.toISOString(), change.end.toISOString(), Boolean(change.allDay)]); },
          }
        : {}),
      onVisibleDateChange: (date) => window.visible.push(dateKey.format(date)),
      onSelectionChange: (range) => { window.selection = range && dateKey.format(range.start); },
      controller: (value) => (window.controller = value),
      onLoadEarlier: () => {
        window.loads.push("earlier");
        return gate(() => {
          earlier++;
          batch(() => {
            if (!options.empty) setItems((current) => [...week(-7 * earlier, "-" + earlier, true), ...current]);
            const date = new Date(from() + "T12:00:00Z");
            date.setUTCDate(date.getUTCDate() - 7);
            setFrom(date.toISOString().slice(0, 10));
          });
        });
      },
      onLoadLater: () => {
        window.loads.push("later");
        if (options.bounded) return window.loads.length === 1 ? Promise.reject(new Error("offline")) : Promise.resolve();
        if (options.empty) return gate(() => {
          const date = new Date(to() + "T12:00:00Z");
          date.setUTCDate(date.getUTCDate() + 7);
          setTo(date.toISOString().slice(0, 10));
        });
      },
    }),
  document.getElementById("host"),
);
if (options.todayOnMount) queueMicrotask(() => document.querySelector(".k2b-calendar-header__today").click());
document.querySelector("#tray a").addEventListener("pointerdown", (event) =>
  window.controller.dragIn(event, { title: "Write report", minutes: 60 }, (slot) =>
    window.drops.push([slot.start.toISOString(), slot.end.toISOString()]),
  ),
);
window.release = () => {
  const waiting = gates;
  gates = [];
  for (const done of waiting) done();
  return waiting.length;
};
`;
const build = await Bun.build({
  entrypoints: [entry],
  files: { [entry]: fixture },
  target: "browser",
  conditions: ["browser"],
  format: "iife",
});
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the calendar day fixture for the browser.");
const script = await build.outputs[0]!.text();

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

const desktop: BrowserContextOptions = { viewport: { width: 1280, height: 800 } };
const phone: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: browserName === "chromium",
  hasTouch: true,
};

type Options = {
  view?: "day" | "week";
  date?: string;
  events?: CalendarEvent[];
  empty?: boolean;
  bounded?: boolean;
  runningClock?: boolean;
  hiddenPeer?: boolean;
  todayOnMount?: boolean;
  /** The host moves entries: the calendar gets `onEventDrop`. */
  movable?: boolean;
  /** The host shows a moved entry at its new time at once. */
  showMoves?: boolean;
  /** The host changes lengths and shows them at once: the calendar gets `onEventResize`. */
  resizable?: boolean;
};
type Fixture = {
  fixtureOptions: Options;
  dispose: () => void;
  loads: string[];
  opened?: string;
  slots: string[][];
  selection: string | null;
  drops: string[][];
  moves: [string, string, string, boolean][];
  copies: [string, string, string, boolean][];
  resizes: [string, string, string][];
  checks: [string, boolean][];
  visible: string[];
  hiddenVisible: string[];
  hiddenCommands: CalendarCommand[];
  setHiddenDate: (value: string) => void;
  setHiddenRange: (value: { from: string; to: string }) => void;
  setDate: (value: string) => void;
  setRange: (from: string, to: string) => void;
  addEvent: (id: string, day: string) => void;
  controller: { createTarget: () => { start: Date } };
  removeEvent: (id: string) => void;
  release: () => number;
};

const open = async (context: BrowserContextOptions, options: Options = {}): Promise<Page> => {
  const page = await browser.newPage({ ...context, timezoneId: "Europe/Berlin", reducedMotion: "reduce" });
  if (options.runningClock) await page.clock.install({ time: new Date("2026-10-09T08:48:00Z") });
  else await page.clock.setFixedTime(new Date("2026-10-09T08:48:00Z"));
  await page.setContent(
    `<!doctype html><html lang="en"><head><title>Calendar days</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style>` +
      "<style>html, body { margin: 0 } #host { height: calc(100vh - 44px); display: flex; flex-direction: column } #host > * { flex: 1 } #tray { margin: 0; padding: 0 16px } #tray li { height: 44px; display: flex; align-items: center }</style></head>" +
      `<body class="k2b-ui"><ul id="tray"><li data-calendar-drag-source><a href="#task" draggable="false">Write report</a></li></ul><div id="host"></div><script>window.fixtureOptions = ${JSON.stringify(options)}</script><script>${script}</script></body></html>`,
  );
  await page.waitForSelector(options.view === "week" ? "[data-calendar-column]" : "[data-calendar-group]");
  await page.waitForFunction(() => (window as unknown as Fixture).visible.length > 0);
  return page;
};
const loads = (page: Page) => page.evaluate(() => (window as unknown as Fixture).loads);

const revealHiddenWeek = async (page: Page) => {
  await page.locator("#hidden-week-peer").evaluate((element) => {
    element.style.cssText = "display:flex;flex-direction:column;height:720px";
    const calendar = element.firstElementChild;
    if (!(calendar instanceof HTMLElement)) throw new Error("The hidden calendar did not mount.");
    calendar.style.flex = "1";
  });
  await page.waitForFunction(() => document.querySelector<HTMLElement>("#hidden-week-peer .k2b-calendar-week__scroll")!.clientWidth > 0);
  await page.waitForFunction(() => (window as unknown as Fixture).hiddenVisible.length > 0);
};

test("a hidden week grid reports no visible dates while its visible peer becomes ready", async () => {
  const page = await open(desktop, { view: "week", hiddenPeer: true });
  try {
    expect(await page.evaluate(() => (window as unknown as Fixture).hiddenVisible)).toEqual([]);
    await revealHiddenWeek(page);
    expect(await page.evaluate(() => (window as unknown as Fixture).hiddenVisible)).toEqual(["2026-10-04T22:00:00.000Z"]);
  } finally {
    await page.close();
  }
}, 10_000);

test("a date changed while the week grid is hidden opens its requested week on reveal", async () => {
  const page = await open(desktop, { view: "week", hiddenPeer: true });
  try {
    await page.evaluate(() => (window as unknown as Fixture).setHiddenDate("2026-10-16"));
    await settled(page);
    expect(await page.evaluate(() => (window as unknown as Fixture).hiddenVisible)).toEqual([]);
    await revealHiddenWeek(page);
    expect(await page.evaluate(() => (window as unknown as Fixture).hiddenVisible)).toEqual(["2026-10-11T22:00:00.000Z"]);
  } finally {
    await page.close();
  }
}, 10_000);

for (const [name, context, first] of [
  ["desktop", desktop, "2026-10-05"],
  ["phone", phone, "2026-10-09"],
] as const) {
  test(`Today requested while hidden opens its target on immediate reveal on a ${name}`, async () => {
    const page = await open(context, { view: "week", hiddenPeer: true });
    try {
      await page.evaluate(() => (window as unknown as Fixture).setHiddenDate("2026-10-16"));
      await settled(page);
      await page.evaluate(async () => {
        (window as unknown as Fixture).hiddenCommands.find((command) => command.id === "calendar.today")!.run();
        // Today schedules its glide in a microtask. Reveal in the same turn, after that microtask and before its timeout.
        await Promise.resolve();
        const peer = document.querySelector<HTMLElement>("#hidden-week-peer")!;
        peer.style.cssText = "display:flex;flex-direction:column;height:720px";
        const calendar = peer.firstElementChild;
        if (!(calendar instanceof HTMLElement)) throw new Error("The hidden calendar did not mount.");
        calendar.style.flex = "1";
      });
      await page.waitForFunction(() => (window as unknown as Fixture).hiddenVisible.length > 0);
      const expected = new Date(`${first}T00:00:00+02:00`).toISOString();
      expect(await page.evaluate(() => (window as unknown as Fixture).hiddenVisible)).toEqual([expected]);
    } finally {
      await page.close();
    }
  }, 10_000);

  test(`a hidden range replacement opens date when the remembered day was removed on a ${name}`, async () => {
    const page = await open(context, { view: "week", hiddenPeer: true });
    try {
      await revealHiddenWeek(page);
      await page.locator("#hidden-week-peer .k2b-calendar-week__scroll").evaluate((element) => {
        element.scrollLeft = 2 * element.querySelector("[data-calendar-column]")!.getBoundingClientRect().width;
      });
      await page.waitForFunction(() => (window as unknown as Fixture).hiddenVisible.at(-1) === "2026-09-29T22:00:00.000Z");
      await settled(page);
      await page.locator("#hidden-week-peer").evaluate((element) => {
        element.style.display = "none";
      });
      await page.waitForFunction(
        () => document.querySelector<HTMLElement>("#hidden-week-peer .k2b-calendar-week__scroll")!.clientWidth === 0,
      );
      await settled(page);
      await page.evaluate(() => (window as unknown as Fixture).setHiddenRange({ from: "2026-10-02", to: "2026-10-19" }));
      await settled(page);
      await revealHiddenWeek(page);
      const expected = new Date(`${first}T00:00:00+02:00`).toISOString();
      await page.waitForFunction((key) => (window as unknown as Fixture).hiddenVisible.at(-1) === key, expected, { timeout: 3_000 });
      expect(await page.evaluate(() => (window as unknown as Fixture).hiddenVisible.at(-1))).toBe(expected);
    } finally {
      await page.close();
    }
  }, 10_000);
}

test("returning to the reported week day cancels a pending report for the next column", async () => {
  const page = await open(desktop, { view: "week", runningClock: true });
  try {
    await settled(page);
    const start = await page.locator(".k2b-calendar-week__scroll").evaluate((element) => ({
      left: element.scrollLeft,
      width: element.querySelector("[data-calendar-column]")!.getBoundingClientRect().width,
    }));
    await page.clock.pauseAt(new Date("2026-10-09T08:49:00Z"));
    await page.locator(".k2b-calendar-week__scroll").evaluate((element, left) => {
      element.scrollLeft = left;
      element.dispatchEvent(new Event("scroll"));
    }, start.left + start.width);
    await page.clock.runFor(32);
    await page.locator(".k2b-calendar-week__scroll").evaluate((element, left) => {
      element.scrollLeft = left;
      element.dispatchEvent(new Event("scroll"));
    }, start.left);
    // Advance the debounce and settle clocks; no real-time sleep decides whether the stale report arrived.
    await page.clock.runFor(600);
    expect(await page.evaluate(() => (window as unknown as Fixture).visible)).toEqual(["2026-10-05"]);
  } finally {
    await page.close();
  }
}, 10_000);

for (const [name, context, first] of [
  ["desktop", desktop, "2026-10-06"],
  ["phone", phone, "2026-10-10"],
] as const)
  test(`a hidden week grid keeps both scroll positions when shown again on a ${name}`, async () => {
    const page = await open(context, { view: "week" });
    try {
      await settled(page);
      await page.locator(".k2b-calendar-week__scroll").evaluate((element) => {
        element.scrollLeft += element.querySelector("[data-calendar-column]")!.getBoundingClientRect().width;
        element.scrollTop += 160;
      });
      await page.waitForFunction((key) => (window as unknown as Fixture).visible.at(-1) === key, first);
      await settled(page);
      const before = await page.locator(".k2b-calendar-week__scroll").evaluate((element) => [element.scrollLeft, element.scrollTop]);
      await page.locator("#host").evaluate((element) => {
        element.style.display = "none";
      });
      await page.waitForFunction(() => document.querySelector<HTMLElement>(".k2b-calendar-week__scroll")!.clientWidth === 0);
      await settled(page);
      await page.locator("#host").evaluate((element) => {
        element.style.display = "";
      });
      await page.waitForFunction(() => document.querySelector<HTMLElement>(".k2b-calendar-week__scroll")!.clientWidth > 0);
      await settled(page);
      expect(await page.locator(".k2b-calendar-week__scroll").evaluate((element) => [element.scrollLeft, element.scrollTop])).toEqual(
        before,
      );
    } finally {
      await page.close();
    }
  }, 10_000);

test("the first week measurement preserves Today requested immediately after mount", async () => {
  const page = await open(desktop, { view: "week", date: "2026-10-16", todayOnMount: true });
  try {
    expect(await page.evaluate(() => (window as unknown as Fixture).visible.at(-1))).toBe("2026-10-05");
  } finally {
    await page.close();
  }
}, 10_000);

test("a previously visible week opens a date chosen while it was hidden", async () => {
  const page = await open(desktop, { view: "week" });
  try {
    await page.locator("#host").evaluate((element) => {
      element.style.display = "none";
    });
    await page.waitForFunction(() => document.querySelector<HTMLElement>(".k2b-calendar-week__scroll")!.clientWidth === 0);
    await settled(page);
    await page.evaluate(() => (window as unknown as Fixture).setDate("2026-10-16"));
    await settled(page);
    await page.locator("#host").evaluate((element) => {
      element.style.display = "";
    });
    await page.waitForFunction(() => (window as unknown as Fixture).visible.at(-1) === "2026-10-12", undefined, { timeout: 5_000 });
    expect(await page.evaluate(() => (window as unknown as Fixture).visible)).toEqual(["2026-10-05", "2026-10-12"]);
  } finally {
    await page.close();
  }
}, 10_000);

const loadIcons = async (page: Page) => {
  const assets = "http://k2b-ui.test/";
  await page.route(`${assets}**`, (route) =>
    route.fulfill({ path: resolve(packageRoot, "dist", new URL(route.request().url()).pathname.slice(1)) }),
  );
  await page.addStyleTag({
    content: readFileSync(resolve(packageRoot, "dist/tabler.css"), "utf8").replace(
      /url\((["']?)(?:\.\/)?(?!data:|https?:)/g,
      `url($1${assets}`,
    ),
  });
  expect(await page.evaluate(async () => (await document.fonts.load("16px tabler-icons")).length)).toBeGreaterThan(0);
};
const scrollTop = (page: Page, selector: string) => page.evaluate((value) => document.querySelector(value)!.scrollTop, selector);
/** A box on screen to the pixel: scroll positions snap to device pixels, layout boxes do not. */
const place = async (page: Page, selector: string) => {
  const box = (await page.locator(selector).boundingBox())!;
  return [box.x, box.y, box.width, box.height].map(Math.round);
};
/**
 * A wheel or trackpad gesture: steps one frame apart, dispatched in the page, as a trackpad sends them. Driving the
 * mouse from the test spaces the steps by the round trip to the browser instead, which a remote engine stretches.
 */
const gesture = (page: Page, selector: string, deltaX: number, deltaY: number, steps: number, shiftKey = false) =>
  page.locator(selector).evaluate(
    (element, step) =>
      new Promise<void>((done) => {
        const target = element.querySelector("[data-calendar-column], [data-calendar-body]") ?? element;
        let left = step.steps;
        const next = () => {
          target.dispatchEvent(
            new WheelEvent("wheel", { deltaX: step.deltaX, deltaY: step.deltaY, shiftKey: step.shiftKey, bubbles: true, cancelable: true }),
          );
          if (--left > 0) requestAnimationFrame(next);
          else done();
        };
        next();
      }),
    { deltaX, deltaY, steps, shiftKey },
  );
const DAYS = ".k2b-calendar-days__scroll";
const WEEK = ".k2b-calendar-week__scroll";
/**
 * Waits until the week strip rests on a day start and the view has read its new place. A settle runs once the scroll
 * rested, and timers stretch on a busy machine, so the test waits for the result instead of a fixed time.
 */
const settledOnDay = async (page: Page) => {
  await page.waitForFunction(
    (selector) => {
      const element = document.querySelector<HTMLElement>(selector)!;
      const width = element.querySelector("[data-calendar-column]")!.getBoundingClientRect().width;
      return Math.abs(element.scrollLeft / width - Math.round(element.scrollLeft / width)) < 0.01;
    },
    WEEK,
    { timeout: 10_000 },
  );
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
};
/** Waits until the header names the shown days. */
const titled = (page: Page, text: string) =>
  page.waitForFunction((expected) => document.querySelector(".k2b-calendar-header__title > span")?.textContent === expected, text, {
    timeout: 10_000,
  });
/** The scroll position where a day starts. */
const dayStart = (page: Page, key: string) =>
  page.evaluate(
    (value) =>
      [...document.querySelectorAll<HTMLElement>("[data-calendar-group]")].find((section) =>
        section.dataset.calendarKeys?.split(",").includes(value),
      )!.offsetTop,
    key,
  );

describe(`Calendar day and week views in ${browserName}`, () => {
  for (const [name, context] of [
    ["desktop", desktop],
    ["phone", { ...phone, colorScheme: "dark" }],
  ] as const)
    test(`folded days and weeks are single full-width buttons on a ${name}`, async () => {
      const page = await open(context);
      try {
        await loadIcons(page);
        if (name === "phone") await page.evaluate(() => document.body.setAttribute("data-theme", "dark"));
        await page.evaluate(() => (window as unknown as Fixture).setRange("2026-10-02", "2026-11-09"));
        for (const key of ["2026-10-08", "2026-10-28", "2026-11-02"]) {
          const row = page.locator(`[data-empty][data-calendar-keys*="${key}"]`);
          const button = row.getByRole("button", { name: /Nothing planned.*Show day/ });
          const box = await row.boundingBox();
          expect(box!.height).toBe(44);
          const hit = (await button.boundingBox())!;
          expect(hit.x).toBeLessThan(box!.x);
          expect(hit.x + hit.width).toBeGreaterThan(box!.x + box!.width);
          expect(hit.height).toBe(box!.height);
          expect(await button.getAttribute("aria-expanded")).toBe("false");
          expect((await button.locator(".k2b-calendar-days__run").boundingBox())!.x).toBeCloseTo(box!.x);
          expect(hit.x).toBeGreaterThan(0);
          expect(hit.x + hit.width).toBeLessThan(page.viewportSize()!.width);
          expect(await button.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
          await button.locator(".k2b-calendar-days__run").waitFor({ state: "visible" });
          await button.locator(".ti-chevron-down").waitFor({ state: "visible" });
        }
        const first = name === "phone" ? "2026-11-02" : "2026-10-08";
        const button = page.locator(`[data-empty][data-calendar-keys*="${first}"] button`);
        if (name === "phone") await button.tap();
        else await button.press("Enter");
        const day = page.locator(`[data-calendar-keys="${first}"]`);
        await day.locator("[data-calendar-body]").waitFor();
        if (name === "desktop") expect(await day.locator("button:focus").count()).toBe(1);
        else expect(await page.locator('[data-calendar-body="2026-11-08"]').count()).toBe(1);
        const head = day.locator(".k2b-calendar-days__head");
        expect(await head.evaluate((element) => getComputedStyle(element, "::before").content)).toBe("none");
        expect(await head.evaluate((element) => getComputedStyle(element, "::after").height)).toBe("1px");
        const close = head.getByRole("button", { name: name === "phone" ? "Collapse 7 days" : "Collapse day" });
        expect(await close.getAttribute("aria-expanded")).toBe("true");
        if (name === "phone") await close.tap();
        else await close.press("Space");
        await button.waitFor();
        expect(await page.locator(`[data-calendar-body="${first}"]`).count()).toBe(0);
        if (name === "desktop") expect(await button.evaluate((element) => document.activeElement === element)).toBe(true);
        else expect(await page.locator('[data-calendar-body="2026-11-08"]').count()).toBe(0);
      } finally {
        await page.close();
      }
    }, 30_000);

  test("the heading selects the target for new entries, folding from a later day keeps a newly arrived event", async () => {
    const page = await open(desktop);
    try {
      const row = page.locator('[data-empty][data-calendar-keys*="2026-10-16"] button');
      await row.click();
      const head = page.locator('[data-calendar-keys="2026-10-16"] .k2b-calendar-days__head');
      const select = head.locator(".k2b-calendar-days__title-button");
      await select.click();
      expect(await select.getAttribute("aria-pressed")).toBe("true");
      await head.getByText("Selected", { exact: true }).waitFor({ state: "visible" });
      expect(await page.evaluate(() => (window as unknown as Fixture).controller.createTarget().start.toISOString())).toBe(
        "2026-10-16T07:00:00.000Z",
      );
      await select.click();
      expect(await select.getAttribute("aria-pressed")).toBe("false");
      await select.click();
      await page.evaluate(() => (window as unknown as Fixture).addEvent("meeting", "2026-10-15"));
      const dayWithEvent = page.locator('[data-calendar-keys="2026-10-15"]');
      expect(await dayWithEvent.locator("[data-calendar-body]").count()).toBe(1);
      expect(await dayWithEvent.locator('[aria-expanded="true"].k2b-calendar-days__collapse').count()).toBe(0);
      // Scroll until the heading sticks, then let the host reflect the first visible date in the URL.
      await settled(page);
      await head.evaluate((element) => {
        const scroller = element.closest(".k2b-calendar-days__scroll")!;
        scroller.scrollTop += element.parentElement!.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 290;
      });
      await page.waitForFunction(() => (window as unknown as Fixture).visible.at(-1) === "2026-10-16");
      await page.evaluate(() => (window as unknown as Fixture).setDate("2026-10-16"));
      expect(await page.evaluate(() => (window as unknown as Fixture).selection)).toBe("2026-10-16");
      await head.locator(".k2b-calendar-days__collapse").press("Enter");
      expect(await page.evaluate(() => (window as unknown as Fixture).selection)).toBeNull();
      expect(await row.evaluate((element) => document.activeElement === element)).toBe(true);
      expect(await dayWithEvent.locator("[data-calendar-body]").count()).toBe(1);
      expect(await page.locator('[data-calendar-body="2026-10-09"]').count()).toBe(1);
      expect(await page.locator('[data-calendar-body="2026-10-18"]').count()).toBe(0);
      await settled(page);
      expect(
        await row.evaluate((element) => {
          const bounds = element.closest(".k2b-calendar-days__scroll")!.getBoundingClientRect();
          const rect = element.getBoundingClientRect();
          return rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
        }),
      ).toBe(true);
      // A reopened row is independent of the still open day even after its meeting disappears.
      await row.press("Enter");
      await page.evaluate(() => (window as unknown as Fixture).removeEvent("meeting"));
      await dayWithEvent.getByRole("button", { name: "Collapse day" }).press("Enter");
      expect(await page.locator('[data-calendar-body="2026-10-16"]').count()).toBe(1);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("an empty week adds scroll room at either end without requesting another week", async () => {
    const page = await open(desktop, { empty: true });
    try {
      // The 240 empty days after October 9 used to collapse into a single row of constant height.
      await page.evaluate(() => (window as unknown as Fixture).setRange("2026-10-02", "2027-06-07"));
      await settled(page);
      const days = page.locator(DAYS);
      // A small wheel step between empty weeks must scroll freely instead of snapping back to the same row.
      await days.evaluate(
        (element, top) => {
          element.scrollTop = top;
        },
        await dayStart(page, "2027-01-11"),
      );
      await settled(page);
      expect(
        await days.evaluate((element) => element.dispatchEvent(new WheelEvent("wheel", { deltaY: 20, bubbles: true, cancelable: true }))),
      ).toBe(true);
      const requested: string[] = [];
      for (const edge of ["later", "later", "earlier", "earlier"] as const) {
        const before = await days.evaluate((element, edge) => {
          element.scrollTop = edge === "later" ? element.scrollHeight : 0;
          return element.scrollHeight;
        }, edge);
        await settled(page);
        requested.push(edge);
        expect(await loads(page)).toEqual(requested);
        await gesture(page, DAYS, 0, edge === "later" ? 100 : -100, 3);
        expect(await page.evaluate(() => (window as unknown as Fixture).release())).toBe(1);
        await settled(page);
        expect(await days.evaluate((element) => element.scrollHeight)).toBe(before + 44);
        expect(await loads(page)).toEqual(requested);
      }
    } finally {
      await page.close();
    }
  }, 30_000);

  test("both ends of a day view that fits on screen load once by keyboard and touch", async () => {
    const page = await open({ ...phone, viewport: { width: 390, height: 2400 }, colorScheme: "dark" }, { empty: true });
    try {
      expect(await page.locator(DAYS).evaluate((element) => element.scrollHeight === element.clientHeight)).toBe(true);
      expect(await loads(page)).toEqual([]);
      const buttons = page.locator(".k2b-calendar-days__more button");
      for (const edge of ["earlier", "later"] as const) {
        const button = edge === "earlier" ? buttons.first() : buttons.last();
        const label = await button.innerText();
        expect(label).toContain(edge === "earlier" ? "Load days before" : "Load days after");
        if (edge === "earlier") {
          await button.focus();
          await page.keyboard.press("Enter");
          await page.keyboard.press("Enter");
        } else await button.tap();
        expect(await button.getAttribute("aria-disabled")).toBe("true");
        expect(await page.evaluate(() => (window as unknown as Fixture).release())).toBe(1);
        await settled(page);
        expect(await button.innerText()).not.toBe(label);
        expect(await button.getAttribute("aria-disabled")).toBeNull();
        if (edge === "earlier") expect(await button.evaluate((element) => element === document.activeElement)).toBe(true);
      }
      expect(await loads(page)).toEqual(["earlier", "later"]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a failed week waits for retry and a bounded range offers the next day without loading again", async () => {
    const page = await open(desktop, { empty: true, bounded: true });
    try {
      await page.locator(DAYS).evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      const retry = page.getByRole("button", { name: "Retry" });
      await retry.waitFor();
      await gesture(page, DAYS, 0, 100, 3);
      expect(await loads(page)).toEqual(["later"]);
      await retry.click();
      await page.getByRole("button", { name: "Open Saturday, October 31" }).click();
      expect(await page.evaluate(() => (window as unknown as Fixture).opened)).toBe("?view=day&date=2026-10-30T23:00:00.000Z");
      expect(await loads(page)).toEqual(["later", "later"]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("the day view keeps the focus on a run of empty days while days join it at either end", async () => {
    const page = await open(desktop);
    try {
      // The fixture starts with October 2–4 empty and ends with October 28–30 empty.
      for (const edge of ["later", "earlier"] as const) {
        const key = edge === "later" ? "2026-10-30" : "2026-10-02";
        const run = page.locator(`[data-calendar-group][data-empty][data-calendar-keys*="${key}"]`);
        const title = await run.locator(".k2b-calendar-days__run").textContent();
        const button = run.locator(".k2b-calendar-days__empty");
        await button.focus();
        await button.evaluate((element, edge) => element.setAttribute("data-empty-stop", edge), edge);
        await page.evaluate(
          (from) => (window as unknown as Fixture).setRange(from, "2026-11-07"),
          edge === "later" ? "2026-10-02" : "2026-09-25",
        );
        await page.waitForFunction(
          (key) =>
            [...document.querySelectorAll("[data-calendar-group][data-empty]")].some((run) =>
              run.getAttribute("data-calendar-keys")?.split(",").includes(key),
            ),
          edge === "later" ? "2026-11-06" : "2026-09-25",
        );
        expect(
          await page.evaluate((edge) => {
            const active = document.activeElement;
            return active?.isConnected && active.getAttribute("data-empty-stop") === edge
              ? "the run's button"
              : `${active?.tagName}.${active?.className}: ${active?.textContent?.slice(0, 100)}`;
          }, edge),
        ).toBe("the run's button");
        // Oct 28–Nov 1 and Sep 28–Oct 4. The rest of the new week has its own row.
        expect(await run.locator(".k2b-calendar-days__summary").textContent()).toBe(edge === "later" ? "5 days" : "7 days");
        expect(await run.locator(".k2b-calendar-days__run").textContent()).not.toBe(title);
      }
    } finally {
      await page.close();
    }
  }, 30_000);

  test("the day view keeps a focused event when the clock updates its free time", async () => {
    const page = await open(desktop, { runningClock: true });
    try {
      const event = page.locator('[data-calendar-body="2026-10-09"] [data-calendar-entry="planning"] .k2b-calendar-event');
      await event.focus();
      await event.evaluate((element) => element.setAttribute("data-mark", "1"));
      await page.clock.runFor(120_000);
      await page.waitForFunction(() => document.querySelector(".k2b-calendar-now__time")?.textContent === "10:50");
      expect(
        await page.evaluate(() => {
          const active = document.activeElement;
          return active instanceof HTMLElement && active.isConnected && active.dataset.mark === "1";
        }),
      ).toBe(true);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("Tab from the header enters the day on screen without changing the scroll position", async () => {
    const page = await open(desktop);
    try {
      const top = await dayStart(page, "2026-10-13");
      await page.locator(DAYS).evaluate((element, top) => {
        element.scrollTop = top;
      }, top);
      await page.waitForFunction('window.visible.at(-1) === "2026-10-13"');
      const before = await scrollTop(page, DAYS);
      // The view switcher is the last stop of the header before the days. WebKit puts a focused element on screen in its
      // next rendering update, at whatever has the focus by then; a Tab that a test sends sooner than a person can would
      // carry that reveal onto the day the Tab enters (#3215). The switcher is on screen, so it takes the focus without one.
      await page
        .locator('.k2b-calendar-header .k2b-segmented-control__option[tabindex="0"]')
        .evaluate((option: HTMLElement) => option.focus({ preventScroll: true }));
      await page.keyboard.press("Tab");
      await page.waitForFunction((before) => {
        const scroller = document.querySelector(".k2b-calendar-days__scroll");
        const day = scroller?.querySelector('[data-calendar-keys="2026-10-13"]');
        return Boolean(scroller && Math.abs(scroller.scrollTop - before) <= 1 && day?.contains(document.activeElement));
      }, before);
      expect(Math.abs((await scrollTop(page, DAYS)) - before)).toBeLessThanOrEqual(1);
      expect(await page.locator('[data-calendar-keys="2026-10-13"]').evaluate((day) => day.contains(document.activeElement))).toBe(true);
    } finally {
      await page.close();
    }
  }, 30_000);

  // Spaces' week (mockup v7) opened at 06:00 with its first entry at 08:00: two empty hours pushed the afternoon out of
  // sight. A week starts on screen at the full hour of its earliest entry; earlier hours are a scroll up.
  test("a week starts at the hour of its earliest entry, also not today's, and a step to the next week keeps the hour", async () => {
    const firstHour = (page: Page) =>
      page.evaluate((selector) => {
        const scroller = document.querySelector(selector)!;
        const top = scroller.querySelector(".k2b-calendar-week__top")!.getBoundingClientRect().bottom;
        return [...scroller.querySelectorAll<HTMLElement>(".k2b-calendar-week__hour:not([data-night])")]
          .map((hour) => {
            const box = hour.getBoundingClientRect();
            return { text: hour.textContent, middle: box.top + box.height / 2 };
          })
          .find((hour) => hour.middle >= top - 1)?.text;
      }, WEEK);
    // today's week (now 10:48): the stand-up at 09:00 is its earliest entry, and now stands in sight below it
    const today = await open(desktop, { view: "week" });
    try {
      expect(await firstHour(today)).toBe("09:00");
      const before = await scrollTop(today, WEEK);
      await today.getByRole("link", { name: "Next" }).click();
      await settledOnDay(today);
      expect(await scrollTop(today, WEEK)).toBe(before);
    } finally {
      await today.close();
    }
    const later = await open(desktop, { view: "week", date: "2026-10-20" });
    try {
      expect(await firstHour(later)).toBe("09:00");
    } finally {
      await later.close();
    }
  }, 30_000);

  test("the week gives its tab stop and lost focus to a heading when the focused event leaves", async () => {
    const page = await open(desktop, { view: "week" });
    try {
      const event = page.locator('[data-calendar-body="2026-10-07"] [data-calendar-entry="review"] .k2b-calendar-event');
      // Focus itself sets the grid's tab stop to this entry.
      await event.focus();
      expect(await event.getAttribute("tabindex")).toBe("0");
      await page.evaluate('window.removeEvent("review")');
      await page.waitForFunction(() => {
        const scroller = document.querySelector(".k2b-calendar-week__scroll");
        const tabStops = [...(scroller?.querySelectorAll<HTMLElement>("[data-stop]") ?? [])].filter((stop) => stop.tabIndex === 0);
        const active = document.activeElement;
        return (
          tabStops.length === 1 && active instanceof HTMLElement && active.dataset.stop?.startsWith("h:") && scroller?.contains(active)
        );
      });
      expect(
        await page
          .locator(`${WEEK} [data-stop]`)
          .evaluateAll((stops) => stops.filter((stop) => stop instanceof HTMLElement && stop.tabIndex === 0).length),
      ).toBe(1);
      expect(await page.evaluate(() => document.activeElement?.matches('[data-stop^="h:"]'))).toBe(true);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a checkable all-day bar in the week has a checkbox and Space checks it off", async () => {
    const page = await open(desktop, {
      view: "week",
      date: "2026-10-09",
      events: [{ id: "audit", title: "Audit", start: "2026-10-06", end: "2026-10-09", allDay: true, checked: false, colorHex: "#f59e0b" }],
    });
    try {
      const slot = page.locator(".k2b-calendar-week__slot").filter({ hasText: "Audit" });
      const checkbox = slot.getByRole("checkbox", { name: "Done: Audit", exact: true });
      await checkbox.waitFor();
      expect(await checkbox.getAttribute("aria-checked")).toBe("false");
      // The end is exclusive: the bar covers October 6, 7, and 8.
      expect(
        await slot.evaluate((element) => {
          const style = getComputedStyle(element);
          return Number(style.gridColumnEnd) - Number(style.gridColumnStart);
        }),
      ).toBe(3);
      await slot.locator(".k2b-calendar-event").focus();
      await page.keyboard.press("Space");
      await page.waitForFunction('JSON.stringify(window.checks) === JSON.stringify([["audit", true]])');
      expect(await page.evaluate<Fixture["checks"]>("window.checks")).toEqual([["audit", true]]);
      expect(await checkbox.getAttribute("aria-checked")).toBe("true");
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a finger that holds a task while the calendar goes away starts no drag", async () => {
    const page = await open(phone);
    try {
      const origin = await page.locator("#tray a").evaluate((link) => {
        const rect = link.getBoundingClientRect();
        const point = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
        link.dispatchEvent(
          new PointerEvent("pointerdown", {
            ...point,
            pointerType: "touch",
            pointerId: 7,
            isPrimary: true,
            button: 0,
            bubbles: true,
            cancelable: true,
          }),
        );
        (window as unknown as Fixture).dispose();
        return point;
      });
      // Waiting 800 ms, longer than the 420 ms hold, proves disposal leaves no delayed lift or scroll blocker.
      await page.waitForTimeout(800);
      expect(await page.locator("#tray li").getAttribute("data-lifted")).toBeNull();
      expect(
        await page.evaluate(() => {
          const event = new Event("touchmove", { bubbles: true, cancelable: true });
          document.dispatchEvent(event);
          return event.defaultPrevented;
        }),
      ).toBe(false);
      expect(
        await page.locator("#tray a").evaluate((link) => {
          const event = new Event("contextmenu", { bubbles: true, cancelable: true });
          link.dispatchEvent(event);
          return event.defaultPrevented;
        }),
      ).toBe(false);
      await page.evaluate(
        (origin) =>
          new Promise<void>((done) => {
            let step = 0;
            const move = () => {
              step++;
              window.dispatchEvent(
                new PointerEvent("pointermove", {
                  pointerType: "touch",
                  pointerId: 7,
                  isPrimary: true,
                  clientX: origin.clientX,
                  clientY: origin.clientY + step * 20,
                  bubbles: true,
                  cancelable: true,
                }),
              );
              if (step < 4) requestAnimationFrame(move);
              else done();
            };
            move();
          }),
        origin,
      );
      expect(await page.locator(".k2b-calendar-token").count()).toBe(0);
      await page.evaluate((origin) => {
        window.dispatchEvent(
          new PointerEvent("pointerup", {
            pointerType: "touch",
            pointerId: 7,
            isPrimary: true,
            button: 0,
            clientX: origin.clientX,
            clientY: origin.clientY + 80,
            bubbles: true,
            cancelable: true,
          }),
        );
      }, origin);
      expect(await page.locator(".k2b-calendar-token").count()).toBe(0);
      expect(await page.evaluate(() => (window as unknown as Fixture).drops)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a finger that holds a task and lets go without moving leaves scrolling and the task as they were", async () => {
    const page = await open(phone);
    try {
      const hold = async () => {
        const origin = await page.locator("#tray a").evaluate((link) => {
          const rect = link.getBoundingClientRect();
          const point = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
          link.dispatchEvent(
            new PointerEvent("pointerdown", {
              ...point,
              pointerType: "touch",
              pointerId: 7,
              isPrimary: true,
              button: 0,
              bubbles: true,
              cancelable: true,
            }),
          );
          const menu = new Event("contextmenu", { bubbles: true, cancelable: true });
          link.dispatchEvent(menu);
          return { ...point, menuPrevented: menu.defaultPrevented };
        });
        expect(origin.menuPrevented).toBe(true);
        // The hold lifts the task after 420 ms; timers stretch on a busy machine, so the test waits for the lift.
        await page.waitForSelector('#tray li[data-lifted="true"]', { timeout: 10_000 });
        return origin;
      };
      const touchMovePrevented = () =>
        page.evaluate(() => {
          const event = new Event("touchmove", { bubbles: true, cancelable: true });
          document.dispatchEvent(event);
          return event.defaultPrevented;
        });
      const release = (type: "pointerup" | "pointercancel") =>
        page.evaluate((type) => {
          window.dispatchEvent(new PointerEvent(type, { pointerType: "touch", pointerId: 7, isPrimary: true, button: 0 }));
        }, type);
      const before = await scrollTop(page, DAYS);
      for (const type of ["pointerup", "pointercancel"] as const) {
        await hold();
        expect(await touchMovePrevented()).toBe(true);
        expect(
          await page.evaluate(() => {
            const menu = new Event("contextmenu", { bubbles: true, cancelable: true });
            document.querySelector("#tray a")!.dispatchEvent(menu);
            return menu.defaultPrevented;
          }),
        ).toBe(true);
        await release(type);
        expect(await touchMovePrevented()).toBe(false);
        expect(await page.locator("#tray li").getAttribute("data-lifted")).toBeNull();
        expect(await scrollTop(page, DAYS)).toBe(before);
        expect(await page.evaluate(() => (window as unknown as Fixture).drops)).toEqual([]);
        expect(
          await page.evaluate(() => {
            const menu = new Event("contextmenu", { bubbles: true, cancelable: true });
            document.querySelector("#tray a")!.dispatchEvent(menu);
            return menu.defaultPrevented;
          }),
        ).toBe(false);
      }
      const origin = await hold();
      expect(await touchMovePrevented()).toBe(true);
      await page.evaluate(
        ({ origin, selector }) =>
          new Promise<void>((done) => {
            const bounds = document.querySelector(selector)!.getBoundingClientRect();
            const gap = [
              ...document.querySelectorAll('[data-calendar-body="2026-10-09"] .k2b-calendar-gap:not([data-short]):not([data-past="true"])'),
            ]
              .map((element) => element.getBoundingClientRect())
              .find((rect) => rect.top + rect.height / 2 > bounds.top + 56 && rect.top + rect.height / 2 < bounds.bottom - 56);
            if (!gap) throw new Error("No free time is visible for the external drag.");
            const target = { clientX: gap.left + gap.width / 2, clientY: gap.top + gap.height / 2 };
            let step = 0;
            const move = () => {
              step++;
              window.dispatchEvent(
                new PointerEvent("pointermove", {
                  pointerType: "touch",
                  pointerId: 7,
                  isPrimary: true,
                  clientX: origin.clientX + ((target.clientX - origin.clientX) * step) / 8,
                  clientY: origin.clientY + ((target.clientY - origin.clientY) * step) / 8,
                  bubbles: true,
                  cancelable: true,
                }),
              );
              if (step < 8) requestAnimationFrame(move);
              else done();
            };
            move();
          }),
        { origin, selector: DAYS },
      );
      await release("pointerup");
      expect(await page.evaluate(() => (window as unknown as Fixture).drops.length)).toBe(1);
      expect(await page.locator("#tray li").getAttribute("data-lifted")).toBeNull();
      expect(await touchMovePrevented()).toBe(false);
    } finally {
      await page.close();
    }
  }, 30_000);

  for (const view of ["day", "week"] as const) {
    test(`going to a day outside the loaded days shows that day once it loads (${view})`, async () => {
      const page = await open(desktop, { view });
      try {
        await page.waitForFunction(() => (window as unknown as Fixture).visible.length > 0);
        await page.evaluate(() => (window as unknown as Fixture).setDate("2026-11-18"));
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
        await page.evaluate(() => (window as unknown as Fixture).setRange("2026-11-09", "2026-12-06"));
        // the day view names its month; the day itself stands in its own head
        await titled(page, view === "day" ? "November 2026" : "Nov 16 – 22, 2026");
        const first = view === "day" ? "2026-11-18" : "2026-11-16";
        await page.waitForFunction((key) => (window as unknown as Fixture).visible.at(-1) === key, first);
        expect(await page.evaluate(() => (window as unknown as Fixture).visible.at(-1))).toBe(first);
      } finally {
        await page.close();
      }
    }, 30_000);
  }

  // The approved week (Spaces v7) heads a day with its weekday and number only; no line of its busy time below them.
  for (const [name, context] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const)
    test(`the week's day heads draw no mark below the number on a ${name}`, async () => {
      const page = await open(context, { view: "week" });
      try {
        await settled(page);
        const marks = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>(".k2b-calendar-week__head *")]
            .filter((element) => {
              const rect = element.getBoundingClientRect();
              const style = getComputedStyle(element);
              return (
                rect.width > 0 &&
                rect.height > 0 &&
                rect.height <= 4 &&
                style.visibility !== "hidden" &&
                style.backgroundColor !== "rgba(0, 0, 0, 0)"
              );
            })
            .map((element) => `${element.closest<HTMLElement>(".k2b-calendar-week__head")?.dataset.stop}: ${element.className}`),
        );
        expect(marks).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);

  test("the week view opens at the week of its date, and on a phone at that day", async () => {
    const desktopPage = await open(desktop, { view: "week", date: "2026-10-14" });
    try {
      await desktopPage.waitForFunction(() => (window as unknown as Fixture).visible.at(-1) === "2026-10-12");
      await titled(desktopPage, "Oct 12 – 18, 2026");
      expect(await desktopPage.evaluate(() => (window as unknown as Fixture).visible.at(-1))).toBe("2026-10-12");
    } finally {
      await desktopPage.close();
    }

    // Tuesday of today's week: the phone keeps the named day in front instead of jumping to today, Friday.
    const phonePage = await open(phone, { view: "week", date: "2026-10-06" });
    try {
      await phonePage.waitForFunction(() => (window as unknown as Fixture).visible.at(-1) === "2026-10-06");
      await titled(phonePage, "Oct 6 – 8, 2026");
    } finally {
      await phonePage.close();
    }
  }, 30_000);

  test("the week title reserves the width of a range across the new year", async () => {
    const page = await open(desktop, { view: "week" });
    try {
      await page.waitForFunction(() =>
        [...document.querySelectorAll(".k2b-calendar-header__title-size")].some(
          (element) => element.textContent === "Dec 28, 2026 – Jan 3, 2027",
        ),
      );
      expect(await page.locator(".k2b-calendar-header__title-size").allTextContents()).toContain("Dec 28, 2026 – Jan 3, 2027");
    } finally {
      await page.close();
    }
  }, 30_000);

  test("the Today button keeps its width when its dot turns into an arrow", async () => {
    const page = await open(desktop);
    try {
      // The real icon font: the dot and the arrow are glyphs of their own width.
      await loadIcons(page);
      const today = page.locator(".k2b-calendar-header__today");
      expect(await today.getAttribute("data-direction")).toBe("here");
      const before = await place(page, ".k2b-calendar-header__today");
      const top = await dayStart(page, "2026-10-20");
      await page.locator(DAYS).evaluate((element, value) => {
        element.scrollTop = value;
      }, top);
      await page.waitForFunction(() => document.querySelector(".k2b-calendar-header__today")?.getAttribute("data-direction") === "up");
      expect(await place(page, ".k2b-calendar-header__today")).toEqual(before);
    } finally {
      await page.close();
    }
  }, 30_000);

  for (const view of ["day", "week"] as const) {
    test(`two to-dos due at the same time keep their own pills and checkboxes (${view})`, async () => {
      const due = (id: string, title: string): CalendarEvent => ({
        id,
        title,
        start: "2026-10-09T17:00:00+02:00",
        display: "marker",
        checked: false,
        colorHex: "#f59e0b",
      });
      const page = await open(desktop, { view, events: [due("invoice", "Pay supplier invoice"), due("report", "Send report")] });
      try {
        const pill = (id: string) => `[data-calendar-body="2026-10-09"] [data-calendar-entry="${id}"] .k2b-calendar-marker__pill`;
        await page.locator(pill("report")).scrollIntoViewIfNeeded();
        const [a, b] = await Promise.all([page.locator(pill("invoice")).boundingBox(), page.locator(pill("report")).boundingBox()]);
        // The earlier entry sits on the left, and the pills leave each other room.
        expect(a!.x + a!.width).toBeLessThanOrEqual(b!.x);
        for (const id of ["invoice", "report"]) {
          expect(
            await page.locator(`${pill(id)} .k2b-calendar-check`).evaluate((element, entry) => {
              const box = element.getBoundingClientRect();
              const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
              return hit?.closest("[data-calendar-entry]")?.getAttribute("data-calendar-entry") === entry;
            }, id),
          ).toBe(true);
        }
      } finally {
        await page.close();
      }
    }, 30_000);
  }

  test("a host date that names the first day on screen keeps the place", async () => {
    const page = await open(desktop);
    try {
      const start = await dayStart(page, "2026-10-13");
      await page.locator(DAYS).evaluate((element, top) => {
        element.scrollTop = top + 300;
      }, start);
      await page.waitForFunction(() => (window as unknown as Fixture).visible.at(-1) === "2026-10-13");
      const before = await scrollTop(page, DAYS);
      await page.evaluate(() => (window as unknown as Fixture).setDate("2026-10-13"));
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      await page.waitForTimeout(300);
      expect(Math.abs((await scrollTop(page, DAYS)) - before)).toBeLessThanOrEqual(1);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("the day view brakes at a day start and settles onto it", async () => {
    const page = await open(desktop);
    try {
      const start = await dayStart(page, "2026-10-13");
      await page.locator(DAYS).evaluate((element, top) => {
        element.scrollTop = top;
      }, start - 80);
      await page.waitForTimeout(400);
      // Four wheel steps toward the day start would move 80 px; near the start they move much less.
      await gesture(page, DAYS, 0, 20, 4);
      const braked = await scrollTop(page, DAYS);
      expect(braked).toBeGreaterThan(start - 80 + 40);
      expect(braked).toBeLessThan(start);
      // Resting close to the start glides onto it.
      await page.locator(DAYS).evaluate((element, top) => {
        element.scrollTop = top;
      }, start - 25);
      await gesture(page, DAYS, 0, 2, 1);
      await page.waitForFunction(
        ([selector, top]) => Math.round(document.querySelector(selector as string)!.scrollTop) === top,
        [DAYS, start] as const,
        { timeout: 10_000 },
      );
      expect(Math.round(await scrollTop(page, DAYS))).toBe(start);
      // A day start that was passed fills its line.
      await page.locator(DAYS).evaluate((element, top) => {
        element.scrollTop = top;
      }, start - 30);
      await page.waitForTimeout(50);
      const cross = await page.evaluate(() =>
        document
          .querySelector<HTMLElement>('[data-calendar-keys="2026-10-13"] > .k2b-calendar-days__head')!
          .style.getPropertyValue("--k2b-calendar-cross"),
      );
      expect(Number(cross)).toBeGreaterThan(0.5);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("the day view keeps what the reader sees in place while earlier days come in", async () => {
    const page = await open(desktop);
    try {
      // Moving toward the first loaded day asks for the week before it. The view rests in the middle of a day, away
      // from the day starts it settles onto.
      await page.locator(DAYS).evaluate((element) => {
        element.scrollTop = 600;
      });
      await page.waitForTimeout(50);
      await page.locator(DAYS).evaluate((element) => {
        element.scrollTop = 400;
      });
      await page.waitForFunction(() => (window as unknown as Fixture).loads.includes("earlier"));
      const before = await place(page, '[data-calendar-entry="call"]');
      const top = await place(page, '[data-calendar-keys="2026-10-05"] .k2b-calendar-days__head');
      expect(await page.evaluate(() => (window as unknown as Fixture).release())).toBe(1);
      await page.waitForSelector('[data-calendar-entry="standup-1"]', { state: "attached" });
      await page.waitForTimeout(100);
      expect(await place(page, '[data-calendar-entry="call"]')).toEqual(before);
      expect(await place(page, '[data-calendar-keys="2026-10-05"] .k2b-calendar-days__head')).toEqual(top);
      // The days came in above; the view did not ask again on its own.
      await page.waitForTimeout(300);
      expect(await loads(page)).toEqual(["earlier"]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a week gesture keeps its axis and settles on a day start; the arrows move by weeks", async () => {
    const page = await open(desktop, { view: "week" });
    try {
      const width = await page
        .locator("[data-calendar-column]")
        .first()
        .evaluate((column) => column.getBoundingClientRect().width);
      const position = () => page.locator(WEEK).evaluate((element) => ({ left: element.scrollLeft, top: element.scrollTop }));
      const { left, top } = await position();
      expect(Math.round(left / width)).toBe(3);
      await gesture(page, WEEK, 30, 6, 10);
      // The gesture went sideways only; once it rests, the strip settles on a day start.
      expect((await position()).top).toBe(top);
      await settledOnDay(page);
      const { left: sideways, top: sidewaysTop } = await position();
      expect(sidewaysTop).toBe(top);
      expect(sideways).toBeGreaterThan(left);
      expect(Math.abs(sideways / width - Math.round(sideways / width))).toBeLessThan(0.01);
      // A vertical gesture with a slight sideways drift moves no day. A pause longer than the gap between the wheel
      // events of one gesture makes it a gesture of its own.
      await page.waitForTimeout(GESTURE_GAP_MS + 100);
      await gesture(page, WEEK, 6, 40, 6);
      expect((await position()).left).toBe(sideways);
      await settledOnDay(page);
      const { left: afterVertical } = await position();
      expect(afterVertical).toBe(sideways);
      await page.waitForTimeout(GESTURE_GAP_MS + 100);
      await gesture(page, WEEK, 0, 120, 1, true);
      expect((await position()).left).toBeGreaterThan(afterVertical);
      await settledOnDay(page);
      // Next goes to the start of the next week, Today back to this one.
      await page.getByRole("link", { name: "Next" }).click();
      await titled(page, "Oct 12 – 18, 2026");
      expect(await page.locator(".k2b-calendar-header__title > span").first().textContent()).toBe("Oct 12 – 18, 2026");
      expect(await page.locator(".k2b-calendar-header__today").getAttribute("data-direction")).toBe("left");
      await page.locator(".k2b-calendar-header__today").click();
      await titled(page, "Oct 5 – 11, 2026");
      expect(await page.locator(".k2b-calendar-header__title > span").first().textContent()).toBe("Oct 5 – 11, 2026");
    } finally {
      await page.close();
    }
  }, 30_000);

  test("the week view keeps its days in place while earlier days come in, and its nights open where entries lie", async () => {
    const page = await open(desktop, { view: "week", date: "2026-10-12" });
    try {
      expect(await page.locator(".k2b-calendar-week__moon").getAttribute("aria-expanded")).toBe("true");
      await page.locator(WEEK).evaluate((element) => {
        element.scrollLeft -= element.querySelector("[data-calendar-column]")!.getBoundingClientRect().width * 7;
      });
      await page.waitForFunction(() => (window as unknown as Fixture).loads.includes("earlier"));
      const before = await place(page, '[data-calendar-head="2026-10-05"]');
      const hours = await place(page, '[data-calendar-body="2026-10-07"]');
      await page.evaluate(() => (window as unknown as Fixture).release());
      await page.waitForSelector('[data-calendar-head="2026-09-25"]', { state: "attached" });
      await page.waitForTimeout(100);
      expect(await place(page, '[data-calendar-head="2026-10-05"]')).toEqual(before);
      // The week that came in needs two all-day rows; off screen it changes nothing, and the hours stay put.
      expect(await place(page, '[data-calendar-body="2026-10-07"]')).toEqual(hours);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a checkable to-do in a folded week night keeps its checkbox and its place in the arrow keys", async () => {
    const page = await open(desktop, {
      view: "week",
      date: "2026-10-09",
      events: [
        {
          id: "callback",
          title: "Call back",
          start: "2026-10-07T23:00:00+02:00",
          display: "marker",
          checked: false,
          colorHex: "#f59e0b",
        },
      ],
    });
    try {
      const moon = page.locator(".k2b-calendar-week__moon");
      await page.waitForSelector('.k2b-calendar-week__moon[aria-expanded="true"]');
      expect(await moon.getAttribute("aria-expanded")).toBe("true");
      await moon.click();
      const fold = '[data-calendar-body="2026-10-07"] .k2b-calendar-week__fold-cell';
      await page.waitForSelector(fold, { state: "attached" });
      expect(await moon.getAttribute("aria-expanded")).toBe("false");
      const chip = page.locator(fold).locator(".k2b-calendar-event").filter({ hasText: "Call back" });
      expect(await chip.count()).toBe(1);
      // Folding a night keeps the to-do's checkbox, just as in its open hours.
      const checkbox = page.locator(fold).getByRole("checkbox", { name: "Done: Call back", exact: true });
      expect(await checkbox.count()).toBe(1);
      expect(await checkbox.getAttribute("aria-checked")).toBe("false");
      await page.locator('[data-calendar-body="2026-10-07"] [data-calendar-entry="review"] .k2b-calendar-event').focus();
      // Down passes the free time after Design review and reaches the folded entry after the waking hours.
      for (let step = 0; step < 3; step++) {
        await page.keyboard.press("ArrowDown");
        if (await chip.evaluate((element) => element.contains(document.activeElement))) break;
      }
      await page.waitForFunction((selector) => {
        const active = document.activeElement;
        const cell = document.querySelector(selector);
        return Boolean(cell && active && cell.contains(active) && active.getAttribute("aria-description")?.includes("Call back"));
      }, fold);
      expect(await chip.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      expect(await chip.getAttribute("tabindex")).toBe("0");
      await page.keyboard.press("Space");
      await page.waitForFunction(() => JSON.stringify((window as unknown as Fixture).checks) === JSON.stringify([["callback", true]]));
      expect(await page.evaluate(() => (window as unknown as Fixture).checks)).toEqual([["callback", true]]);
    } finally {
      await page.close();
    }
  }, 30_000);

  // #923: Alt with an arrow moves the focused entry through `onEventDrop` as a drag does, says where it is now, and the
  // focus stays on it; without `onEventDrop` the keys do nothing.
  for (const view of ["day", "week"] as const)
    test(`the ${view} view moves a focused entry by a slot and by a day with Alt and an arrow`, async () => {
      const page = await open(desktop, { view, movable: true, showMoves: true });
      const focused = () =>
        page.evaluate(() => {
          const active = document.activeElement;
          return [
            active?.closest<HTMLElement>("[data-calendar-body]")?.dataset.calendarBody,
            active?.closest<HTMLElement>("[data-calendar-entry]")?.dataset.calendarEntry,
          ];
        });
      const heard = (text: string) =>
        page.waitForFunction(
          (line) => [...document.querySelectorAll("[aria-live]")].some((region) => region.textContent?.includes(line)),
          text,
        );
      try {
        const call = page.locator('[data-calendar-body="2026-10-09"] [data-calendar-entry="call"] .k2b-calendar-event');
        expect(await call.getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight");
        await call.focus();
        await page.keyboard.press("Alt+ArrowDown");
        await heard("Supplier call moved to Friday, October 9, 10:45–11:30");
        await settled(page);
        expect(await focused()).toEqual(["2026-10-09", "call"]);
        // the calendar takes Alt+Right for itself, so the browser does not go forward in its history
        await page.evaluate(() =>
          window.addEventListener("keydown", (event) => {
            if (event.altKey && event.key === "ArrowRight") (window as unknown as { taken?: boolean }).taken = event.defaultPrevented;
          }),
        );
        await page.keyboard.press("Alt+ArrowRight");
        await heard("Supplier call moved to Saturday, October 10, 10:45–11:30");
        await settled(page);
        expect(await page.evaluate(() => (window as unknown as { taken?: boolean }).taken)).toBe(true);
        expect(await focused()).toEqual(["2026-10-10", "call"]);
        // a deadline moves by a slot too and stays a deadline
        await page.locator('[data-calendar-body="2026-10-09"] [data-calendar-entry="invoices"] .k2b-calendar-event').focus();
        await page.keyboard.press("Alt+ArrowUp");
        await heard("Check invoices moved to Friday, October 9, due 15:45");
        await settled(page);
        expect(await page.evaluate(() => (window as unknown as Fixture).moves)).toEqual([
          ["call", "2026-10-09T08:45:00.000Z", "2026-10-09T09:30:00.000Z", false],
          ["call", "2026-10-10T08:45:00.000Z", "2026-10-10T09:30:00.000Z", false],
          ["invoices", "2026-10-09T13:45:00.000Z", "2026-10-09T13:45:00.000Z", false],
        ]);
      } finally {
        await page.close();
      }
      const still = await open(desktop, { view });
      try {
        const lunch = still.locator('[data-calendar-entry="lunch"] .k2b-calendar-event');
        expect(await lunch.getAttribute("aria-keyshortcuts")).toBeNull();
        await lunch.focus();
        await still.keyboard.press("Alt+ArrowDown");
        await settled(still);
        expect(await still.evaluate(() => (window as unknown as Fixture).moves)).toEqual([]);
      } finally {
        await still.close();
      }
    }, 30_000);

  // #923: Alt+Shift with Up or Down moves a timed entry's end through `onEventResize`, by a slot and down to one slot;
  // an all-day entry moves by days with Alt and Left or Right, and Up and Down leave it.
  for (const view of ["day", "week"] as const)
    test(`the ${view} view changes a focused entry's length with Alt+Shift and moves an all-day entry by days`, async () => {
      const page = await open(desktop, {
        view,
        movable: true,
        showMoves: true,
        resizable: true,
        events: [{ id: "rent", title: "Pay rent", start: "2026-10-09", allDay: true, colorHex: "#f59e0b" }],
      });
      const heard = (text: string) =>
        page.waitForFunction(
          (line) => [...document.querySelectorAll("[aria-live]")].some((region) => region.textContent?.includes(line)),
          text,
        );
      const focused = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.moveEntry);
      const fixture = () =>
        page.evaluate(() => {
          const host = window as unknown as Fixture;
          return { moves: host.moves, resizes: host.resizes };
        });
      try {
        const call = page.locator('[data-calendar-entry="call"] .k2b-calendar-event');
        expect(await call.getAttribute("aria-keyshortcuts")).toBe(
          "Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight Alt+Shift+ArrowUp Alt+Shift+ArrowDown",
        );
        await call.focus();
        await page.keyboard.press("Alt+Shift+ArrowDown");
        await heard("Supplier call now 10:30–11:30 · 1 hr");
        await settled(page);
        expect(await focused()).toBe("call");
        // three slots shorter it is one slot long, and a fourth press changes nothing
        for (const end of ["11:15", "11:00", "10:45"]) {
          await page.keyboard.press("Alt+Shift+ArrowUp");
          await heard(`Supplier call now 10:30–${end}`);
          await settled(page);
        }
        await page.keyboard.press("Alt+Shift+ArrowUp");
        await settled(page);
        expect((await fixture()).resizes).toEqual([
          ["call", "2026-10-09T08:30:00.000Z", "2026-10-09T09:30:00.000Z"],
          ["call", "2026-10-09T08:30:00.000Z", "2026-10-09T09:15:00.000Z"],
          ["call", "2026-10-09T08:30:00.000Z", "2026-10-09T09:00:00.000Z"],
          ["call", "2026-10-09T08:30:00.000Z", "2026-10-09T08:45:00.000Z"],
        ]);
        expect(await focused()).toBe("call");

        const rent = page.locator('.k2b-calendar-event[data-move-entry="rent"]').first();
        expect(await rent.getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowLeft Alt+ArrowRight");
        await rent.focus();
        // an all-day entry leaves these keys to the browser, which may scroll with them
        await page.keyboard.press("Alt+ArrowUp");
        await page.keyboard.press("Alt+Shift+ArrowDown");
        await settled(page);
        // in the week the all-day row stays on screen, so the hours stay where they were when the focus follows the entry
        const scroller = page.locator(".k2b-calendar-week__scroll, .k2b-calendar-days__scroll").first();
        const hours = () => scroller.evaluate((element) => element.scrollTop);
        await scroller.evaluate((element) => {
          element.scrollTop = 120;
        });
        const before = await hours();
        await page.keyboard.press("Alt+ArrowLeft");
        await heard("Pay rent moved to Thursday, October 8");
        await settled(page);
        expect(await focused()).toBe("rent");
        if (view === "week") expect(await hours()).toBe(before);
        expect((await fixture()).moves).toEqual([["rent", "2026-10-07T22:00:00.000Z", "2026-10-08T22:00:00.000Z", true]]);
        expect((await fixture()).resizes).toHaveLength(4);
      } finally {
        await page.close();
      }
    }, 30_000);

  test("the arrows of the week skip free time too short to show", async () => {
    const page = await open(desktop, { view: "week" });
    try {
      // Between lunch and the planning there are 45 free minutes, which the column hides.
      await page.locator('[data-calendar-entry="lunch"] .k2b-calendar-event').focus();
      await page.keyboard.press("ArrowDown");
      expect(await page.evaluate(() => document.activeElement?.closest<HTMLElement>("[data-calendar-entry]")?.dataset.calendarEntry)).toBe(
        "planning",
      );
    } finally {
      await page.close();
    }
  }, 30_000);

  test("on a phone the week shows three days, a tap shows a column's free time, and the next one proposes an hour", async () => {
    const page = await open(phone, { view: "week" });
    try {
      const visible = await page.locator(WEEK).evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return [...element.querySelectorAll<HTMLElement>("[data-calendar-column]")]
          .filter((column) => {
            const rect = column.getBoundingClientRect();
            return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
          })
          .map((column) => column.dataset.calendarBody);
      });
      expect(visible).toEqual(["2026-10-09", "2026-10-10", "2026-10-11"]);
      const saturday = page.locator('[data-calendar-column][data-calendar-body="2026-10-10"]');
      const area = (await saturday.boundingBox())!;
      const gap = saturday.locator(".k2b-calendar-gap").first();
      expect(await gap.evaluate((element) => getComputedStyle(element).opacity)).toBe("0");
      await page.touchscreen.tap(area.x + area.width / 2, area.y + area.height * 0.72);
      expect(await saturday.getAttribute("data-active")).toBe("true");
      await settled(page);
      expect(await gap.evaluate((element) => getComputedStyle(element).opacity)).toBe("1");
      await page.touchscreen.tap(area.x + area.width / 2, area.y + area.height * 0.72);
      const draft = saturday.locator(".k2b-calendar-draft__open");
      await draft.waitFor();
      expect(await draft.textContent()).toMatch(/^\d\d:\d\d–\d\d:\d\d · 1 hr$/);
      await draft.tap();
      expect((await page.evaluate(() => (window as unknown as Fixture).slots)).length).toBe(1);
      // Nothing reaches past the page.
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    } finally {
      await page.close();
    }
  }, 30_000);

  // An entry that crosses the start of a day is a band in both days. Taken at either of them it keeps its time and its
  // length, and only its real start and end have a grip.
  test("the week moves an entry over the night by a day from either of its bands, and a click's jitter leaves it", async () => {
    const page = await open(
      { viewport: { width: 1280, height: 2400 } },
      {
        view: "week",
        movable: true,
        resizable: true,
        events: [
          { id: "watch", title: "Night watch", start: "2026-10-07T22:00:00+02:00", end: "2026-10-08T09:00:00+02:00", colorHex: "#0ea5e9" },
        ],
      },
    );
    try {
      const bandOf = (day: string) => page.locator(`[data-calendar-body="${day}"] [data-calendar-entry="watch"]`);
      const column = (await page.locator('[data-calendar-body="2026-10-07"]').boundingBox())!.width;
      const drag = async (day: string, columns: number, down = 0) => {
        const box = (await bandOf(day).boundingBox())!;
        const [x, y] = [box.x + 20, box.y + Math.min(20, box.height / 2)];
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + (column * columns) / 2 + 8, y + 8, { steps: 4 });
        await page.mouse.move(x + column * columns, y + down, { steps: 4 });
        await page.mouse.up();
        await settled(page);
      };
      const moves = () => page.evaluate(() => (window as unknown as Fixture).moves.splice(0));

      for (const day of ["2026-10-07", "2026-10-08"]) {
        await drag(day, 0);
        expect(await moves()).toEqual([]);
        await drag(day, 1);
        expect(await moves()).toEqual([["watch", "2026-10-08T20:00:00.000Z", "2026-10-09T07:00:00.000Z", false]]);
      }
      const grips = (day: string) =>
        bandOf(day)
          .locator(".k2b-calendar-band__grip")
          .evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset.edge));
      expect(await grips("2026-10-07")).toEqual(["start"]);
      expect(await grips("2026-10-08")).toEqual(["end"]);
    } finally {
      await page.close();
    }
  }, 30_000);

  // #1436: an entry of the all-day row moves by whole days and stays all-day, as in the month; nothing else moves while
  // it does. A finger scrolls, as on every other entry of the calendar.
  test("the week moves an all-day bar and an all-day deadline by the days the pointer crosses", async () => {
    const page = await open(desktop, {
      view: "week",
      movable: true,
      events: [
        { id: "trip", title: "Trip", start: "2026-10-06", end: "2026-10-08", allDay: true, colorHex: "#22c55e" },
        { id: "rent", title: "Pay rent", start: "2026-10-07", allDay: true, display: "marker", colorHex: "#f59e0b" },
      ],
    });
    try {
      const column = await page
        .locator("[data-calendar-column]")
        .first()
        .evaluate((element) => element.getBoundingClientRect().width);
      const hours = () => page.locator(".k2b-calendar-week__body").evaluate((element) => Math.round(element.getBoundingClientRect().top));
      const top = await hours();
      const drag = async (title: string, columns: number) => {
        const chip = (await page.locator(".k2b-calendar-week__all-day [data-calendar-event]", { hasText: title }).boundingBox())!;
        const y = chip.y + chip.height / 2;
        await page.mouse.move(chip.x + 10, y);
        await page.mouse.down();
        await page.mouse.move(chip.x + 10 + (column * columns) / 2, y, { steps: 4 });
        await page.mouse.move(chip.x + 10 + column * columns, y, { steps: 4 });
      };

      await drag("Trip", 2);
      // where it would land shows over the two days it covers; the hours below stay in place
      const drop = page.locator(".k2b-calendar-week__range[data-drop]");
      await drop.waitFor();
      const landing = (await drop.boundingBox())!;
      expect(Math.round(landing.width / column)).toBe(2);
      const thursday = (await page.locator('[data-calendar-body="2026-10-08"]').boundingBox())!;
      expect(Math.abs(landing.x - thursday.x)).toBeLessThan(4);
      expect(await page.locator('.k2b-calendar-week__all-day [data-moving="true"]', { hasText: "Trip" }).count()).toBe(1);
      expect(await hours()).toBe(top);
      await page.mouse.up();
      await settled(page);
      expect(await drop.count()).toBe(0);

      await drag("Pay rent", -1);
      await page.mouse.up();
      await settled(page);
      expect(await page.evaluate(() => (window as unknown as Fixture).moves)).toEqual([
        // Tuesday and Wednesday become Thursday and Friday, all-day
        ["trip", "2026-10-07T22:00:00.000Z", "2026-10-09T22:00:00.000Z", true],
        // due Wednesday, now Tuesday, still a date
        ["rent", "2026-10-05T22:00:00.000Z", "2026-10-06T22:00:00.000Z", true],
      ]);
      expect(await hours()).toBe(top);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("the day view moves an all-day entry to the day it is dropped on, and a short move leaves it", async () => {
    const page = await open(
      { viewport: { width: 1280, height: 2400 } },
      {
        movable: true,
        events: [
          { id: "trip", title: "Trip", start: "2026-10-09", end: "2026-10-10", allDay: true, colorHex: "#22c55e" },
          { id: "market", title: "Market", start: "2026-10-10T09:00:00+02:00", end: "2026-10-10T10:00:00+02:00", colorHex: "#0ea5e9" },
        ],
      },
    );
    try {
      const saturday = page.locator('[data-calendar-group][data-calendar-keys="2026-10-10"] .k2b-calendar-days__all-day');
      await saturday.waitFor();
      const body = () =>
        page.locator('[data-calendar-body="2026-10-09"]').evaluate((element) => Math.round(element.getBoundingClientRect().top));
      const top = await body();
      const chip = (await page
        .locator('[data-calendar-keys="2026-10-09"] .k2b-calendar-days__all-day [data-calendar-event]')
        .boundingBox())!;
      // a few pixels within the day are a click's jitter, no move
      await page.mouse.move(chip.x + 10, chip.y + chip.height / 2);
      await page.mouse.down();
      await page.mouse.move(chip.x + 13, chip.y + chip.height / 2 + 2);
      await page.mouse.up();
      await settled(page);
      expect(await page.evaluate(() => (window as unknown as Fixture).moves)).toEqual([]);

      const target = (await saturday.boundingBox())!;
      await page.mouse.move(chip.x + 10, chip.y + chip.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
      await page.locator('[data-calendar-keys="2026-10-10"] .k2b-calendar-days__all-day[data-drop]').waitFor();
      expect(await page.locator(".k2b-calendar-days__all-day[data-drop]").count()).toBe(1);
      expect(await body()).toBe(top);
      await page.mouse.up();
      expect(await page.evaluate(() => (window as unknown as Fixture).moves)).toEqual([
        ["trip", "2026-10-09T22:00:00.000Z", "2026-10-10T22:00:00.000Z", true],
      ]);
      expect(await page.locator(".k2b-calendar-days__all-day[data-drop]").count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 30_000);

  // #6727: a busy machine delivers a whole quick drag between two frames, which left the view still at the edge.
  test("the day view scrolls on when an all-day entry reaches either edge before the first frame", async () => {
    const page = await open(desktop, {
      movable: true,
      events: [{ id: "trip", title: "Trip", start: "2026-10-09", end: "2026-10-10", allDay: true, colorHex: "#22c55e" }],
    });
    try {
      const chip = page.locator('[data-calendar-keys="2026-10-09"] .k2b-calendar-days__all-day [data-calendar-event]');
      const area = (await page.locator(DAYS).boundingBox())!;
      for (const edge of ["top", "bottom"] as const) {
        await chip.evaluate((element) => element.scrollIntoView({ block: "center" }));
        await settled(page);
        const box = (await chip.boundingBox())!;
        const scrolled = await scrolledAfterOneFrameDrag(page, DAYS, async () => {
          await page.mouse.move(box.x + 10, box.y + box.height / 2);
          await page.mouse.down();
          await page.mouse.move(box.x + 10, edge === "top" ? area.y + 4 : area.y + area.height - 4, { steps: 8 });
        });
        if (edge === "top") expect(scrolled).toBeLessThan(-30);
        else expect(scrolled).toBeGreaterThan(30);
        await page.keyboard.press("Escape");
        await page.mouse.up();
      }
    } finally {
      await page.close();
    }
  }, 30_000);

  // The list lies above the calendar, so the task comes in over the top edge.
  for (const view of ["day", "week"] as const)
    for (const pointerType of ["mouse", "touch"] as const)
      test(`a task dragged into the ${view} view by ${pointerType} before the first frame scrolls only after it was well inside`, async () => {
        const page = await open(pointerType === "touch" ? phone : desktop, { view });
        const scroller = view === "day" ? DAYS : WEEK;
        // Playwright drives touch only as a whole tap, so a finger's drag consists of synthetic events.
        const finger = (type: string, x: number, y: number) =>
          page.evaluate(
            ({ type, x, y }) => {
              const target = type === "pointerdown" ? document.querySelector("#tray a")! : window;
              const init = { pointerType: "touch", pointerId: 7, isPrimary: true, bubbles: true, cancelable: true };
              target.dispatchEvent(new PointerEvent(type, { ...init, clientX: x, clientY: y }));
            },
            { type, x, y },
          );
        try {
          const task = (await page.locator("#tray a").boundingBox())!;
          const area = (await page.locator(scroller).boundingBox())!;
          const from = { x: task.x + task.width / 2, y: task.y + task.height / 2 };
          const x = area.x + area.width / 2;
          for (const inside of [false, true]) {
            await page.locator(scroller).evaluate((element) => {
              element.scrollTop = (element.scrollHeight - element.clientHeight) / 2;
            });
            await settled(page);
            if (pointerType === "touch") {
              await finger("pointerdown", from.x, from.y);
              await page.locator('#tray li[data-lifted="true"]').waitFor();
            } else {
              await page.mouse.move(from.x, from.y);
              await page.mouse.down();
            }
            const move = (x: number, y: number) => (pointerType === "touch" ? finger("pointermove", x, y) : page.mouse.move(x, y));
            const scrolled = await scrolledAfterOneFrameDrag(page, scroller, async () => {
              await move(x, area.y + 20);
              if (inside) await move(x, area.y + area.height / 2);
              await move(x, inside ? area.y + area.height - 4 : area.y + 8);
            });
            expect(await page.locator(".k2b-calendar-token").count()).toBe(1);
            if (inside) expect(scrolled).toBeGreaterThan(30);
            else expect(scrolled).toBe(0);
            await page.keyboard.press("Escape");
            if (pointerType === "touch") await finger("pointerup", x, area.y);
            else await page.mouse.up();
          }
        } finally {
          await page.close();
        }
      }, 30_000);

  // #922: Alt (Option) held when the entry is let go copies it; the entry keeps its place while the ghost shows the copy.
  test("the day view copies an entry dragged with Alt, an hour or a day away, and leaves the entry where it is", async () => {
    const page = await open(
      { viewport: { width: 1280, height: 2400 } },
      {
        movable: true,
        events: [
          { id: "trip", title: "Trip", start: "2026-10-09", end: "2026-10-10", allDay: true, colorHex: "#22c55e" },
          { id: "call", title: "Supplier call", start: "2026-10-09T09:00:00+02:00", end: "2026-10-09T10:00:00+02:00", colorHex: "#0ea5e9" },
          { id: "market", title: "Market", start: "2026-10-10T09:00:00+02:00", end: "2026-10-10T10:00:00+02:00", colorHex: "#0ea5e9" },
        ],
      },
    );
    try {
      const fixture = () =>
        page.evaluate(() => ({ moves: (window as unknown as Fixture).moves, copies: (window as unknown as Fixture).copies }));
      const call = page.locator('[data-calendar-body="2026-10-09"] [data-calendar-event]', { hasText: "Supplier call" }).first();
      const hour = await page.locator('[data-calendar-body="2026-10-09"]').evaluate((body) => {
        const lines = body.closest("[data-calendar-group]")!.querySelectorAll<HTMLElement>(".k2b-calendar-days__hour");
        return lines[1]!.getBoundingClientRect().top - lines[0]!.getBoundingClientRect().top;
      });
      const box = (await call.boundingBox())!;
      await page.mouse.move(box.x + 20, box.y + box.height / 2);
      await page.keyboard.down("Alt");
      await page.mouse.down();
      await page.mouse.move(box.x + 20, box.y + box.height / 2 + hour / 2, { steps: 4 });
      await page.mouse.move(box.x + 20, box.y + box.height / 2 + hour, { steps: 4 });
      await page.locator(".k2b-calendar-days[data-copying]").waitFor();
      expect(await page.locator(".k2b-calendar-ghost__title").textContent()).toBe("Copy · Supplier call");
      expect(await call.getAttribute("data-moving")).toBeNull();
      await page.mouse.up();
      await page.keyboard.up("Alt");
      await settled(page);
      expect(await fixture()).toEqual({ moves: [], copies: [["call", "2026-10-09T08:00:00.000Z", "2026-10-09T09:00:00.000Z", false]] });
      expect(await page.locator(".k2b-calendar-days[data-copying]").count()).toBe(0);

      const chip = (await page
        .locator('[data-calendar-keys="2026-10-09"] .k2b-calendar-days__all-day [data-calendar-event]')
        .boundingBox())!;
      const saturday = (await page
        .locator('[data-calendar-group][data-calendar-keys="2026-10-10"] .k2b-calendar-days__all-day')
        .boundingBox())!;
      await page.mouse.move(chip.x + 10, chip.y + chip.height / 2);
      await page.keyboard.down("Alt");
      await page.mouse.down();
      await page.mouse.move(saturday.x + saturday.width / 2, saturday.y + saturday.height / 2, { steps: 8 });
      await page.locator('[data-calendar-keys="2026-10-10"] .k2b-calendar-days__all-day[data-drop]').waitFor();
      await page.mouse.up();
      await page.keyboard.up("Alt");
      expect((await fixture()).copies.at(-1)).toEqual(["trip", "2026-10-09T22:00:00.000Z", "2026-10-10T22:00:00.000Z", true]);
      expect((await fixture()).moves).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  // #6157: the ghost of a dragged entry takes its form by the height it is drawn, by the band's rule: a 45-minute entry is
  // 42 px high in a wide day and 36 px on a phone, so its title and time stand whole in it, beside each other where the
  // band shows them so, and never cut through at its foot (the form by minutes put two lines into 36 px and 42 px). The
  // page inherits the line height of Cloud's pages (1.5, Tailwind's base), with which the two lines took 43.5 px.
  for (const width of [390, 1440])
    test(`at ${width} px the ghost of a dragged 45-minute entry shows its title and its time whole`, async () => {
      // The fixture's "Supplier call" lasts 45 minutes (10:30–11:15).
      const page = await open({ viewport: { width, height: 2400 } }, { movable: true });
      try {
        await page.addStyleTag({ content: "html { line-height: 1.5; }" });
        await settled(page);
        const call = page.locator('[data-calendar-body="2026-10-09"] [data-calendar-event]', { hasText: "Supplier call" });
        const hour = await page.locator('[data-calendar-body="2026-10-09"]').evaluate((body) => {
          const lines = body.closest("[data-calendar-group]")!.querySelectorAll<HTMLElement>(".k2b-calendar-days__hour");
          return lines[1]!.getBoundingClientRect().top - lines[0]!.getBoundingClientRect().top;
        });
        // the band shows its time beside its title (`data-meta="inline"`, on a phone `data-meta-phone`)
        const bandBeside = await call.evaluate((event, phone) => {
          const band = event.closest(".k2b-calendar-band")!;
          return band.getAttribute(phone ? "data-meta-phone" : "data-meta") === "inline";
        }, width < 640);
        const box = (await call.boundingBox())!;
        await page.mouse.move(box.x + 20, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 20, box.y + box.height / 2 + hour / 2, { steps: 4 });
        await page.mouse.move(box.x + 20, box.y + box.height / 2 + hour, { steps: 4 });
        await page.locator(".k2b-calendar-ghost[data-live]").waitFor();
        await settled(page);
        const ghost = await page.locator(".k2b-calendar-ghost[data-live]").evaluate((ghost) => {
          const outer = ghost.getBoundingClientRect();
          const whole = (selector: string) => {
            const part = ghost.querySelector(selector)!.getBoundingClientRect();
            return part.height >= 10 && part.top >= outer.top - 0.5 && part.bottom <= outer.bottom + 0.5;
          };
          const title = ghost.querySelector(".k2b-calendar-ghost__title")!.getBoundingClientRect();
          const time = ghost.querySelector(".k2b-calendar-ghost__time")!.getBoundingClientRect();
          return {
            title: whole(".k2b-calendar-ghost__title"),
            time: whole(".k2b-calendar-ghost__time"),
            beside: time.top < title.bottom - 1,
          };
        });
        await page.mouse.up();
        expect([width, ghost]).toEqual([width, { title: true, time: true, beside: bandBeside }]);
      } finally {
        await page.close();
      }
    }, 30_000);
});
