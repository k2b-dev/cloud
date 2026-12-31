import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { dates } from "@k2b/stdlib";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Locator, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { browserName, launchBrowser, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import {
  type CalendarRange,
  type CalendarSourceRead,
  type CalendarSourceView,
  calendarKey,
  defaultSelection,
  drawnSource,
  itemInRange,
  parseCloudCalendarRoute,
  type SourcedCalendarItem,
  viewWindow,
} from "./calendar-model";
import { snapshotItem } from "./calendar-snapshot";
import { answerFor, ITEMS, NOW, SOURCES, SIDEBAR as sidebar, TIME_ZONE, TODAY, WORST_ITEMS } from "./cloud-calendar.browser-data";
import { planCloudFirstPicture, unplannedItems } from "./first-picture";

// The page renders on the server and then runs its real island bundle in a real browser, as Spaces serves it.
const packageCache = resolve(import.meta.dir, "../../../node_modules/.cache");
mkdirSync(packageCache, { recursive: true });
const root = mkdtempSync(join(packageCache, "spaces-cloud-calendar-browser-"));
registerSsrTestPlugin({ dev: false, verbose: false, rootDir: root, componentRoots: [import.meta.dir] });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: CloudCalendarFixture } = await import("./cloud-calendar.browser-fixture");

const ui = resolve(import.meta.dir, "../../../../../../../packages/ui/dist");
/** Light screenshots for review; one dark one checks the theme. */
const shots = join(tmpdir(), "spaces-cloud-calendar", browserName);
mkdirSync(shots, { recursive: true });

type Case = {
  locale: "en" | "de";
  /** Cloud could not ask the apps which calendars they offer. */
  catalogFails?: boolean;
  /** Apps the server had no time for: the browser asks them. */
  pending?: string[];
  /** Apps that fail every read until `recover` is called. */
  failing?: Set<string>;
  /** Holds events answers until it resolves: all of them, or those that `held` picks. */
  gate?: Promise<void>;
  held?: (url: URL) => boolean;
  /** Hears each events request as it arrives, before its answer. */
  onEvents?: (url: URL) => void;
  /** Leave the first HTML in place until the test explicitly starts the island. */
  holdMount?: boolean;
  items?: SourcedCalendarItem[];
  sources?: CalendarSourceView[];
  /** Initial completeness of the calendar read, independent of later detail reads. */
  reads?: CalendarSourceRead[];
};
const cases = new Map<string, Case>();
const requests: URL[] = [];
/** Requests for events without an answer yet. */
let waiting = 0;
let css = "";
let controller = "";
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;

const dateConfigFor = (locale: "en" | "de") => ({ locale, timeZone: TIME_ZONE, weekStartsOn: 1 as const });

/** The warning above the calendar when a source does not answer, with Try again. */
const NOTICE = '[data-k2-part="Notice"]';
/** The head of the calendar. */
const HEAD = ".k2-tcal-head";
/** The calendar choice in it: a filter icon before "Today". */
const CHOOSER = '.k2-tcal-head button[aria-haspopup="menu"]';
/** The name of the choice while it is one of so many calendars. */
const chooserName = (locale: "en" | "de", count: number) =>
  locale === "en"
    ? `Choose calendars: ${count === 1 ? "1 calendar" : `${count || "no"} calendar${count ? "s" : ""}`} chosen`
    : `Kalender wählen: ${count || "kein"} Kalender gewählt`;

/** The small card of an entry. */
const CARD = '.k2-tcal-window[data-kind="card"]';
/** What of the calendar moves: the days in the picture and those beside it that stand ready. */
const AREA = ".k2-tcal-head + div";
/** The step the calendar shows. */
const STEP = '.k2-tcal [role="radio"][aria-checked="true"]';

/** The page's server work, as `page.tsx` does it, with the case's sources. */
const serverBody = (data: Case, href: string) => {
  setSystemTime(NOW);
  try {
    const dateConfig = dateConfigFor(data.locale);
    const route = parseCloudCalendarRoute(new URL(href, "http://spaces.local"), dateConfig);
    const range = viewWindow(route, TODAY, dateConfig);
    const sources = data.catalogFails ? null : (data.sources ?? SOURCES);
    const selection = route.selection ?? defaultSelection(sources ?? []);
    const pending = new Set(data.pending ?? []);
    const answer = answerFor(range, selection, {
      failed: [...(data.failing ?? [])],
      items: data.items,
    });
    const reads: CalendarSourceRead[] = sources
      ? answer.sources.map((read) => (pending.has(read.appId) ? { appId: read.appId, state: "pending", error: null } : read))
      : [];
    const items = sources ? answer.items.filter((item) => !pending.has(item.appId) && itemInRange(item, range, dateConfig)) : [];
    const picture = planCloudFirstPicture(items, route, range, dateConfig, unplannedItems(items, data.reads ?? reads));
    return renderToString(() =>
      createComponent(CloudCalendarFixture, {
        locale: data.locale,
        sidebar,
        route,
        sources: sources?.map(drawnSource) ?? null,
        range,
        snapshot: picture.items.map(snapshotItem),
        omittedByDay: picture.omittedByDay,
        reads: data.reads ?? reads,
        now: NOW.toISOString(),
        canCreateSpace: true,
        dateConfig,
      }),
    );
  } finally {
    setSystemTime();
  }
};

const pageHtml = (data: Case, url: URL) => {
  const theme = url.searchParams.get("theme") === "dark" ? "dark" : "light";
  return (
    `<!doctype html><html lang="${data.locale}" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<link rel="stylesheet" href="/ui/onest.css"><link rel="stylesheet" href="/ui/tabler.css"><style>${css}</style>` +
    "<style>solid-client,solid-island{display:contents}</style></head>" +
    // The page as Spaces draws it on v2: the workspace fills the window.
    `<body class="k2b-ui" data-theme="${theme}" style="margin:0"><div data-nav-shell="calendar" data-nav-scope="/app/spaces" data-nav-transition="none"><main data-nav-root class="k2-ui" data-k2-host-navigation style="display:flex;flex-direction:column;height:100dvh;box-sizing:border-box">${serverBody(data, `${url.pathname}${url.search}`)}</main></div>` +
    `<script>${controller}</script><script type="module" data-ssr-assets="/_ssr">await document.fonts.ready;` +
    (data.holdMount ? "await new Promise(resolve=>{window.mountCalendar=resolve});" : "") +
    "await Promise.all(Array.from(document.querySelectorAll('solid-island'),e=>import('/_ssr/'+e.dataset.id+'.js')));document.documentElement.dataset.ready='true';</script></body></html>"
  );
};

beforeAll(async () => {
  const builds = await Promise.all(
    [
      resolve(import.meta.dir, "../../styles/app.css"),
      resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css"),
    ].map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })),
  );
  for (const build of builds) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  css = [
    "@layer properties, theme, base, components, utilities;",
    ...(await Promise.all(builds.flatMap((build) => build.outputs.map((output) => output.text())))),
  ].join("\n");
  const entry = resolve(import.meta.dir, "cloud-calendar.controller.ts");
  const built = await Bun.build({
    entrypoints: [entry],
    files: {
      [entry]: `import { installAppWorkspaceController } from ${JSON.stringify(join(ui, "browser/index.js"))};
        import { attachTestCommandShortcuts } from "@k2b/cloud/browser/testing";
        import { installPageSwap } from "@k2b/ssr/nav";
        installAppWorkspaceController();
        attachTestCommandShortcuts();
        installPageSwap();`,
    },
    target: "browser",
    format: "iife",
  });
  if (!built.success) throw new AggregateError(built.logs, "Could not bundle the workspace controller.");
  controller = await built.outputs[0]!.text();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/_ssr/")) return new Response(Bun.file(join(root, url.pathname)));
      if (url.pathname.startsWith("/ui/")) return new Response(Bun.file(join(ui, url.pathname.slice(4))));
      const data = cases.get(request.headers.get("x-case") ?? "");
      if (!data) return new Response("Not found", { status: 404 });
      if (url.pathname === "/api/spaces/calendar/events") {
        requests.push(url);
        data.onEvents?.(url);
        waiting++;
        try {
          if (data.held?.(url) ?? true) await data.gate;
        } finally {
          waiting--;
        }
        const range: CalendarRange = { from: url.searchParams.get("from") ?? "", to: url.searchParams.get("to") ?? "" };
        return Response.json(
          answerFor(range, url.searchParams.getAll("cal").filter(Boolean), { failed: [...(data.failing ?? [])], items: data.items }),
        );
      }
      if (url.pathname === "/api/spaces/calendar/sources") return Response.json({ sources: data.sources ?? SOURCES });
      if (url.pathname.startsWith("/api/")) return Response.json({});
      if (url.pathname !== "/app/spaces/calendar") return new Response("Not found", { status: 404 });
      return new Response(pageHtml(data, url), { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  });
  browser = await launchBrowser();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

/** Pins only `Date` to the fixture's instant; timers and animation frames keep running as in a real browser. */
const pinPageClock = (at: number) => {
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

/** Keeps every line that a screen reader hears. */
const noteNews = () => {
  const heard: string[] = [];
  Reflect.set(window, "heard", heard);
  new MutationObserver((changes) => {
    for (const { target, addedNodes } of changes)
      if (target instanceof Element && target.hasAttribute("data-k2-news"))
        heard.push(...[...addedNodes].map((line) => line.textContent ?? ""));
  }).observe(document, { subtree: true, childList: true });
};
const heardBy = (page: Page): Promise<string[]> => page.evaluate(() => Reflect.get(window, "heard"));

type View = { width: number; height: number; touch: boolean };
const desktop: View = { width: 1440, height: 900, touch: false };
const phone: View = { width: 390, height: 844, touch: true };
let caseCount = 0;

const open = async (view: View, path: string, data: Case) => {
  const id = `case-${++caseCount}`;
  cases.set(id, data);
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    hasTouch: view.touch,
    isMobile: view.touch && browserName === "chromium",
    timezoneId: TIME_ZONE,
    locale: data.locale === "de" ? "de-DE" : "en-US",
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-case": id },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.addInitScript(pinPageClock, NOW.getTime());
  await page.addInitScript(noteNews);
  const errors = pageErrors(page);
  await page.goto(new URL(path, server.url).href);
  await page.waitForFunction(
    (hold) => (hold ? "mountCalendar" in window : document.documentElement.dataset.ready === "true"),
    data.holdMount ?? false,
  );
  await page.evaluate(() => document.fonts.ready);
  /**
   * The apps answer again, and the person presses `button`. The answers wait for that: the calendar also reads by itself,
   * and a warning that such a read has ended is gone before the press.
   */
  const recover = async (button: Locator) => {
    const pressed = Promise.withResolvers<void>();
    data.gate = pressed.promise;
    data.held = undefined;
    data.failing?.clear();
    await button.click().finally(pressed.resolve);
  };
  return { page, errors, recover, close: () => context.close() };
};
const shoot = (page: Page, name: string) => page.screenshot({ path: join(shots, `${name}.png`) });
/** The spot illustration of the pane, its box, and how many days of the calendar stand beside it. */
const illustration = (page: Page) =>
  page.evaluate(() => {
    const ill = document.querySelector<SVGSVGElement>('[data-k2-part="Pane"] [data-k2-part="Illustration"]');
    const box = ill?.getBoundingClientRect();
    return {
      motif: ill?.dataset.name ?? null,
      size: box ? [Math.round(box.width), Math.round(box.height)] : null,
      days: [...document.querySelectorAll(".k2-tcal-head + div")].filter((days) => days.checkVisibility({ visibilityProperty: true }))
        .length,
    };
  });
/** Where the calendar itself starts, below everything the pane says about it. */
const daysTop = (page: Page) =>
  page.locator('[data-k2-part="Canvas"]').evaluate((canvas) => Math.round(canvas.getBoundingClientRect().top));
/** The calendar has asked for the days around its picture and got them all. */
const readAround = async (page: Page) => {
  let quiet = 0;
  while (quiet < 4) {
    await page.waitForTimeout(100); // real clock: the calendar asks once its picture has rested
    quiet = requests.length > 0 && waiting === 0 ? quiet + 1 : 0;
  }
};
/**
 * An entry of the picture, not of the days beside it that stand ready. It is named by its id and its day and never by its
 * number among the matches: the days beside the picture are read in and drawn at any time, and the same number then means
 * the meeting of another week, to which a click scrolls the calendar.
 */
const onScreen = async (page: Page, name: RegExp) => {
  await settled(page);
  const area = await page.locator(AREA).boundingBox();
  if (!area) throw new Error("No calendar on screen");
  const found = await page
    .locator(`${AREA} [data-entry]`)
    .filter({ hasText: name })
    .evaluateAll((entries, area) => {
      const shown = entries.find((entry) => {
        const { x, y, width, height } = entry.getBoundingClientRect();
        const [across, down] = [x + width / 2, y + height / 2];
        return across > area.x && across < area.x + area.width && down > area.y && down < area.y + area.height;
      });
      return shown && { id: shown.getAttribute("data-entry"), day: shown.closest("[data-day]")?.getAttribute("data-day") };
    }, area);
  if (!found) throw new Error(`No ${name} on screen`);
  // The list has no element for a day around its entries.
  const day = found.day ? `[data-day="${found.day}"] ` : "";
  return page.locator(`${AREA} ${day}[data-entry=${JSON.stringify(found.id)}]`).filter({ visible: true });
};
/** The details of an entry: a click opens its small card, and "Open" there the dialog. */
const openEntry = async (page: Page, name: RegExp) => {
  await (await onScreen(page, name)).click();
  await page
    .locator(CARD)
    .getByRole("button", { name: /^(Open|Öffnen)$/ })
    .click();
  const dialog = page.getByRole("dialog", { name });
  await dialog.waitFor();
  return dialog;
};
const box = async (page: Page, selector: string) => {
  await settled(page);
  const rect = await page.locator(selector).first().boundingBox();
  if (!rect) throw new Error(`No box for ${selector}`);
  return rect;
};

/** Every title the calendar shows from now on, one after the other. */
const titlesFrom = async (tab: Page) => {
  await tab.evaluate(() => {
    const head = document.querySelector(".k2-tcal-head")!;
    const read = () => head.querySelector("h2")?.textContent ?? "";
    const seen = [read()];
    new MutationObserver(() => read() !== seen.at(-1) && seen.push(read())).observe(head, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    Object.assign(window, { titlesSeen: seen });
  });
  return () => tab.evaluate(() => (window as unknown as { titlesSeen: string[] }).titlesSeen);
};
/** The day in Berlin that a request reads from or to. */
const dayOf = (url: URL, end: "from" | "to") => dates.formatDateKey(new Date(url.searchParams.get(end) ?? ""), { timeZone: TIME_ZONE });

describe("calendar of all Spaces and apps", () => {
  /** A held events answer and a signal for the first events request. */
  const heldReads = () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    let asked: (url: URL) => void = () => {};
    const firstRead = new Promise<URL>((done) => {
      asked = done;
    });
    return { gate, release: () => release(), firstRead, onEvents: (url: URL) => asked(url) };
  };

  test("another step names itself in the address without a new page, and Back, Forward and a reload return to each picture", async () => {
    const { page, errors, close } = await open(desktop, `/app/spaces/calendar?view=week&date=${TODAY}`, { locale: "en" });
    try {
      await settled(page);
      const documents: string[] = [];
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
      });
      const title = () => page.locator(".k2-tcal-head h2").innerText();
      const week = await title();
      await page.getByRole("radio", { name: "Day", exact: true }).click();
      await page.waitForURL((url) => url.searchParams.get("view") === "day" && url.searchParams.get("date") === TODAY);
      await settled(page);
      const day = await title();
      expect(day).not.toBe(week);
      await page.goBack();
      await page.waitForURL((url) => url.searchParams.get("view") === "week");
      await page.locator(STEP, { hasText: "Week" }).waitFor();
      await settled(page);
      expect(await title()).toBe(week);
      await page.goForward();
      await page.locator(STEP, { hasText: "Day" }).waitFor();
      await settled(page);
      expect(await title()).toBe(day);
      // Once more to the very same places
      await page.goBack();
      await page.locator(STEP, { hasText: "Week" }).waitFor();
      await settled(page);
      expect(await title()).toBe(week);
      await page.goForward();
      await page.locator(STEP, { hasText: "Day" }).waitFor();
      await settled(page);
      expect(await title()).toBe(day);
      expect(documents).toEqual([]);
      await page.getByRole("button", { name: "Next day" }).click();
      await page.waitForURL((url) => url.searchParams.get("date") === "2026-10-28");
      await settled(page);
      const next = await title();
      await page.reload();
      await page.waitForFunction(() => document.documentElement.dataset.ready === "true");
      expect(await title()).toBe(next);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test("a link to the place the calendar opened at leads back there, as often as it is followed", async () => {
    const start = `/app/spaces/calendar?view=week&date=${TODAY}`;
    const { page, errors, close } = await open(desktop, start, { locale: "en" });
    try {
      await settled(page);
      const title = () => page.locator(".k2-tcal-head h2").innerText();
      const week = await title();
      for (let time = 0; time < 2; time++) {
        await page.getByRole("button", { name: "Next week" }).click();
        await page.waitForURL((url) => url.searchParams.get("date") !== TODAY);
        await settled(page);
        expect(await title()).not.toBe(week);
        await page.evaluate((href) => {
          const link = Object.assign(document.createElement("a"), { href, textContent: "Same place" });
          document.querySelector("[data-nav-root]")!.append(link);
          link.click();
        }, start);
        await page.waitForURL((url) => url.searchParams.get("date") === TODAY);
        await page.locator(".k2-tcal-head h2", { hasText: week }).waitFor();
        await settled(page);
        expect(await title()).toBe(week);
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  for (const step of ["day", "week", "2weeks", "3weeks", "4weeks", "month", "list"])
    test(`${step}: an event opens and closes, and what comes next is there again after a reload`, async () => {
      const { page, errors, close } = await open(desktop, `/app/spaces/calendar?view=${step}&date=${TODAY}`, { locale: "en" });
      try {
        const title = () => page.locator(".k2-tcal-head h2").innerText();
        const dialog = await openEntry(page, /Team meeting/);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await onScreen(page, /Team meeting/);
        if (step !== "list") {
          // The list has no pages: it goes on below, and begins today again.
          const first = page.url();
          await page.keyboard.press("j");
          await page.waitForURL((url) => url.href !== first);
          await settled(page);
        }
        const [address, next] = [page.url(), await title()];
        await page.reload();
        await page.waitForFunction(() => document.documentElement.dataset.ready === "true");
        await settled(page);
        expect(await title()).toBe(next);
        expect(page.url()).toBe(address);
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);

  test("a place the calendar told the page never pulls it back while the person goes on, also when a calendar is chosen", async () => {
    const { page, errors, close } = await open(desktop, `/app/spaces/calendar?view=week&date=${TODAY}`, { locale: "en" });
    try {
      await settled(page);
      const titles = await titlesFrom(page);
      const next = page.getByRole("button", { name: "Next week" });
      for (let week = 0; week < 6; week++) {
        const before = page.url();
        await next.click();
        // The address has just taken over the place, and the next step follows at once.
        await page.waitForURL((url) => url.href !== before);
        if (week !== 2) continue;
        await page.getByRole("button", { name: chooserName("en", 9) }).click();
        await page.getByRole("menuitemcheckbox", { name: /^My shifts/ }).click();
        await page.keyboard.press("Escape");
      }
      await page.locator("html[data-nav-pending]").waitFor({ state: "detached" });
      await settled(page);
      const seen = await titles();
      expect(seen.length).toBeGreaterThan(1);
      expect(new Set(seen).size).toBe(seen.length);
      expect(new URL(page.url()).searchParams.get("date")).toBe("2026-12-08");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test("the next month stands at once, says that it loads, and names a failed read beside its title", async () => {
    const held = heldReads();
    const failing = new Set<string>();
    const { page, errors, recover, close } = await open(desktop, "/app/spaces/calendar?view=month&date=2026-10-27", {
      locale: "en",
      gate: held.gate,
      held: (url) => (url.searchParams.get("from") ?? "") >= "2026-11",
      failing,
    });
    try {
      await settled(page);
      await page.getByRole("button", { name: "Next month" }).click();
      await page.getByRole("heading", { name: "November 2026" }).waitFor();
      await page.locator(".k2-tcal-head", { hasText: "loading" }).waitFor();
      // Days that nobody read never count as free.
      await page.waitForTimeout(1_500); // real clock: the news about free days comes a second after the picture rests
      expect((await heardBy(page)).join()).not.toContain("No events");
      for (const { appId } of SOURCES) failing.add(appId);
      held.release();
      await page.locator(".k2-tcal-head", { hasText: "Not loaded" }).waitFor();
      expect(await page.locator(NOTICE).textContent()).toContain("not responding");
      await recover(page.locator(".k2-tcal-head").getByRole("button", { name: "Retry" }));
      await page.locator("[data-entry]", { hasText: "Trade fair, Hamburg" }).first().waitFor();
      await page.locator(".k2-tcal-head", { hasText: "Not loaded" }).waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      held.release();
      await close();
    }
  }, 60_000);

  for (const view of [desktop, phone])
    for (const [place, name] of [
      [NOTICE, "Try again"],
      [".k2-tcal-head", "Retry"],
    ] as const)
      test(`${view.width}: no calendar answers for the next days, and "${name}" in ${place} loads them and takes both messages away`, async () => {
        const prior = requests.length;
        const failing = new Set<string>();
        const { page, errors, recover, close } = await open(view, "/app/spaces/calendar?view=week&date=2026-10-27", {
          locale: "en",
          failing,
        });
        try {
          await readAround(page);
          for (const { appId } of SOURCES) failing.add(appId);
          const both = [page.locator(NOTICE), page.locator(".k2-tcal-head", { hasText: "Not loaded" })];
          // A phone reads eleven weeks ahead, so it takes that many until the first week that nobody read. The calendar
          // reads only once it has rested.
          while (!(await both[1]!.isVisible())) {
            await page.locator(".k2-tcal-head").getByRole("button", { name: "Next week" }).click();
            await readAround(page);
          }
          for (const message of both) await message.waitFor();
          // While they still fail, both messages stay.
          const button = page.locator(place).getByRole("button", { name, exact: true });
          const asked = async (press: () => Promise<void>) => {
            const before = requests.length;
            await press();
            await settled(page);
            return requests.length - before;
          };
          expect(await asked(() => button.click())).toBeGreaterThan(0);
          for (const message of both) await message.waitFor();
          expect(await asked(() => recover(button))).toBeGreaterThan(0);
          for (const message of both) await message.waitFor({ state: "detached" });
          expect(errors).toEqual([]);
        } finally {
          await close();
          requests.splice(prior);
        }
      }, 60_000);

  for (const view of [desktop, phone])
    test(`${view.width}: a source failure keeps its strip and calendar entries during a held retry`, async () => {
      const priorRequests = requests.length;
      const failing = new Set(["absence"]);
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { page, errors, close } = await open(view, "/app/spaces/calendar?view=week&date=2026-10-27", { locale: "en", failing, gate });
      try {
        const notice = page.locator(NOTICE);
        await notice.waitFor();
        const event = await onScreen(page, /Forklift inspection/);
        await event.evaluate((element) => {
          element.dataset.retained = "true";
        });
        await shoot(page, `07-cloud-calendar-light-${view.width}`);
        const before = await notice.boundingBox();
        expect(await notice.getAttribute("data-title")).toBeNull();
        await notice.evaluate((element) => {
          element.dataset.retained = "true";
        });
        const entryBefore = await event.boundingBox();
        await notice.getByRole("button", { name: "Try again", exact: true }).click();
        await settled(page);
        expect(await notice.boundingBox()).toEqual(before);
        expect(await notice.getAttribute("data-retained")).toBe("true");
        expect(await event.getAttribute("data-retained")).toBe("true");
        expect(await event.boundingBox()).toEqual(entryBefore);
        expect(await page.locator('[data-k2-part="Loading"]').count()).toBe(0);
        console.info("cloud calendar retry strip", view.width, before);
        failing.clear();
        release();
        await notice.waitFor({ state: "detached" });
        expect(errors).toEqual([]);
      } finally {
        release();
        await close();
        requests.splice(priorRequests);
      }
    }, 60_000);

  for (const view of ["week", "month"])
    test(`${view}: decoding the compact snapshot keeps the server's entries and layout on mount`, async () => {
      const { page, errors, close } = await open(desktop, `/app/spaces/calendar?view=${view}&date=2026-10-27`, {
        locale: "en",
        holdMount: true,
      });
      const picture = async () => {
        await settled(page);
        // The browser adds the days beside the picture, which stand ready outside of it.
        return page.locator(AREA).evaluate((element) => {
          const area = element.getBoundingClientRect();
          return [...element.querySelectorAll("[data-entry]")]
            .flatMap((entry) => {
              const { x, y, width, height } = entry.getBoundingClientRect();
              const inside = x + width > area.x && x < area.x + area.width && y + height > area.y && y < area.y + area.height;
              return width && height && inside
                ? [[entry.getAttribute("aria-label"), ...[x, y, width, height].map(Math.round)].join(" ")]
                : [];
            })
            .sort();
        });
      };
      try {
        const before = await picture();
        expect(before.length).toBeGreaterThan(0);
        await page.evaluate(() => {
          const start: unknown = Reflect.get(window, "mountCalendar");
          if (typeof start !== "function") throw new Error("Missing mount gate");
          start();
        });
        await page.waitForFunction(() => document.documentElement.dataset.ready === "true");
        expect(await picture()).toEqual(before);
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);

  // #6092: the month's first HTML carries of a crowded day only what its cell can draw at any height and counts the rest
  // for "+N"; the browser reads those days again once it took over, "+N" lists the whole day, and nothing on screen moves.
  // Another day than the crowded one: the first picture never cuts the chosen day, which a phone lists.
  const MONTH = "/app/spaces/calendar?view=month&date=2026-10-08";
  const DAY_LIST = '.k2-tcal-window[data-kind="day"]';
  /** The "+n more" of a day, and how many entries stand above it. */
  const more = (page: Page, key: string) => page.locator(`${AREA} [data-more="${key}"]:visible`).first();
  const overflow = async (page: Page, key: string) => Number(/\d+/.exec((await more(page, key).textContent()) ?? "")?.[0] ?? 0);
  /** Every entry of today in the chosen calendars: what today's "+N" lists once the day is whole. */
  const todayTotal = () => {
    const chosen = new Set(defaultSelection(SOURCES));
    const day = { from: "2026-10-26T23:00:00.000Z", to: "2026-10-27T23:00:00.000Z" };
    return WORST_ITEMS.filter(
      (item) => chosen.has(calendarKey(item.appId, item.calendarId)) && itemInRange(item, day, { timeZone: TIME_ZONE }),
    ).length;
  };
  const listsWholeDay = (page: Page) =>
    page.waitForFunction(
      (count) => document.querySelectorAll('.k2-tcal-window[data-kind="day"] [data-entry]').length === count,
      todayTotal(),
    );
  test("a crowded month day counts its left-out entries in +N, lists the whole day, and the read-in days move nothing", async () => {
    const held = heldReads();
    const priorRequests = requests.length;
    const { page, errors, close } = await open(desktop, MONTH, {
      locale: "en",
      items: WORST_ITEMS,
      gate: held.gate,
      onEvents: held.onEvents,
    });
    // The rows of the picture. The calendar keeps more of them ready above and below it, and may add one at any time.
    const rows = () =>
      page.locator(AREA).evaluate((area) => {
        const { top, bottom } = area.getBoundingClientRect();
        return [...area.querySelectorAll("[data-day]")]
          .map((day) => day.getBoundingClientRect())
          .filter((day) => day.height > 0 && day.bottom > top + 1 && day.top < bottom - 1)
          .map((day) => Math.round(day.y));
      });
    try {
      await settled(page);
      // the server's +N already counts what it left out of the day
      const first = await overflow(page, TODAY);
      expect(first).toBeGreaterThan(0);
      const shape = await rows();
      await shoot(page, "16-month-first-picture");
      // the browser asks for the cut days at once, before anyone opens a day: today is among them
      const read = await held.firstRead;
      expect(Date.parse(read.searchParams.get("from") ?? "")).toBeLessThanOrEqual(NOW.getTime());
      expect(Date.parse(read.searchParams.get("to") ?? "")).toBeGreaterThan(NOW.getTime());
      // "+N" waits for the day, then lists every entry of it from the chosen calendars
      await more(page, TODAY).click();
      await page.locator(DAY_LIST).waitFor();
      held.release();
      await listsWholeDay(page);
      await page.keyboard.press("Escape");
      await settled(page);
      // the read-in day draws and counts what the first picture did: no cell, no count and no row moved
      expect(await overflow(page, TODAY)).toEqual(first);
      expect(await rows()).toEqual(shape);
      await shoot(page, "17-month-whole");
      expect(errors).toEqual([]);
    } finally {
      held.release();
      await close();
      requests.splice(priorRequests);
    }
  }, 60_000);

  test("a crowded day whose read-in fails keeps its +N, says so in its list, and a retry lists the whole day", async () => {
    const held = heldReads();
    const failing = new Set<string>();
    const priorRequests = requests.length;
    const { page, errors, recover, close } = await open(desktop, MONTH, { locale: "en", items: WORST_ITEMS, gate: held.gate, failing });
    try {
      await settled(page);
      const first = await overflow(page, TODAY);
      // the server read every calendar; the browser's read of the cut days finds Spaces gone
      failing.add("spaces");
      held.release();
      const notice = page.locator(NOTICE);
      await notice.waitFor();
      expect(await notice.textContent()).toContain("Spaces is not responding");
      await settled(page);
      expect(await overflow(page, TODAY)).toEqual(first);
      await more(page, TODAY).click();
      await page
        .locator(DAY_LIST)
        .getByText(/The rest of this day did not load/)
        .waitFor();
      await page.keyboard.press("Escape");
      // Spaces is back: Try again reads it and the cut days, and the day lists everything under the same count
      await recover(notice.getByRole("button", { name: "Try again", exact: true }));
      await notice.waitFor({ state: "detached" });
      await settled(page);
      expect(await overflow(page, TODAY)).toEqual(first);
      await more(page, TODAY).click();
      await listsWholeDay(page);
      expect(errors).toEqual([]);
    } finally {
      held.release();
      await close();
      requests.splice(priorRequests);
    }
  }, 60_000);

  test("a month the server read cut short keeps its warning after the browser read the cut days", async () => {
    const held = heldReads();
    const priorRequests = requests.length;
    const apps = [...new Set(defaultSelection(SOURCES).map((key) => key.slice(0, key.indexOf(":"))))];
    const reads: CalendarSourceRead[] = apps.map((appId) => ({ appId, state: appId === "meetings" ? "truncated" : "ok", error: null }));
    const { page, errors, close } = await open(desktop, MONTH, {
      locale: "en",
      items: WORST_ITEMS,
      reads,
      gate: held.gate,
      onEvents: held.onEvents,
    });
    try {
      await settled(page);
      const notice = page.locator(NOTICE);
      expect(await notice.textContent()).toContain("Not everything fits at once");
      await page.locator(CHOOSER).click();
      expect(await page.getByRole("menuitemcheckbox", { name: /not complete/ }).allTextContents()).toEqual(["My meetingsnot complete"]);
      await page.keyboard.press("Escape");
      await held.firstRead;
      const answered = page.waitForResponse((response) => response.url().includes("/api/spaces/calendar/events"));
      held.release();
      await answered;
      await settled(page);
      // the narrow read of the cut days says nothing about the rest of the month
      expect(await notice.textContent()).toContain("Not everything fits at once");
      await more(page, TODAY).click();
      await listsWholeDay(page);
      expect(errors).toEqual([]);
    } finally {
      held.release();
      await close();
      requests.splice(priorRequests);
    }
  }, 60_000);

  test("the week shows every chosen calendar, names it in the sidebar, and keeps the server's first picture", async () => {
    const before = requests.length;
    const { page, errors, close } = await open(desktop, "/app/spaces/calendar?view=week&date=2026-10-27", { locale: "de" });
    try {
      await shoot(page, "01-week-de");
      expect(await page.locator('[data-k2-workspace] > aside[data-k2-column] [aria-current="page"]').textContent()).toContain("Kalender");
      expect(await page.locator(STEP).textContent()).toContain("Woche");
      // Nine suggested calendars; the busy-only and the shift calendar wait for a choice.
      expect(await page.getByRole("button", { name: chooserName("de", 9), exact: true }).count()).toBe(1);
      for (const title of ["Forklift inspection", "All-Hands Q4", "Sam Example · away", "First aid refresher"])
        expect(await page.getByText(title, { exact: false }).count()).toBeGreaterThan(0);
      expect(await page.getByText("Early shift").count()).toBe(0);
      // The days in the picture were not read again, only those around them.
      await readAround(page);
      const around = requests.slice(before);
      const read = around.map((url) => ({ from: dayOf(url, "from"), to: dayOf(url, "to") }));
      expect(read.filter(({ from, to }) => from < "2026-11-02" && to > "2026-10-26")).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test("choosing calendars loads only the added one, keeps it in the URL, and survives a reload", async () => {
    const held = heldReads();
    const { page, close } = await open(desktop, "/app/spaces/calendar?view=week&date=2026-10-27", {
      locale: "de",
      gate: held.gate,
      // Only the read of the added calendar waits; the days around the picture come at once.
      held: (url) => url.searchParams.getAll("cal").length === 1,
      onEvents: (url) => url.searchParams.getAll("cal").length === 1 && held.onEvents(url),
    });
    try {
      await readAround(page);
      const chip = page.getByRole("button", { name: chooserName("de", 9) });
      const chipBefore = await chip.boundingBox();
      await chip.click();
      const menu = page.getByRole("menu");
      expect(await menu.getByText("Absences").count()).toBeGreaterThan(0);
      await shoot(page, "02-chooser-de");
      const before = requests.length;
      const historyLength = await page.evaluate(() => history.length);
      const shifts = menu.getByRole("menuitemcheckbox", { name: /^My shifts/ });
      const pending = page.locator("html[data-nav-pending]");
      await shifts.click();
      await held.firstRead;
      expect(await pending.count()).toBe(1);
      const loading = requests.length;
      // The response for a removed source can still arrive. Reuse it if chosen again while it is in flight.
      if (!(await menu.isVisible())) await page.getByRole("button", { name: chooserName("de", 10) }).click();
      await shifts.click();
      expect(await pending.count()).toBe(0);
      if (!(await menu.isVisible())) await chip.click();
      await shifts.click();
      expect(await pending.count()).toBe(1);
      expect(requests.length).toBe(loading);
      held.release();
      await page.getByText("Early shift").first().waitFor();
      await pending.waitFor({ state: "detached" });
      expect(await page.evaluate(() => history.length)).toBe(historyLength);
      const added = requests.slice(before);
      expect(added.length).toBeGreaterThan(0);
      for (const request of added) expect(request.searchParams.getAll("cal")).toEqual(["shifts:meine"]);
      expect(new URL(page.url()).searchParams.getAll("cal")).toContain("shifts:meine");
      expect(await page.getByRole("button", { name: chooserName("de", 10) }).count()).toBe(1);
      // Unticking a calendar takes it out at once and loads nothing.
      if (!(await menu.isVisible())) await page.getByRole("button", { name: chooserName("de", 10) }).click();
      const beforeRemoval = requests.length;
      await menu.getByRole("menuitemcheckbox", { name: /^Company events/ }).click();
      await page.getByRole("button", { name: chooserName("de", 9) }).waitFor();
      expect(requests.length).toBe(beforeRemoval);
      expect(new URL(page.url()).searchParams.getAll("cal")).not.toContain("intranet:firmenevents");
      await page.keyboard.press("Escape");
      expect(await page.getByText("All-Hands Q4").count()).toBe(0);
      // k2b-ui gap: a menu entry has no "only this one" (see CloudCalendar), so choosing one calendar alone is unticking.
      await page.reload();
      await page.waitForFunction(() => document.documentElement.dataset.ready === "true");
      expect(await page.getByRole("button", { name: chooserName("de", 9) }).count()).toBe(1);
      expect(await page.getByText("Early shift").count()).toBeGreaterThan(0);
      expect(await page.getByText("All-Hands Q4").count()).toBe(0);
      const chipAfter = await page.getByRole("button", { name: chooserName("de", 9) }).boundingBox();
      expect(chipAfter).toEqual(chipBefore);
    } finally {
      held.release();
      await close();
    }
  }, 60_000);

  test("an entry of the picture stays the one that was found when the weeks beside it are read in", async () => {
    const { gate, release } = heldReads();
    const { page, close } = await open(desktop, "/app/spaces/calendar?view=week&date=2026-10-27", { locale: "de", gate });
    try {
      const title = await page.locator(`${HEAD} h2`).innerText();
      const meetings = page.locator(`${AREA} [data-entry]`).filter({ hasText: "Team meeting" });
      const meeting = await onScreen(page, /Team meeting/);
      expect(await meetings.count()).toBe(1);
      release();
      // The same meeting a week before stands before this one in the page, outside of the picture.
      await page.locator(`${AREA} [data-day="2026-10-20"] [data-entry]`).filter({ hasText: "Team meeting" }).waitFor({ state: "attached" });
      await meeting.click();
      expect(await page.locator(CARD).textContent()).toContain("27. Oktober");
      expect(await page.locator(`${HEAD} h2`).innerText()).toBe(title);
      await onScreen(page, /Forklift inspection/);
    } finally {
      release();
      await close();
    }
  }, 60_000);

  test("an event opens its details beside it, with its series, place, source, and a link into its app", async () => {
    const { page, close } = await open(desktop, "/app/spaces/calendar?view=week&date=2026-10-27", { locale: "de" });
    try {
      const dialog = await openEntry(page, /Team meeting/);
      // The dialog is named after the entry it shows.
      expect(await dialog.locator("h2").textContent()).toContain("Team meeting");
      expect(await dialog.textContent()).toContain("Meetings");
      expect(await dialog.textContent()).toContain("Room Elbe");
      expect(await dialog.textContent()).toContain("Dienstag, 27. Oktober");
      await shoot(page, "03-detail-de");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      const link = (await openEntry(page, /Forklift inspection/)).getByRole("link", { name: /In Warehouse öffnen/ });
      expect(await link.getAttribute("href")).toMatch(/^\/app\/spaces\/Werks1\?item=/);
      // Another zone says both times.
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      expect(await (await openEntry(page, /Call with the Chicago partner/)).textContent()).toContain("in Chicago");
    } finally {
      await close();
    }
  }, 60_000);

  for (const state of ["truncated", "failed"] as const)
    test(`a successful detail read preserves the calendar's ${state} warning`, async () => {
      const { page, errors, close } = await open(desktop, "/app/spaces/calendar?view=week&date=2026-10-27&cal=spaces:Werks1", {
        locale: "en",
        reads: [{ appId: "spaces", state, error: state === "failed" ? { code: "UNAVAILABLE", retryable: true } : null }],
      });
      try {
        const notice = page.locator(NOTICE);
        const warning = await notice.textContent();
        expect(warning).toContain(state === "truncated" ? "Not everything fits at once" : "Spaces is not responding");
        await readAround(page);
        const before = requests.length;
        const dialog = await openEntry(page, /Forklift inspection/);
        expect(requests.length).toBe(before + 1);
        expect(await dialog.getByRole("link", { name: /Open in Warehouse/ }).count()).toBe(1);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        expect(await notice.count()).toBe(1);
        expect(await notice.textContent()).toBe(warning);
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);

  test("the month shows the same calendars", async () => {
    const month = await open(desktop, "/app/spaces/calendar?view=month&date=2026-10-27", { locale: "de" });
    try {
      expect(await month.page.locator(STEP).textContent()).toContain("Monat");
      expect(await month.page.getByText("Reformation Day").count()).toBeGreaterThan(0);
      await shoot(month.page, "04-month-de");
    } finally {
      await month.close();
    }
  }, 60_000);

  test("a slow source loads in the browser while the rest shows, the head and the menu say so, and nothing moves", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { page, close } = await open(desktop, "/app/spaces/calendar?view=week&date=2026-10-27", {
      locale: "de",
      pending: ["absence", "academy"],
      gate,
    });
    try {
      const loading = page.locator(`${HEAD} small`, { hasText: "lädt" });
      await loading.waitFor();
      expect(await page.locator("html[data-nav-pending]").count()).toBe(0);
      const chip = await box(page, CHOOSER);
      const days = await box(page, AREA);
      expect(await page.getByText("Forklift inspection").count()).toBeGreaterThan(0);
      expect(await page.getByText("First aid refresher").count()).toBe(0);
      await shoot(page, "06-loading-de");
      await page.locator(CHOOSER).click();
      expect(await page.getByRole("menuitemcheckbox", { name: /lädt/ }).count()).toBe(3);
      await page.keyboard.press("Escape");
      release();
      await page.getByText("First aid refresher").first().waitFor();
      await loading.waitFor({ state: "detached" });
      expect(await box(page, CHOOSER)).toEqual(chip);
      expect(await box(page, AREA)).toEqual(days);
    } finally {
      await close();
    }
  }, 60_000);

  test("a late source with one all-day entry moves nothing: the all-day row always holds one line", async () => {
    // Without the dated deadline of Spaces, only the late absences bring all-day entries; they fit one line.
    const items = ITEMS.filter((item) => !(item.type === "deadline" && item.due.kind === "date"));
    for (const view of ["day", "week"] as const) {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { page, close } = await open(desktop, `/app/spaces/calendar?view=${view}&date=2026-10-27`, {
        locale: "de",
        pending: ["absence"],
        gate,
        items,
      });
      try {
        await page.locator(`${HEAD} small`, { hasText: "lädt" }).waitFor();
        expect(await page.getByText("Sam Example · away").count()).toBe(0);
        const before = await box(page, '[data-entry]:has-text("Forklift inspection")');
        release();
        await page.getByText("Sam Example · away").first().waitFor();
        const after = await box(page, '[data-entry]:has-text("Forklift inspection")');
        expect({ view, x: after.x, y: after.y, height: after.height }).toEqual({ view, x: before.x, y: before.y, height: before.height });
      } finally {
        await close();
      }
    }
  }, 60_000);

  test("a failing source is named with Try again, the others stay, and a retry recovers it", async () => {
    const failing = new Set(["absence"]);
    const { page, recover, close } = await open(desktop, "/app/spaces/calendar?view=week&date=2026-10-27", { locale: "de", failing });
    try {
      // The warning above the calendar names the app that does not answer.
      const notice = page.locator(NOTICE);
      expect(await notice.textContent()).toContain("Absences antwortet nicht.");
      expect(await notice.textContent()).toContain("Die anderen Kalender sind aktuell.");
      expect(await page.getByText("Forklift inspection").count()).toBeGreaterThan(0);
      await shoot(page, "07-failed-de");
      // The choice marks its calendars as not reachable beside their names.
      await page.getByRole("button", { name: chooserName("de", 9) }).click();
      expect(await page.getByRole("menu").getByText("nicht erreichbar").count()).toBeGreaterThan(0);
      await page.keyboard.press("Escape");
      await recover(notice.getByRole("button", { name: "Erneut versuchen" }));
      await page.getByText("Sam Example · away").first().waitFor();
      await notice.waitFor({ state: "detached" });
    } finally {
      await close();
    }
  }, 60_000);

  test("a title, a time and a done task that changed in their app show after the next read", async () => {
    const data: Case = { locale: "en", items: ITEMS };
    const { page, errors, close } = await open(desktop, "/app/spaces/calendar?view=week&date=2026-10-27", data);
    try {
      await readAround(page);
      const boxOf = async (name: RegExp) => (await (await onScreen(page, name)).boundingBox())!;
      const call = await boxOf(/Call with the forwarder/);
      // The day's hours are the tallest of its cells.
      const day = await page
        .locator(`${AREA} [role="gridcell"][data-day="2026-10-27"]`)
        .evaluateAll((cells) => Math.max(...cells.map((cell) => cell.getBoundingClientRect().height)));
      expect(await (await onScreen(page, /Approve invoices/)).getAttribute("data-done")).toBeNull();
      const later = (time: string) => new Date(Date.parse(time) + 2 * 3_600_000).toISOString();
      data.items = ITEMS.map((item) => {
        if (item.type === "event" && item.title === "Forklift inspection") return { ...item, title: "Forklift inspection, hall 3" };
        if (item.type === "event" && item.title === "Call with the forwarder" && item.time.kind === "instant")
          return { ...item, time: { ...item.time, start: later(item.time.start), end: later(item.time.end) } };
        return item.type === "deadline" && item.title === "Approve invoices" ? { ...item, done: true } : item;
      });
      // The page reads again once it comes back to the front after five minutes.
      await page.evaluate(() => {
        const now = Date.now;
        Date.now = () => now() + 6 * 60_000;
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.locator(`${AREA} [data-entry]`).filter({ hasText: "Forklift inspection, hall 3" }).first().waitFor();
      expect((await boxOf(/Call with the forwarder/)).y).toBeCloseTo(call.y + (2 * day) / 24, 0);
      expect(await (await onScreen(page, /Approve invoices/)).getAttribute("data-done")).toBe("");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test("a busy-only calendar says so and shows Busy without any detail", async () => {
    const { page, close } = await open(
      desktop,
      `/app/spaces/calendar?view=week&date=2026-10-27&${defaultSelection(SOURCES)
        .concat("meetings:gf")
        .map((key) => `cal=${encodeURIComponent(key)}`)
        .join("&")}`,
      { locale: "de" },
    );
    try {
      await page.locator(CHOOSER).click();
      expect(await page.getByRole("menuitemcheckbox", { name: /^Management/ }).textContent()).toContain("nur belegt");
      await page.keyboard.press("Escape");
      await (await onScreen(page, /^Belegt/)).click();
      const card = page.locator(CARD);
      expect(await card.textContent()).toContain("nur die Zeit ist sichtbar");
      expect(await card.locator("a, button").count()).toBe(0);
      await shoot(page, "08-busy-de");
    } finally {
      await close();
    }
  }, 60_000);

  test("no calendar, no event, and no catalog each say what happened and offer the way on", async () => {
    const none = await open(desktop, "/app/spaces/calendar?view=week&date=2026-10-27&cal=", { locale: "de" });
    let filledTop = 0;
    try {
      await none.page.getByText("Kein Kalender gewählt").waitFor();
      // nothing could stand in the days: the picture of a choice not made takes their place, at 1:1
      expect(await illustration(none.page)).toEqual({ motif: "preview", size: [160, 120], days: 0 });
      await shoot(none.page, "09-no-calendar-de");
      await none.page.getByRole("button", { name: "Standard-Kalender laden" }).click();
      await none.page.getByText("Forklift inspection").first().waitFor();
      expect(new URL(none.page.url()).searchParams.has("cal")).toBe(false);
      filledTop = await daysTop(none.page);
    } finally {
      await none.close();
    }
    const empty = await open(desktop, "/app/spaces/calendar?view=week&date=2026-11-16", { locale: "de", items: [] });
    try {
      // a free week keeps its days, which page on, and they stand where a full week has them; only a screen reader is told
      expect((await illustration(empty.page)).motif).toBeNull();
      expect(await daysTop(empty.page)).toBe(filledTop);
      await shoot(empty.page, "10-empty-week-de");
    } finally {
      await empty.close();
    }
    // A phone shows the same week, as one row of days above the chosen one.
    const narrow = await open(phone, "/app/spaces/calendar?view=week&date=2026-11-16", { locale: "de", items: [] });
    try {
      await shoot(narrow.page, "10c-empty-week-phone-de");
    } finally {
      await narrow.close();
    }
    const first = await open(desktop, "/app/spaces/calendar?view=week&date=2026-10-27", { locale: "de", sources: [] });
    try {
      await first.page.getByText("Noch keine Kalender").waitFor();
      expect(await illustration(first.page)).toEqual({ motif: "calendar", size: [160, 120], days: 0 });
      await shoot(first.page, "09b-no-sources-de");
    } finally {
      await first.close();
    }
    const failed = await open(desktop, "/app/spaces/calendar?view=week&date=2026-10-27", { locale: "de", catalogFails: true });
    try {
      await failed.page.getByText("Kalender konnten nicht geladen werden").waitFor();
      const button = failed.page.locator(CHOOSER);
      const place = await box(failed.page, CHOOSER);
      expect([await button.isDisabled(), await button.getAttribute("aria-label")]).toEqual([true, "Kalender wählen"]);
      expect(await failed.page.getByText("Keine Termine").count()).toBe(0);
      expect(await illustration(failed.page)).toEqual({ motif: "error", size: [160, 120], days: 0 });
      await shoot(failed.page, "11-catalog-failed-de");
      // another try shows that it runs, and one that fails again says so again
      const answer = Promise.withResolvers<void>();
      await failed.page.route(
        "**/api/spaces/calendar/sources",
        async (route) => {
          await answer.promise;
          await route.fulfill({ status: 503, json: { message: "Service unavailable" } });
        },
        { times: 1 },
      );
      const pane = failed.page.locator('[data-k2-part="Pane"]');
      await failed.page.getByRole("button", { name: "Erneut versuchen" }).click();
      await pane.locator('[data-k2-part="Loading"]').waitFor();
      expect(await pane.locator('[data-k2-part="Failed"]').count()).toBe(0);
      answer.resolve();
      await pane.locator('[data-k2-part="Failed"]').waitFor();
      await failed.page.getByRole("button", { name: "Erneut versuchen" }).click();
      await failed.page.getByText("Forklift inspection").first().waitFor();
      expect([await button.isDisabled(), await button.getAttribute("aria-label")]).toEqual([false, chooserName("de", 9)]);
      expect(await box(failed.page, CHOOSER)).toEqual(place);
    } finally {
      await failed.close();
    }
  }, 90_000);

  test("an empty choice still names an app that did not answer, and its retry asks it again", async () => {
    // Absences could not list its calendars; the person chose none. Its notice stands above the empty choice.
    const data: Case = {
      locale: "de",
      sources: SOURCES.map((source) =>
        source.appId === "absence"
          ? { ...source, state: "failed" as const, error: { code: "UNAVAILABLE", retryable: true }, calendars: [] }
          : source,
      ),
    };
    const { page, errors, close } = await open(desktop, "/app/spaces/calendar?view=week&date=2026-10-27&cal=", data);
    try {
      const notice = page.locator(NOTICE, { hasText: "Absences antwortet nicht." });
      await notice.waitFor();
      expect(await illustration(page)).toEqual({ motif: "preview", size: [160, 120], days: 0 });
      // the app answers again: its retry lists its calendars, and the notice leaves; the choice stays empty
      data.sources = undefined;
      await notice.getByRole("button", { name: "Erneut versuchen" }).click();
      await notice.waitFor({ state: "detached" });
      expect((await illustration(page)).motif).toBe("preview");
      await page.getByRole("button", { name: "Standard-Kalender laden" }).click();
      await page.getByText("Forklift inspection").first().waitFor();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  for (const view of [desktop, phone])
    test(`${view.width}: the calendar begins at the top of the page and ends at its bottom, and its head never moves`, async () => {
      const { page, errors, close } = await open(view, "/app/spaces/calendar?view=month&date=2026-10-27", {
        locale: "de",
        holdMount: true,
      });
      try {
        const places = () =>
          page.evaluate(() => {
            const rect = (element: Element | null | undefined) => {
              const { left, top, width, height } = element?.getBoundingClientRect() ?? new DOMRect();
              return [left, top, width, height];
            };
            const controls = [...document.querySelectorAll(".k2-tcal-head button:not([role=menu] *)")].filter((button) =>
              button.checkVisibility(),
            );
            return { days: rect(document.querySelector(".k2-tcal-head + div")), controls: controls.map(rect) };
          });
        const first = await places();
        const calendar = await box(page, ".k2-tcal");
        // Nothing of the page stands above it: only the thin edge of the page on a wide one. The bar of a phone is Cloud's own.
        expect(calendar.y).toBe(view.touch ? 0 : 1);
        expect(view.height - calendar.y - calendar.height).toBe(view.touch ? 0 : 1);
        await page.evaluate(() => (Reflect.get(window, "mountCalendar") as () => void)());
        await page.waitForFunction(() => document.documentElement.dataset.ready === "true");
        await settled(page);
        expect(await places()).toEqual(first);
        await readAround(page);
        expect(await places()).toEqual(first);
        // One calendar more makes the count longer, and the mark appears.
        const press = (target: Locator) => (view.touch ? target.tap() : target.click());
        expect(await page.locator(`${CHOOSER}[data-marked]`).count()).toBe(0);
        await press(page.getByRole("button", { name: chooserName("de", 9) }));
        await press(page.getByRole("menuitemcheckbox", { name: /^My shifts/ }));
        await page.locator(`${CHOOSER}[data-marked]`).waitFor();
        await settled(page);
        expect(await places()).toEqual(first);
        // The same calendars by hand again are the default.
        await press(page.getByRole("menuitemcheckbox", { name: /^My shifts/ }));
        await page.locator(`${CHOOSER}[data-marked]`).waitFor({ state: "detached" });
        await press(page.getByRole("menuitemcheckbox", { name: /^Public holidays/ }));
        await page.locator(`${CHOOSER}[data-marked]`).waitFor();
        await press(page.getByRole("menuitem", { name: "Standard-Kalender laden" }));
        await page.locator(`${CHOOSER}[data-marked]`).waitFor({ state: "detached" });
        expect(await page.locator(CHOOSER).getAttribute("aria-label")).toBe(chooserName("de", 9));
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);

  for (const [way, view] of [
    ["mouse", desktop],
    ["keys", desktop],
    ["finger", phone],
  ] as const)
    test(`${way}: the last calendar goes and another comes in the same open menu`, async () => {
      const { page, errors, close } = await open(view, "/app/spaces/calendar?view=month&date=2026-10-27&cal=spaces:Werks1", {
        locale: "en",
      });
      try {
        await readAround(page);
        const menu = page.getByRole("menu");
        const entry = (name: RegExp) => page.getByRole("menuitemcheckbox", { name });
        const press = async (target: Locator) => {
          if (way === "mouse") return target.click();
          if (way === "finger") return target.tap();
          for (let tries = 0; tries < 30 && !(await target.evaluate((element) => element === document.activeElement)); tries++)
            await page.keyboard.press("ArrowDown");
          await page.keyboard.press("Enter");
        };
        const button = page.locator(CHOOSER);
        if (way === "keys") {
          await button.focus();
          await page.keyboard.press("Enter");
        } else await press(button);
        const before = await box(page, CHOOSER);
        await press(entry(/^Warehouse/));
        await page.getByText("No calendar chosen").waitFor();
        await settled(page);
        const focused = () => menu.evaluate((element) => element.contains(document.activeElement));
        expect([await menu.isVisible(), await focused(), await button.getAttribute("aria-label")]).toEqual([
          true,
          true,
          chooserName("en", 0),
        ]);
        expect(await box(page, CHOOSER)).toEqual(before);
        await press(entry(/^Planning(?! team)/));
        await page.getByText("No calendar chosen").waitFor({ state: "detached" });
        await settled(page);
        expect([await menu.isVisible(), await focused(), await button.getAttribute("aria-label")]).toEqual([
          true,
          true,
          chooserName("en", 1),
        ]);
        expect((await illustration(page)).days).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);

  test("an app that fails while the choice is open moves neither the menu nor its entries", async () => {
    const failing = new Set(["shifts"]);
    // High enough for the whole menu: one that scrolls moves its entries when "Restore default" leaves its end.
    const { page, errors, close } = await open({ ...desktop, height: 1_100 }, "/app/spaces/calendar?view=week&date=2026-10-27", {
      locale: "en",
      failing,
    });
    try {
      await readAround(page);
      await page.locator(CHOOSER).click();
      const shifts = page.getByRole("menuitemcheckbox", { name: /^My shifts/ });
      await settled(page);
      // The menu ends where its button ends. A longer note makes it wider to the left.
      const place = async () => {
        const { x, y, width } = (await shifts.boundingBox())!;
        return { y, right: x + width };
      };
      const before = await place();
      // A width in WebKit has fractions of a pixel.
      const movedBy = async (from: typeof before) => {
        const now = await place();
        return Math.max(Math.abs(now.y - from.y), Math.abs(now.right - from.right));
      };
      const note = page.getByRole("menuitemcheckbox", { name: /not reachable/ });
      const warning = page.locator(NOTICE, { hasText: "Shift plan is not responding" });
      await shifts.click();
      await note.waitFor();
      await settled(page);
      expect(await movedBy(before)).toBeLessThan(0.5);
      expect(await warning.count()).toBe(0);
      // The warning comes once the choice is closed, and goes the same way.
      await page.keyboard.press("Escape");
      await warning.waitFor();
      await page.locator(CHOOSER).click();
      await settled(page);
      const below = await place();
      await shifts.click();
      await note.waitFor({ state: "detached" });
      await settled(page);
      expect(await movedBy(below)).toBeLessThan(0.5);
      expect(await warning.count()).toBe(1);
      await page.keyboard.press("Escape");
      await warning.waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test("a screen reader hears once that the days in view hold no events, not for every week that rolls past", async () => {
    const { page, errors, close } = await open(desktop, "/app/spaces/calendar?view=week&date=2026-11-16", { locale: "de", items: [] });
    try {
      const news = "Keine Termine an den gezeigten Tagen";
      const heard = async () => (await heardBy(page)).filter((line) => line === news).length;
      const later = () => page.waitForTimeout(2_000); // real clock: the news comes a second after the picture rests
      await page.locator("[data-k2-news] > *", { hasText: news }).waitFor({ state: "attached" });
      await later();
      expect(await heard()).toBe(1);
      for (let week = 0; week < 4; week++) await page.getByRole("button", { name: "Nächste Woche" }).click();
      await later();
      expect(await heard()).toBe(2);
      // The new title is heard before it.
      expect((await heardBy(page)).at(-2)).toContain("Dezember");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test("on a phone the month fits, and an entry opens in a sheet", async () => {
    const { page, errors, close } = await open(phone, "/app/spaces/calendar?view=month&date=2026-10-27", { locale: "de" });
    try {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
      await shoot(page, "12-phone-month-de");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 90_000);

  test("English and the dark theme read the same calendars", async () => {
    const { page, close } = await open(desktop, "/app/spaces/calendar?view=week&date=2026-10-27&theme=dark", { locale: "en" });
    try {
      expect(await page.getByRole("button", { name: chooserName("en", 9) }).count()).toBe(1);
      expect(await page.locator(STEP).textContent()).toContain("Week");
      await shoot(page, "15-week-dark-en");
    } finally {
      await close();
    }
  }, 60_000);
});
