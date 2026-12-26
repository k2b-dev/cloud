import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { dates } from "@k2b/stdlib";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { CalendarItem, SpaceColumn, SpaceTag } from "@/contracts";
import { browserName, launchBrowser, settled } from "../../../../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../../../../packages/ui/test/ssr-test-plugin";
import { drawnCalendarView, parseCalendarRoute } from "./filter";
import { planFirstPicture } from "./first-picture";
import { CALENDAR_MAX_DAYS, calendarWindow } from "./range";

// Selection, ranges, menus, bars, and overflow are layout and pointer questions, so the calendar route renders on the
// server and then runs its real island bundle in a real browser, as the workspace page does. The scratch root sits
// inside this package's dependencies, so the island bundle resolves Solid from there.
const packageCache = resolve(import.meta.dir, "../../../../../node_modules/.cache");
mkdirSync(packageCache, { recursive: true });
const root = mkdtempSync(join(packageCache, "spaces-calendar-month-browser-"));
const workspaceDir = resolve(import.meta.dir, "../workspace");
registerSsrTestPlugin({ dev: false, verbose: false, rootDir: root, componentRoots: [workspaceDir] });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: CalendarFixture } = await import("./calendar.browser-fixture");

const ui = resolve(import.meta.dir, "../../../../../../../../../packages/ui/dist");
const styleEntries = [
  resolve(import.meta.dir, "../../../../styles/app.css"),
  resolve(import.meta.dir, "../../../../../../../../../packages/cloud/src/styles/global.css"),
];
// The page's shortcut dispatcher, as the Cloud layout mounts it, for the tests that press the calendar's keys.
const dispatcherEntry = resolve(import.meta.dir, "command-dispatcher.browser-fixture.ts");
const dispatcherBuild = await Bun.build({
  entrypoints: [dispatcherEntry],
  files: {
    [dispatcherEntry]: `import { attachTestCommandShortcuts } from "@k2b/cloud/browser/testing";
attachTestCommandShortcuts();`,
  },
  target: "browser",
  format: "iife",
});
if (!dispatcherBuild.success) throw new AggregateError(dispatcherBuild.logs, "Could not bundle the shortcut dispatcher.");
const dispatcher = await dispatcherBuild.outputs[0]!.text();
/** Light screenshots of the month view on a desktop and a phone, kept for review. */
const shots = join(tmpdir(), "spaces-calendar-month", browserName);

// Friday, October 9, 2026, 10:00 in Kiel: the server renders at this time and the browser's clock shows it.
const NOW = new Date("2026-10-09T08:00:00.000Z");
const timeZone = "Europe/Berlin";
const at = (month: number, day: number, time: string) =>
  dates.zonedDateTimeToInstant(`2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${time}`, timeZone);

// Invented demo data: a team preparing an autumn trade fair.
const columns: SpaceColumn[] = [
  { id: "Col001", spaceId: "Space1", name: "To do", color: "#6b7280", rank: "1", isDone: false },
  { id: "Col002", spaceId: "Space1", name: "In progress", color: "#3b82f6", rank: "2", isDone: false },
];
const tags: SpaceTag[] = [
  { id: "Tag001", spaceId: "Space1", name: "Fair", color: "#8b5cf6" },
  { id: "Tag002", spaceId: "Space1", name: "Travel", color: "#0ea5e9" },
  { id: "Tag003", spaceId: "Space1", name: "Team", color: "#22c55e" },
];
const base = {
  spaceId: "Space1",
  spaceName: "Autumn fair",
  spaceColor: "#8b5cf6",
  descriptionPreview: null,
  location: null,
  url: null,
  startsAt: null,
  endsAt: null,
  allDay: false,
  deadline: null,
  deadlineAllDay: false,
  priority: null,
  recurrence: null,
  recurringEventId: null,
  recurrenceId: null,
  tags: [],
  columnId: "Col002",
  assignees: [],
  activeBlockerCount: 0,
} satisfies Omit<CalendarItem, "id" | "title">;
const event = (id: string, title: string, day: number, start: string, end: string, extra: Partial<CalendarItem> = {}): CalendarItem => ({
  ...base,
  id,
  title,
  startsAt: at(10, day, start),
  endsAt: at(10, day, end),
  ...extra,
});
const task = (id: string, title: string, day: number, extra: Partial<CalendarItem> = {}): CalendarItem => ({
  ...base,
  id,
  title,
  deadline: at(10, day, "17:00"),
  columnId: "Col001",
  ...extra,
});
const allDay = (
  id: string,
  title: string,
  from: [number, number],
  to: [number, number],
  extra: Partial<CalendarItem> = {},
): CalendarItem => ({
  ...base,
  id,
  title,
  allDay: true,
  startsAt: at(from[0], from[1], "00:00"),
  // The day after the last one, as Spaces stores all-day ranges.
  endsAt: at(to[0], to[1], "00:00"),
  ...extra,
});
const fair = tags[0]!;
const travel = tags[1]!;
const team = tags[2]!;
const sample: CalendarItem[] = [
  event("Kick01", "Kickoff with the venue", 5, "09:00", "10:00", { tags: [fair] }),
  // Wednesday to Tuesday: the bar breaks between two week rows.
  allDay("Setup1", "Fair setup", [10, 7], [10, 14], { tags: [fair] }),
  task("Badge1", "Order badges", 8, { tags: [fair] }),
  event("Press1", "Press call", 12, "10:00", "11:00"),
  // A crowded Thursday: more entries than a month cell can show.
  event("Crowd1", "Stand-up", 15, "08:30", "09:00", { tags: [team] }),
  event("Crowd2", "Booth walkthrough", 15, "09:30", "10:30", { tags: [fair] }),
  event("Crowd3", "Supplier call", 15, "11:00", "11:30"),
  task("Crowd4", "Send floor plan", 15, { tags: [fair] }),
  event("Crowd5", "Lunch with partners", 15, "12:30", "13:30", { tags: [team] }),
  event("Crowd6", "Catering tasting", 15, "15:00", "16:00"),
  // A timed trip over three days.
  { ...base, id: "Trip01", title: "Trip to Hamburg", startsAt: at(10, 20, "09:00"), endsAt: at(10, 22, "17:00"), tags: [travel] },
  task("Recap1", "Write the recap", 23),
  // Over the end of the month and into the next week row.
  allDay("Break1", "Autumn break", [10, 29], [11, 4], { tags: [team] }),
];

const dateConfigFor = (locale: "en" | "de") => ({ locale, timeZone, weekStartsOn: 1 as const });
const monthHref = (date = "2026-10-09", view = "month") => `/app/spaces/Space1?view=calendar&cv=${view}&cd=${date}`;

const serverBody = (locale: "en" | "de", href: string, items: CalendarItem[], firstPicture = false) => {
  setSystemTime(NOW);
  try {
    const dateConfig = dateConfigFor(locale);
    const asked = parseCalendarRoute(new URL(href, "http://spaces.local"), dateConfig);
    const route = { ...asked, view: drawnCalendarView(asked.view) };
    // As the page's server cuts it (#4487): only the days the view shows, and of a crowded day what it can draw.
    const picture = firstPicture ? planFirstPicture(items, route.view, new Date(route.date), dateConfig) : null;
    return renderToString(() =>
      createComponent(CalendarFixture, {
        locale,
        space: { id: "Space1", name: "Project", color: "#15803d" },
        baseUrl: href,
        columns,
        tags,
        initialState: {
          ...route,
          range: calendarWindow(route.view === "year" ? "month" : route.view, new Date(route.date), dateConfig),
          items: picture ? picture.items : items,
          ...(picture ? { firstPicture: picture.omittedByDay ? { omittedByDay: picture.omittedByDay } : {} } : {}),
          tray: null,
        },
        selectedItemId: "",
        dateConfig,
        canWrite: true,
        currentUserId: "99999999-9999-4999-8999-999999999999",
      }),
    );
  } finally {
    setSystemTime();
  }
};

let css = "";
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
type Case = { locale: "en" | "de"; items: CalendarItem[]; firstPicture?: boolean };
const cases = new Map<string, Case>();
const viewRequests: string[] = [];
const blockRequests: URL[] = [];
/** The blocks the server answered, after their gate. */
let blockServed = 0;
let blockGate: (() => Promise<void>) | null = null;
/** While set, the server cannot read a week: it answers as an unavailable upstream does. */
let weekUnavailable = false;
const created: Record<string, unknown>[] = [];
const patched: { itemId: string; body: Record<string, unknown> }[] = [];

beforeAll(async () => {
  const built = await Promise.all(styleEntries.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  css = [
    "@layer properties, theme, base, components, utilities;",
    ...(await Promise.all(built.map((build) => build.outputs[0]!.text()))),
  ].join("\n");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/_ssr/")) return new Response(Bun.file(join(root, url.pathname)));
      if (url.pathname.startsWith("/ui/")) return new Response(Bun.file(join(ui, url.pathname.slice(4))));
      // The case travels in a header, so the page URL is the real route.
      const data = cases.get(request.headers.get("x-case") ?? "");
      if (!data) return new Response("Not found", { status: 404 });
      if (url.pathname === "/api/spaces/workspace/view") {
        const href = url.searchParams.get("href") ?? "";
        viewRequests.push(href);
        if (weekUnavailable && href.includes("cv=week")) return new Response("Service Unavailable", { status: 503 });
        if (url.searchParams.has("from")) {
          blockRequests.push(url);
          await blockGate?.();
          blockServed += 1;
        }
        const route = parseCalendarRoute(new URL(href, "http://spaces.local"), dateConfigFor(data.locale));
        const range = calendarWindow(route.view === "year" ? "month" : route.view, new Date(route.date), dateConfigFor(data.locale));
        const requested =
          url.searchParams.get("from") && url.searchParams.get("to")
            ? { from: url.searchParams.get("from")!, to: url.searchParams.get("to")! }
            : range;
        // as the API: a range spans at most CALENDAR_MAX_DAYS
        if (Date.parse(requested.to) - Date.parse(requested.from) > CALENDAR_MAX_DAYS * 86_400_000)
          return new Response("A range spans at most 366 days", { status: 400 });
        return Response.json({ kind: "calendar", ...route, range: requested, items: data.items, tray: null });
      }
      if (url.pathname === "/api/spaces/Space1/items" && request.method === "POST") {
        const body = (await request.json()) as Record<string, unknown>;
        created.push(body);
        return Response.json({ ...base, id: `New${String(created.length).padStart(3, "0")}`, ...body });
      }
      const patch = url.pathname.match(/^\/api\/spaces\/Space1\/items\/([^/]+)$/);
      if (patch && request.method === "PATCH") {
        const body = (await request.json()) as Record<string, unknown>;
        patched.push({ itemId: patch[1]!, body });
        return Response.json({ ...base, id: patch[1], ...body });
      }
      if (url.pathname !== "/app/spaces/Space1") return new Response("Not found", { status: 404 });
      return new Response(pageHtml(data.locale, `${url.pathname}${url.search}`, data.items, data.firstPicture), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });
  browser = await launchBrowser();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const pageHtml = (locale: "en" | "de", href: string, items: CalendarItem[], firstPicture?: boolean) =>
  `<!doctype html><html lang="${locale}" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<link rel="stylesheet" href="/ui/onest.css"><link rel="stylesheet" href="/ui/tabler.css"><style>${css}</style>` +
  "<style>solid-client,solid-island{display:contents}</style></head>" +
  // The workspace main area: a padded flex column the route fills.
  `<body class="k2b-ui" style="margin:0"><main class="k2-ui" data-k2-host-navigation style="display:flex;flex-direction:column;height:100dvh;box-sizing:border-box">${serverBody(locale, href, items, firstPicture)}</main>` +
  `<script type="module">document.querySelectorAll('solid-island').forEach((e)=>import('/_ssr/'+e.dataset.id+'.js'))</script></body></html>`;

type View = { width: number; height: number; touch: boolean };
const phone: View = { width: 390, height: 844, touch: true };
const desktop: View = { width: 1440, height: 900, touch: false };
let caseCounter = 0;

const open = async (
  view: View,
  options: { locale?: "en" | "de"; href?: string; items?: CalendarItem[]; scale?: number; firstPicture?: boolean } = {},
): Promise<Page> => {
  const id = `case${++caseCounter}`;
  const locale = options.locale ?? "en";
  cases.set(id, { locale, items: options.items ?? sample, firstPicture: options.firstPicture });
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    isMobile: view.touch && browserName === "chromium",
    hasTouch: view.touch,
    timezoneId: timeZone,
    locale: locale === "de" ? "de-DE" : "en-US",
    colorScheme: "light",
    reducedMotion: "reduce",
    deviceScaleFactor: options.scale ?? 1,
    extraHTTPHeaders: { "x-case": id },
  });
  await context.clock.setFixedTime(NOW);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(`${server.url}${(options.href ?? monthHref()).slice(1)}`);
  await page.evaluate(() => window.document.fonts.ready);
  await page.waitForFunction(
    // On a phone the day links handle navigation. The agenda wrapper has no click handler.
    () =>
      Boolean((document.querySelector("[data-calendar-event], .sp-cal-phone .sp-cal-pd[href]") as { $$click?: unknown } | null)?.$$click),
    undefined,
    { timeout: 15_000 },
  );
  await page.waitForFunction(() => {
    const grid = document.querySelector(".k2b-calendar-month[data-continuous]");
    // on a phone the compact month and the agenda stand in for the grid, which is hidden (mockup v7)
    return !grid || grid.getClientRects().length === 0 || grid.scrollTop > 0;
  });
  return page;
};
const settle = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50))));
/** The calendar view Space1 opens in next (#1177): the one its settings cookie remembers. */
const rememberedCalendarView = (page: Page) =>
  page.evaluate(() => {
    const stored = document.cookie.match(/settings-app-spaces=([^;]+)/)?.[1];
    return stored ? ((JSON.parse(decodeURIComponent(stored)).spaces?.Space1?.calendarView as string | undefined) ?? null) : null;
  });
const shoot = async (page: Page, name: string) => {
  mkdirSync(shots, { recursive: true });
  await page.mouse.move(0, 0);
  await settle(page);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

type Box = { x: number; y: number; width: number; height: number };
const box = async (page: Page, selector: string): Promise<Box> => {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} is not on screen`);
  return { x: Math.round(found.x), y: Math.round(found.y), width: Math.round(found.width), height: Math.round(found.height) };
};
/**
 * The filter bar's lines: one row, or, where the bar is narrower than its statements' 240 px and its end (the count
 * and the display), the statements in one row and the end on a line of its own under them (the bar's contract since
 * #4223); never the end under the statements while the bar has room for both in one row.
 */
const filterBarLines = (page: Page) =>
  page.evaluate(() => {
    const element = document.querySelector('[data-k2-part="FilterBar"]')!;
    const bar = element.getBoundingClientRect();
    // The bar's two blocks: the statements with "+ Filter", then (with `data-tail`) its end; its buttons stand apart.
    const flow = element.querySelector('[data-slot="statements"]')!.getBoundingClientRect();
    const tail = element.hasAttribute("data-tail") ? element.querySelector('[data-slot="end"]')?.getBoundingClientRect() : undefined;
    const endBelow = tail !== undefined && tail.height > 0 && tail.top >= flow.bottom;
    return {
      oneRowOrEndBelow: bar.height <= 56 || (endBelow && flow.height <= 36),
      endBesideWhenRoom: !endBelow || bar.width < 240 + tail!.width + 16,
    };
  });
const day = (key: string) => `[data-calendar-day-key="${key}"]`;
/** The period title of the calendar's toolbar as it shows: its words and whether all of them fit. */
const periodTitle = (page: Page) =>
  page.evaluate(() => {
    // the phone's own title for the month and the week, else the calendar's
    const title = [...document.querySelectorAll<HTMLElement>(".sp-cal-ptitle, .k2b-calendar-header__title > span")].find(
      (element) => element.clientWidth > 0,
    );
    return { text: title?.textContent ?? null, whole: Boolean(title && title.scrollWidth <= title.clientWidth + 0.5) };
  });
/** The page's view menu ("Month ▾", mockup v7) in the calendar's toolbar row: chooses a view. */
const chooseView = async (page: Page, name: string) => {
  // English only: the colour choice beside it is named "Tag (color by)"; "Tag" is also German for Day
  await page
    .locator(".k2b-calendar-header")
    .getByRole("button", { name: /^(Day|Week|Month|Year)$/ })
    .click();
  await page.locator('[data-k2-part="Menu"]').getByText(name, { exact: true }).click();
};
/** A point in the empty lower part of a day cell, below its bars. */
const emptyPoint = async (page: Page, key: string) => {
  const cell = await box(page, day(key));
  return { x: cell.x + cell.width / 2, y: cell.y + cell.height - 6 };
};
const selectedDays = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("[role='gridcell'][aria-selected='true']"), (cell) => cell.dataset.calendarDayKey),
  );
const clickDay = async (page: Page, key: string, options: { button?: "left" | "right"; modifiers?: "Shift" } = {}) => {
  const point = await emptyPoint(page, key);
  if (options.modifiers) await page.keyboard.down(options.modifiers);
  await page.mouse.click(point.x, point.y, { button: options.button ?? "left" });
  if (options.modifiers) await page.keyboard.up(options.modifiers);
};
const dragDays = async (page: Page, from: string, to: string) => {
  const start = await emptyPoint(page, from);
  const end = await emptyPoint(page, to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 12, start.y, { steps: 2 });
  await page.mouse.move(end.x, end.y, { steps: 6 });
  await page.mouse.up();
};
const openPopover = ".k2b-calendar-popover:popover-open";
const isOpen = (page: Page, selector: string) => page.evaluate((query) => Boolean(document.querySelector(query)), selector);
/** Every bar of an item: its accessible description, box, and torn ends. */
const bars = (page: Page, itemId: string) =>
  page.locator(`[data-space-item-id="${itemId}"]`).evaluateAll((elements) =>
    elements
      .filter((element) => !element.closest(".k2b-calendar-popover"))
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          label: element.getAttribute("aria-description"),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom),
          before: element.getAttribute("data-continues-before") === "true",
          after: element.getAttribute("data-continues-after") === "true",
        };
      }),
  );
const cellBox = async (page: Page, key: string) => {
  const cell = await box(page, day(key));
  return { left: cell.x, right: cell.x + cell.width, top: cell.y, bottom: cell.y + cell.height };
};
/** How many entries of a day the grid draws, and the count its "+N" shows. */
/**
 * What a day shows: the entries drawn, and "+N" with the name a screen reader hears. The month plans every row count
 * on the server and the cell's height picks one, so a day holds pieces for other row counts that are not drawn.
 */
const dayOverflow = async (page: Page, key: string) => {
  const cell = page.locator(`[data-calendar-day-key="${key}"]`);
  const drawn = await cell.locator(".k2b-calendar-month__segment:visible").count();
  const more = cell.locator(".k2b-calendar-month__more:visible");
  if ((await more.count()) === 0) return { drawn, more: 0, label: null };
  const label = /button "([^"]*)"/.exec(await more.ariaSnapshot())?.[1] ?? null;
  return { drawn, more: label ? Number(/\d+/.exec(label)?.[0]) : 0, label };
};
/** Whether a day draws "+N" at its row count, and whether it draws none. */
const drawsMore = (dayKey: string) =>
  Array.from(document.querySelectorAll(`[data-calendar-day-key="${dayKey}"] .k2b-calendar-month__more`)).some(
    (more) => more.getClientRects().length > 0,
  );
const drawsNoMore = (dayKey: string) =>
  Array.from(document.querySelectorAll(`[data-calendar-day-key="${dayKey}"] .k2b-calendar-month__more`)).every(
    (more) => more.getClientRects().length === 0,
  );
/** The week heights, day widths, misplaced week keys, and the continuous track's height against its declared weeks. */
const gridShape = (page: Page) =>
  page.evaluate(() => {
    const grid = document.querySelector(".k2b-calendar-month")!;
    const weeks = Array.from(grid.querySelectorAll(".k2b-calendar-month__week"));
    const track = grid.matches("[data-continuous]")
      ? (grid.querySelector(".k2b-calendar-month__track")?.getBoundingClientRect() ?? null)
      : null;
    const rowHeight = Math.round(weeks[0]!.getBoundingClientRect().height);
    return {
      rows: weeks.map((row) => Math.round(row.getBoundingClientRect().height)),
      // The weekday row comes first, so the first week row is the first element with its class, not a :first-of-type.
      columns: Array.from(weeks[0]!.querySelectorAll("[role='gridcell']"), (cell) => Math.round(cell.getBoundingClientRect().width)),
      // Without a continuous track no row has its place, so a missing track fails instead of passing empty.
      misplaced: weeks
        .filter(
          (row) =>
            !track ||
            Math.round(row.getBoundingClientRect().top - track.top) !== (Number(row.getAttribute("aria-rowindex")) - 2) * rowHeight,
        )
        .map((row) => row.getAttribute("data-week-key")),
      trackHeight: track ? Math.round(track.height) : null,
      weeksHeight: (Number(grid.getAttribute("aria-rowcount")) - 1) * rowHeight,
    };
  });
const waitFor = async (check: () => boolean, what: string) => {
  for (let tries = 0; tries < 200; tries++) {
    if (check()) return;
    await Bun.sleep(25);
  }
  throw new Error(`Timed out waiting for ${what}`);
};

/** The week containing a month's first is flush below the sticky weekday header. */
const alignedFirst = (page: Page, first: string) =>
  page.waitForFunction((key) => {
    const grid = document.querySelector(".k2b-calendar-month[data-continuous]");
    const cell = grid?.querySelector<HTMLElement>(`[data-calendar-day-key="${key}"]`);
    const row = cell?.closest<HTMLElement>("[data-week-key]");
    return (
      grid &&
      row &&
      Math.abs(grid.scrollTop - Number(row.style.getPropertyValue("--k2b-calendar-week-index")) * row.getBoundingClientRect().height) <= 1
    );
  }, first);
const scrollWeek = async (page: Page, week: string) => {
  await page.locator(".k2b-calendar-month[data-continuous]").evaluate((grid, target) => {
    const reference = grid.querySelector<HTMLElement>("[data-week-key]")!;
    const number = (key: string) => Date.parse(`${key}T00:00:00Z`) / 86400000;
    const index =
      Number(reference.style.getPropertyValue("--k2b-calendar-week-index")) + (number(target) - number(reference.dataset.weekKey!)) / 7;
    grid.scrollTop = index * reference.getBoundingClientRect().height;
  }, week);
  await settle(page);
};

const focusedDay = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.calendarDayKey ?? document.activeElement?.tagName ?? null);
const popoverState = (page: Page) =>
  page.evaluate(() => {
    const popover = document.querySelector<HTMLElement>(".k2b-calendar-popover:popover-open");
    return popover ? { kind: popover.dataset.kind, quiet: popover.dataset.quiet === "true" } : null;
  });
/** The line beside the kind that says when, as long as it shows: a squeezed line would read empty. */
const quickCreateWhen = (page: Page) =>
  page.locator(`${openPopover} [data-spaces-quick-create-when]`).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.width >= 40 ? (element.textContent ?? "") : `hidden: ${element.textContent}`;
  });
const menuEntries = (page: Page) => page.locator(".k2b-context-menu[role='menu']").getByRole("menuitem").allTextContents();
/** The page's one row under the head: the filters, then the count and the colour choice at its end. */
const filterBar = (page: Page) => page.locator('[data-k2-part="FilterBar"]');
/** New event at the top of the sidebar (head rule, #4636) opens the full dialog for a blank event. */
const newBlankEvent = async (page: Page) => {
  await page.locator('[data-k2-part="Nav"] [aria-label="New event"]').click();
};
/** What the dialog says and holds: its text and the values of its fields, where the v2 form keeps its dates. */
const dialogWhen = (dialog: ReturnType<Page["getByRole"]>) =>
  dialog.evaluate(
    (element) =>
      `${element.textContent ?? ""} ${Array.from(element.querySelectorAll<HTMLInputElement>("input"), (input) => input.value).join(" ")}`,
  );
/** The bar's "+ Filter", which adds a filter. */
const addFilter = (page: Page) => filterBar(page).getByRole("button", { name: "Filter", exact: true });
/** The bar's count of what the calendar shows, as the page says it in English. */
const COUNT = /^\d+ entr(y|ies)$|^Nothing planned( from \d\d:\d\d)?$/;
/** The boxes of the bar's visible controls and its count, rounded, to show that nothing in it moved. */
const barControls = (page: Page) =>
  page.locator(".sp-cal-toolbar").evaluate(
    (bar, count) =>
      Array.from(bar.querySelectorAll<HTMLElement>("button, span"))
        .filter(
          (element) =>
            element.getClientRects().length > 0 &&
            (element.localName === "button" ||
              (element.children.length === 0 && new RegExp(count).test(element.textContent?.trim() ?? ""))),
        )
        .map((element) => {
          const rect = element.getBoundingClientRect();
          // A symbol button, such as the colour choice, is named by its label.
          const label = element.cloneNode(true) as HTMLElement;
          for (const probe of label.querySelectorAll('[aria-hidden="true"]')) probe.remove();
          const name = label.textContent?.replace(/\s+/g, " ").trim() || element.getAttribute("aria-label") || "";
          return { name, x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width) };
        }),
    COUNT.source,
  );
/** Controls of the bar and of the calendar's own header that reach past either one's edges. */
const overflowing = (page: Page) =>
  page.evaluate(() =>
    [".k2b-calendar-header", '[data-k2-part="FilterBar"]'].flatMap((selector) => {
      const row = document.querySelector(selector)!.getBoundingClientRect();
      return Array.from(document.querySelectorAll(`${selector} a, ${selector} button`))
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && (rect.right > row.right + 0.5 || rect.left < row.left - 0.5);
        })
        .map((element) => element.textContent?.trim() || element.getAttribute("aria-label"));
    }),
  );
/** The text drawn at the torn ends of an item's bars, in row order. */
const hints = (page: Page, itemId: string) =>
  page
    .locator(`[data-space-item-id="${itemId}"]`)
    .evaluateAll((elements) =>
      elements
        .filter((element) => !element.closest(".k2b-calendar-popover"))
        .map((element) =>
          Array.from(
            element.querySelectorAll<HTMLElement>(".k2b-calendar-event__hint"),
            (hint) => `${hint.dataset.edge}:${hint.textContent}`,
          ),
        ),
    );

describe(`Spaces month view in ${browserName}`, () => {
  test("scrolling loads eight-week blocks over HTTP and retains the shown entries during the pending request", async () => {
    const page = await open(desktop);
    let release: () => void = () => {};
    try {
      blockRequests.length = 0;
      const gate = new Promise<void>((done) => {
        release = done;
      });
      blockGate = () => gate;
      await scrollWeek(page, "2026-10-26");
      await waitFor(() => blockRequests.length > 0, "the next eight-week block");
      const request = blockRequests[0]!;
      expect(request.pathname).toBe("/api/spaces/workspace/view");
      expect(request.searchParams.get("href")).toContain("cv=month");
      expect(request.searchParams.get("includeTray")).toBe("false");
      const from = dates.formatDateKey(new Date(request.searchParams.get("from")!), dateConfigFor("en"));
      const to = dates.formatDateKey(new Date(request.searchParams.get("to")!), dateConfigFor("en"));
      expect((Date.parse(to) - Date.parse(from)) / 86400000).toBe(56);
      // Whenever the page changes, the autumn break is still in its row: no change empties the shown weeks.
      const entries = page.locator('[data-week-key="2026-10-26"] [data-space-item-id="Break1"]');
      expect(await entries.count()).toBe(1);
      await page.evaluate(() => {
        const track = document.querySelector(".k2b-calendar-month__track")!;
        new MutationObserver(() => {
          if (!track.querySelector('[data-week-key="2026-10-26"] [data-space-item-id="Break1"]'))
            track.setAttribute("data-emptied", "true");
        }).observe(track, { childList: true, subtree: true });
      });
      await settle(page);
      release();
      await page.waitForFunction(() => document.querySelector(".k2b-calendar-month__track")?.getAttribute("style")?.includes("24"));
      await settle(page);
      expect(await page.locator(".k2b-calendar-month__track").getAttribute("data-emptied")).toBeNull();
      expect(await entries.count()).toBe(1);
    } finally {
      blockGate = null;
      release();
      await page.context().close();
    }
  }, 60_000);

  // #1085: the month holds at most a year of weeks. Past it the far end lets go of a block as the next one comes, so Next
  // and Previous keep setting each month's first week on top and never wait for weeks that cannot come.
  test("desktop: Next and Previous step on past a year of loaded weeks, each month's first week on top", async () => {
    const page = await open(desktop);
    const month = (step: number) => new Date(Date.UTC(2026, 9 + step, 1)).toISOString().slice(0, 7);
    try {
      for (const [label, steps] of [
        ["Next", [...Array(15).keys()].map((step) => step + 1)],
        ["Previous", [...Array(15).keys()].map((step) => 14 - step)],
      ] as const)
        for (const step of steps) {
          await page.locator(`.k2b-calendar-header__nav-button[aria-label="${label}"]`).click();
          await page.waitForURL(new RegExp(`cd=${month(step)}`));
          await alignedFirst(page, `${month(step)}-01`);
        }
    } finally {
      await page.context().close();
    }
  }, 120_000);

  test("count follows visible week days, URL follows month focus, and selection survives scrolling away and back", async () => {
    const page = await open(desktop);
    try {
      await clickDay(page, "2026-10-16");
      await page.waitForURL(/cd=2026-10-16/);
      await page.keyboard.press("Escape");
      await scrollWeek(page, "2026-10-19");
      // Oct 19 through Nov 22 paint the trip, recap, and autumn break from the fixture.
      await page.waitForFunction(
        (text) => document.querySelector('[data-k2-part="FilterBar"] [data-slot="end"] > span:first-child')?.textContent?.includes(text),
        "3 entries",
      );
      await page.waitForURL(/cd=2026-11-01/);
      await shoot(page, "month-midscroll-en");
      await settled(page);
      expect(await page.locator(day("2026-10-16")).getAttribute("aria-selected")).toBe("true");
      await scrollWeek(page, "2026-11-02");
      // Nov 2 through Dec 6 contain only the last two days of the autumn break.
      await page.waitForFunction(
        (text) => document.querySelector('[data-k2-part="FilterBar"] [data-slot="end"] > span:first-child')?.textContent?.includes(text),
        "1 entry",
      );
      await clickDay(page, "2026-11-03");
      await page.waitForURL(/cd=2026-11-03/);
      await page.keyboard.press("Escape");
      await scrollWeek(page, "2026-09-28");
      await page.waitForURL(/cd=2026-10-09/);
      await scrollWeek(page, "2026-11-02");
      await page.waitForURL(/cd=2026-11-03/);
      expect(await page.locator(day("2026-11-03")).getAttribute("aria-selected")).toBe("true");
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("phone at 390px shows the compact month with dots and the chosen day's agenda; a day opens by a tap", async () => {
    const page = await open(phone);
    try {
      // The approved mockup v7 ("Phone"): the toolbar reads "Today ‹ › October 2026" whole, with the view and the filter
      // as named symbols beside it; then six weeks of day links with dots, then the agenda in My work's rows.
      expect(await periodTitle(page)).toEqual({ text: "October 2026", whole: true });
      await page.locator(".k2b-calendar-header").getByRole("button", { name: "Calendar view: Month" }).waitFor();
      await page.locator(".k2b-calendar-month").waitFor({ state: "hidden" });
      const days = page.locator(".sp-cal-phone .sp-cal-pd");
      expect(await days.count()).toBe(42);
      expect(await page.locator('.sp-cal-phone .sp-cal-pd[aria-current="date"]').count()).toBe(1);
      await shoot(page, "phone-390-en-compact-month");
      await page.locator('.sp-cal-phone .sp-cal-pd[href*="cd=2026-10-16"]').tap();
      await page.waitForURL(/cd=2026-10-16/);
      expect(await page.locator('.sp-cal-phone .sp-cal-pd[aria-current="date"]').getAttribute("href")).toContain("cd=2026-10-16");
      // nothing stands from the chosen day to the end of its week: one motif with its sentence takes the agenda's place
      await page.locator('.sp-cal-agenda [data-k2-part="Empty"]', { hasText: /^Nothing planned for Fri 16 – Sun / }).waitFor();
      expect(await page.locator('.sp-cal-agenda [data-k2-part="Illustration"]').getAttribute("data-name")).toBe("calendar");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  // One step on each device; filter.test.ts names the view of every step.
  for (const [name, view, step] of [
    ["desktop", desktop, "3weeks"],
    ["phone", phone, "list"],
  ] as const)
    test(`${name}: a link to a step this calendar cannot draw opens the month and leaves the remembered view alone`, async () => {
      const asked = viewRequests.length;
      // The desktop also reads the window behind its first picture, under the view it draws.
      const page = await open(view, { href: monthHref("2026-10-09", step), firstPicture: name === "desktop" });
      try {
        const opened = page.url();
        const showsMonth = () =>
          page
            .locator(".k2b-calendar-header")
            .getByRole("button", { name: /Month$/ })
            .waitFor();
        await showsMonth();
        expect(await rememberedCalendarView(page)).toBeNull();
        await shoot(page, `${name}-${view.width}-en-opened-as-${step}`);
        // The Space was left in the day; the month that stands in for the step is nobody's choice.
        await page.evaluate(() => {
          const settings = { spaces: { Space1: { view: "calendar", hideSettings: false, calendarView: "day" } } };
          document.cookie = `settings-app-spaces=${encodeURIComponent(JSON.stringify(settings))}; path=/`;
        });
        await page.reload();
        await showsMonth();
        await page.waitForLoadState("networkidle");
        expect(page.url()).toBe(opened);
        expect(await rememberedCalendarView(page)).toBe("day");
        // Its menu offers what the calendar draws, and a choice there is remembered.
        await page
          .locator(".k2b-calendar-header")
          .getByRole("button", { name: /Month$/ })
          .click();
        const menu = page.locator('[data-k2-part="Menu"]');
        await menu.getByText("Week", { exact: true }).waitFor();
        expect((await menu.getByRole("menuitemradio").allTextContents()).map((text) => text.trim())).toEqual([
          "Day",
          "Week",
          "Month",
          "Year",
        ]);
        await menu.getByText("Week", { exact: true }).click();
        await page.waitForURL(/cv=week/);
        expect(await rememberedCalendarView(page)).toBe("week");
        await page.goBack();
        await showsMonth();
        expect(page.url()).toBe(opened);
        expect(await rememberedCalendarView(page)).toBe("week");
        // Every read asked for the days of a view the page draws.
        const views = viewRequests.slice(asked).map((href) => new URL(href, "http://spaces.local").searchParams.get("cv"));
        expect(views.length).toBeGreaterThan(0);
        expect(views.filter((read) => read !== "month" && read !== "week")).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 60_000);

  for (const [name, view] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const)
    test(`${name}: a view that cannot load keeps the month and says so in a toast whose Try again opens the view`, async () => {
      const page = await open(view);
      weekUnavailable = true;
      try {
        // The Space opens its calendar next in the view it was left in (#1177): only a view that loaded counts.
        expect(await rememberedCalendarView(page)).toBe("month");
        // The day on screen stays in the address throughout: on the phone the month grid that the compact month stands
        // in for is hidden, and once reported its first loaded week, so the week opened two months early (#6321).
        const day = new URL(page.url()).searchParams.get("cd");
        expect(day).toBe("2026-10-09");
        await page
          .locator(".k2b-calendar-header")
          .getByRole("button", { name: /Month$/ })
          .click();
        expect(new URL(page.url()).searchParams.get("cd")).toBe(day);
        await page.locator('[data-k2-part="Menu"]').getByText("Week", { exact: true }).click();
        // Whatever tells the reader, a toast or a dialog, is on screen before the picture.
        const dialog = page.getByRole("dialog").or(page.getByRole("alertdialog"));
        const toast = page.locator('[data-k2-part="Toast"]').filter({ hasText: "Could not refresh workspace view" });
        await toast.or(dialog).first().waitFor();
        expect(await dialog.count()).toBe(0);
        // The toast closes by itself after 5 s; the focus on its Try again holds it, as it holds it for a reader who
        // goes there, so the steps below never race that timer (#6321: the phone's slower picture outlasted it).
        await toast.getByRole("button", { name: "Try again", exact: true }).focus();
        await shoot(page, `${name}-${view.width}-en-view-unavailable`);
        await toast.waitFor();
        expect(new URL(page.url()).searchParams.get("cv")).toBe("month");
        expect(new URL(page.url()).searchParams.get("cd")).toBe(day);
        await page
          .locator(".k2b-calendar-header")
          .getByRole("button", { name: /Month$/ })
          .waitFor();
        expect(await rememberedCalendarView(page)).toBe("month");
        weekUnavailable = false;
        await toast.getByRole("button", { name: "Try again", exact: true }).click();
        await page.waitForURL(/cv=week/);
        expect(new URL(page.url()).searchParams.get("cd")).toBe(day);
        await page.locator(".k2b-calendar-header").getByRole("button", { name: /Week$/ }).waitFor();
        await toast.waitFor({ state: "detached" });
        expect(await rememberedCalendarView(page)).toBe("week");
      } finally {
        weekUnavailable = false;
        await page.context().close();
      }
    }, 60_000);

  test("desktop: the filters and the count stand in the calendar's own row under the head, and month navigation leaves them in place", async () => {
    const page = await open(desktop);
    try {
      // The calendar is its own header and its body, and the filter bar stands in that header (design review 26.11.):
      // the page head has two rows, the views and then the days with Today, the filters, the count and the colour.
      const parts = await page.evaluate(() =>
        Array.from(document.querySelector(".k2b-content-calendar")!.children, (child) => child.className.split(" ")[0]),
      );
      expect(parts).toEqual(["k2b-calendar-header", "k2b-calendar-body"]);
      expect(await page.locator('.k2b-calendar-header [data-k2-part="FilterBar"]').count()).toBe(1);
      const bar = await box(page, '[data-k2-part="FilterBar"]');
      const header = await box(page, ".k2b-calendar-header");
      expect(bar.y).toBeGreaterThanOrEqual(header.y);
      expect(bar.y + bar.height).toBeLessThanOrEqual(header.y + header.height);
      expect(bar.height).toBeLessThanOrEqual(56);
      expect(await page.locator('[data-slot="end"] > span:first-child').textContent()).toBe("13 entries");
      // A filter stands in the bar as a statement; the bar keeps its one row.
      await addFilter(page).click();
      await page.getByRole("menuitem", { name: "Priority" }).click();
      await page.getByRole("option", { name: "High", exact: true }).click();
      await page.waitForURL(/cpriority=high/);
      await page.keyboard.press("Escape");
      await filterBar(page).locator(".k2-stmt").first().waitFor();
      await settle(page);
      // One row: the statement, "+ Filter", the count and the colour choice share their vertical middle.
      const before = await barControls(page);
      expect(before.map((control) => control.name)).toEqual(expect.arrayContaining(["Filter", "Tags (Color by)"]));
      // The statements, the visible buttons beside them and the count.
      const middles = await page.locator(".sp-cal-toolbar").evaluate(
        (element, count) =>
          Array.from(element.querySelectorAll<HTMLElement>(".k2-stmt, button, span"))
            .filter((part) =>
              part.matches(".k2-stmt")
                ? true
                : part.getClientRects().length > 0 &&
                  part.closest(".k2-stmt") === null &&
                  (part.localName === "button" || (part.children.length === 0 && new RegExp(count).test(part.textContent?.trim() ?? ""))),
            )
            .map((part) => {
              const rect = part.getBoundingClientRect();
              return Math.round(rect.top + rect.height / 2);
            }),
        COUNT.source,
      );
      expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(2);
      expect((await box(page, '[data-k2-part="FilterBar"]')).height).toBe(bar.height);
      // The calendar's header keeps its title, Today and the filters in one row.
      const middle = async (selector: string) => {
        const found = await box(page, selector);
        return Math.round(found.y + found.height / 2);
      };
      const title = await middle(".k2b-calendar-header__title");
      expect(Math.abs((await middle(".k2b-calendar-header__today")) - title)).toBeLessThanOrEqual(2);
      const add = (await addFilter(page).boundingBox())!;
      expect(Math.abs(Math.round(add.y + add.height / 2) - title)).toBeLessThanOrEqual(2);
      expect(header.height).toBeLessThanOrEqual(72);

      // Months with titles of other widths move nothing in the bar; only its count follows the shown days.
      for (const [label, month] of [
        ["Next", "2026-11"],
        ["Next", "2026-12"],
        ["Previous", "2026-11"],
      ] as const) {
        viewRequests.length = 0;
        await page.locator(`.k2b-calendar-header__nav-button[aria-label="${label}"]`).click();
        await page.waitForURL(new RegExp(`cd=${month}`));
        await alignedFirst(page, `${month}-01`);
        await settle(page);
        const after = await barControls(page);
        // The count, or "Nothing planned" for a month without entries, is the one part that follows the shown days.
        expect(after.filter((control) => !/entr(y|ies)$|^Nothing planned$/.test(control.name ?? ""))).toEqual(
          before.filter((control) => !/entr(y|ies)$|^Nothing planned$/.test(control.name ?? "")),
        );
      }
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: at every width the filter bar keeps one row, or its end on a line of its own where it is narrow, inside the calendar's header, and neither overflows", async () => {
    const page = await open(desktop);
    try {
      for (const width of [1200, 960, 800]) {
        await page.setViewportSize({ width, height: 900 });
        await settled(page);
        const bar = await box(page, '[data-k2-part="FilterBar"]');
        const header = await box(page, ".k2b-calendar-header");
        expect({
          width,
          ...(await filterBarLines(page)),
          inside: bar.y >= header.y && bar.y + bar.height <= header.y + header.height,
          overflow: await overflowing(page),
          sideways: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        }).toEqual({ width, oneRowOrEndBelow: true, endBesideWhenRoom: true, inside: true, overflow: [], sideways: 0 });
      }
    } finally {
      await page.context().close();
    }
  }, 60_000);

  // The grid is the content of its pane: no edge or rounded corner of its own, so no second line stands beside the pane's.
  test("the calendar lies flat in its pane, on the desktop and the phone", async () => {
    for (const view of [desktop, phone]) {
      const page = await open(view);
      try {
        const edges = await page.locator(".k2b-content-calendar").evaluate((calendar) => {
          const style = getComputedStyle(calendar);
          return [
            style.borderTopWidth,
            style.borderLeftWidth,
            style.borderRightWidth,
            style.borderBottomWidth,
            style.borderTopLeftRadius,
          ].join(" ");
        });
        expect(edges).toBe("0px 0px 0px 0px 0px");
      } finally {
        await page.context().close();
      }
    }
  }, 60_000);

  test("desktop: a click selects a day without navigating and shows the quick create quietly; the grid keeps the keys", async () => {
    const page = await open(desktop);
    try {
      viewRequests.length = 0;
      const url = page.url();
      await clickDay(page, "2026-10-16");
      expect(await selectedDays(page)).toEqual(["2026-10-16"]);
      expect(page.url()).toBe(url);
      expect(await focusedDay(page)).toBe("2026-10-16");
      // The quick create shows beside the day, but the focus stays in the grid.
      await page.locator(openPopover).waitFor();
      expect(await popoverState(page)).toEqual({ kind: "create", quiet: true });
      expect(await quickCreateWhen(page)).toBe("Fri, Oct 16");
      await shoot(page, "quiet-quick-create-en");

      // The arrows move the selection, and the quiet quick create follows it.
      await page.keyboard.press("ArrowRight");
      expect(await selectedDays(page)).toEqual(["2026-10-17"]);
      await page.keyboard.press("ArrowDown");
      expect(await selectedDays(page)).toEqual(["2026-10-24"]);
      expect(await quickCreateWhen(page)).toBe("Sat, Oct 24");
      await page.keyboard.press("Shift+ArrowLeft");
      await page.keyboard.press("Shift+ArrowLeft");
      expect(await selectedDays(page)).toEqual(["2026-10-22", "2026-10-23", "2026-10-24"]);
      expect(await quickCreateWhen(page)).toBe("Thu, Oct 22 – Sat, Oct 24 · all day");
      expect(await focusedDay(page)).toBe("2026-10-22");
      // Shift and a click extend the selection from where it started.
      await clickDay(page, "2026-10-26", { modifiers: "Shift" });
      expect(await selectedDays(page)).toEqual(["2026-10-24", "2026-10-25", "2026-10-26"]);
      await settle(page);
      expect(viewRequests).toEqual([]);
      await page.waitForURL(/cd=2026-10-24/);

      // Escape closes the quick create first, then clears the selection.
      await page.keyboard.press("Escape");
      expect(await popoverState(page)).toBeNull();
      expect(await selectedDays(page)).toEqual(["2026-10-24", "2026-10-25", "2026-10-26"]);
      await page.keyboard.press("Escape");
      expect(await selectedDays(page)).toEqual([]);

      // Enter opens the quick create with the focus in its title.
      await clickDay(page, "2026-10-13");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Enter");
      await page.locator(openPopover).waitFor();
      expect(await popoverState(page)).toEqual({ kind: "create", quiet: false });
      expect(await focusedDay(page)).toBe("INPUT");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      expect(await focusedDay(page)).toBe("2026-10-13");

      // New event in the page head opens its menu; Blank event creates on the same day, in the full dialog.
      await newBlankEvent(page);
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      expect(await dialogWhen(dialog)).toMatch(/Oct 13|2026-10-13|10\/13\/2026/);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });

      // While the quick create waits after a click, Space still lists the day, and typing starts the title, N included.
      const popoverKind = (kind: string) =>
        page.waitForFunction(
          (expected) => document.querySelector<HTMLElement>(".k2b-calendar-popover:popover-open")?.dataset.kind === expected,
          kind,
        );
      await clickDay(page, "2026-10-16");
      await popoverKind("create");
      await page.keyboard.press(" ");
      await popoverKind("day");
      expect(await page.locator(`${openPopover} .k2b-calendar-day-list__title`).innerText()).toBe("Friday, October 16, 2026");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      await clickDay(page, "2026-10-21");
      await popoverKind("create");
      await page.keyboard.type("new booth sign");
      expect(
        await page
          .locator(openPopover)
          .getByRole("textbox", { name: /^(Title|Titel)$/ })
          .inputValue(),
      ).toBe("new booth sign");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));

      // The selection stays with the month: after the week view and back, New event creates on the shown date.
      expect(await selectedDays(page)).toEqual(["2026-10-21"]);
      await chooseView(page, "Week");
      // The week opens at the week of the selected day, and the URL follows the first day it shows a moment later,
      // so the switch's own cd=2026-10-21 lasts only until then and is no state to wait for.
      await page.waitForURL(/cv=week&cd=2026-10-19/);
      // The week view's arrows go from week start to week start; the URL follows the first day it shows.
      for (const date of ["2026-10-26", "2026-11-02"]) {
        await page.locator('.k2b-calendar-header__nav-button[aria-label="Next"]').click();
        await page.waitForURL(new RegExp(`cd=${date}`));
      }
      await chooseView(page, "Month");
      // The month keeps the day the week showed first, so New event creates there instead of on the 1st.
      await page.waitForURL(/cv=month&cd=2026-11-02/);
      await page.locator(day("2026-11-02")).waitFor();
      expect(await selectedDays(page)).toEqual([]);
      await newBlankEvent(page);
      await dialog.waitFor();
      expect(await dialogWhen(dialog)).toMatch(/Nov 2\b|2026-11-02|11\/2\/2026/);
      expect(await dialogWhen(dialog)).not.toMatch(/Oct 21|2026-10-21|10\/21\/2026/);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("the first week keeps both grid lines and the detailed form inherits month times", async () => {
    const page = await open(desktop);
    try {
      const firstWeek = page.locator('.k2b-calendar-month__day[data-month-top="true"]');
      const lines = await firstWeek.evaluateAll((days) => days.map((day) => getComputedStyle(day).boxShadow));
      expect(lines.length).toBeGreaterThanOrEqual(7);
      for (const shadow of lines) expect(shadow.match(/inset/g)).toHaveLength(2);
      await clickDay(page, "2026-10-14");
      const quick = page.locator(openPopover);
      await quick.getByLabel("Start time", { exact: true }).fill("07:15");
      await quick.getByLabel("End", { exact: true }).fill("08:45");
      await quick.getByRole("button", { name: "With details" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      const values = await dialogWhen(dialog);
      expect(values).toContain("07:15");
      expect(values).toContain("08:45");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("desktop: typing or Tab moves into the quiet quick create, Enter there saves, and a click elsewhere closes it", async () => {
    const page = await open(desktop);
    try {
      created.length = 0;
      await clickDay(page, "2026-10-14");
      await page.locator(openPopover).waitFor();
      expect(await focusedDay(page)).toBe("2026-10-14");
      await page.keyboard.type("Stand rehearsal");
      expect(await focusedDay(page)).toBe("INPUT");
      expect(
        await page
          .locator(openPopover)
          .getByRole("textbox", { name: /^(Title|Titel)$/ })
          .inputValue(),
      ).toBe("Stand rehearsal");
      expect(await popoverState(page)).toEqual({ kind: "create", quiet: false });
      const popover = page.locator(openPopover);
      const start = popover.getByLabel("Start time", { exact: true });
      const end = popover.getByLabel("End", { exact: true });
      await start.fill("14:15");
      await end.focus();
      await popover.getByRole("button", { name: "Create", exact: true }).click();
      await popover.getByText("End time must be after start time").waitFor();
      expect(created).toHaveLength(0);
      await end.fill("15:45");
      await end.press("Enter");
      await waitFor(() => created.length === 1, "the create request");
      expect(created[0]).toMatchObject({
        title: "Stand rehearsal",
        allDay: false,
        startsAt: at(10, 14, "14:15"),
        endsAt: at(10, 14, "15:45"),
      });
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      expect(await focusedDay(page)).toBe("2026-10-14");

      await clickDay(page, "2026-10-21");
      await page.locator(openPopover).waitFor();
      await page.keyboard.press("Tab");
      expect(await focusedDay(page)).toBe("INPUT");
      // A click on another day closes it and selects that day instead.
      await clickDay(page, "2026-10-27");
      expect(await selectedDays(page)).toEqual(["2026-10-27"]);
      expect(await quickCreateWhen(page)).toBe("Tue, Oct 27");
      // A click outside the grid closes it and leaves the focus where the click put it.
      await page.locator(".k2b-calendar-month__weekday").nth(2).click();
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      expect(created).toHaveLength(1);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: with the page's shortcut keys on, the first letter typed at a selected day starts the quick create's title", async () => {
    const page = await open(desktop);
    try {
      await page.addScriptTag({ content: dispatcher });
      // A day with room below its entries: on a crowded day that place is its "+N", which lists the day.
      await clickDay(page, "2026-10-16");
      await page.locator(openPopover).waitFor();
      const when = await quickCreateWhen(page);
      // Shift+N is New task with a deadline, but here it is the first letter of a title.
      await page.keyboard.press("Shift+N");
      await page.keyboard.type("achbereitung");
      expect(
        await page
          .locator(openPopover)
          .getByRole("textbox", { name: /^(Title|Titel)$/ })
          .inputValue(),
      ).toBe("Nachbereitung");
      expect(await quickCreateWhen(page)).toBe(when);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      // J is Next; at a selected day it starts a title as well.
      await clickDay(page, "2026-10-21");
      await page.locator(openPopover).waitFor();
      await page.keyboard.type("jour fixe");
      expect(
        await page
          .locator(openPopover)
          .getByRole("textbox", { name: /^(Title|Titel)$/ })
          .inputValue(),
      ).toBe("jour fixe");
      // Once the quick create closed, J pages again.
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      await page.keyboard.press("j");
      await page.waitForFunction(() => document.querySelector(".k2b-calendar-header__title > span")?.textContent?.startsWith("November"));
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: a drag selects a range, the quick create opens at it with the focus, Escape cancels, and Enter saves one all-day event", async () => {
    const page = await open(desktop);
    try {
      created.length = 0;
      await dragDays(page, "2026-10-19", "2026-10-21");
      expect(await selectedDays(page)).toEqual(["2026-10-19", "2026-10-20", "2026-10-21"]);
      await page.locator(openPopover).waitFor();
      // At the day where the drag ended, below it or above it.
      const popover = await box(page, openPopover);
      const end = await cellBox(page, "2026-10-21");
      const besideEnd = Math.abs(popover.y - end.bottom) <= 8 || Math.abs(popover.y + popover.height - end.top) <= 8;
      expect({ besideEnd, overlapsHorizontally: popover.x < end.right && popover.x + popover.width > end.left }).toEqual({
        besideEnd: true,
        overlapsHorizontally: true,
      });
      expect(await focusedDay(page)).toBe("INPUT");
      expect(await page.locator(openPopover).getAttribute("aria-label")).toBe("New entry");
      expect(await page.locator(`${openPopover} [role='radio'][aria-checked='true']`).innerText()).toBe("All day");
      expect(await quickCreateWhen(page)).toBe("Mon, Oct 19 – Wed, Oct 21 · all day");
      await shoot(page, "quick-create-en");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      expect(await selectedDays(page)).toEqual(["2026-10-19", "2026-10-20", "2026-10-21"]);
      expect(created).toEqual([]);

      await dragDays(page, "2026-10-26", "2026-10-28");
      await page.locator(openPopover).waitFor();
      await page.keyboard.type("Booth crew briefing");
      await page.keyboard.press("Enter");
      await waitFor(() => created.length === 1, "the create request");
      expect(created[0]).toMatchObject({
        title: "Booth crew briefing",
        allDay: true,
        startsAt: at(10, 26, "00:00"),
        endsAt: at(10, 29, "00:00"),
        columnId: "Col001",
      });
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: dragging a deadline to another day keeps an all-day deadline a date and a timed one its time", async () => {
    const items = [
      ...sample,
      { ...base, id: "Label1", title: "Print the labels", deadline: "2026-10-21", deadlineAllDay: true, columnId: "Col001" },
    ];
    // Each move starts on a page of its own: the refresh after a move redraws the chips, and a drag that starts
    // during that redraw grabs a chip that is being replaced.
    const drag = async (itemId: string, to: string) => {
      const page = await open(desktop, { items });
      try {
        patched.length = 0;
        await page.locator(`[data-space-item-id="${itemId}"]`).first().waitFor();
        const chip = await box(page, `[data-space-item-id="${itemId}"]`);
        // Within the same week row, away from the edges where the month scrolls while dragging.
        const end = await emptyPoint(page, to);
        await page.mouse.move(chip.x + chip.width / 2, chip.y + chip.height / 2);
        await page.mouse.down();
        await page.mouse.move(chip.x + chip.width / 2 + 12, chip.y + chip.height / 2, { steps: 2 });
        await page.mouse.move(end.x, end.y, { steps: 6 });
        await page.mouse.up();
        await waitFor(() => patched.length === 1, `the move of ${itemId}`);
        return patched[0];
      } finally {
        await page.context().close();
      }
    };
    expect(await drag("Label1", "2026-10-22")).toEqual({
      itemId: "Label1",
      body: { deadline: "2026-10-22", startsAt: null, endsAt: null, allDay: false },
    });
    expect(await drag("Recap1", "2026-10-24")).toEqual({
      itemId: "Recap1",
      body: { deadline: at(10, 24, "17:00"), startsAt: null, endsAt: null, allDay: false },
    });
  }, 60_000);

  test("desktop: a right-click opens the day's menu; it keeps a selection it lands in, creates through the quick create, and opens the day", async () => {
    const page = await open(desktop);
    try {
      created.length = 0;
      await clickDay(page, "2026-10-19");
      await clickDay(page, "2026-10-21", { modifiers: "Shift" });
      await clickDay(page, "2026-10-20", { button: "right" });
      const menu = page.locator(".k2b-context-menu[role='menu']");
      await menu.waitFor();
      // The menu heads its entries with the days; the label shows in small capitals.
      expect((await menu.innerText()).toLowerCase()).toContain("oct 19 – oct 21 · 3 days");
      expect(await menuEntries(page)).toEqual([
        "New event",
        "New all-day event",
        "New task with deadline",
        "Open day",
        "Open week",
        "Clear selection",
      ]);
      expect(await selectedDays(page)).toEqual(["2026-10-19", "2026-10-20", "2026-10-21"]);
      // New event over several days creates one all-day event, as N and a drag do.
      await menu.getByRole("menuitem", { name: "New event", exact: true }).click();
      await page.locator(openPopover).waitFor();
      expect(await page.locator(`${openPopover} [role='radio'][aria-checked='true']`).innerText()).toBe("All day");
      expect(await quickCreateWhen(page)).toBe("Mon, Oct 19 – Wed, Oct 21 · all day");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      await clickDay(page, "2026-10-20", { button: "right" });
      await menu.waitFor();
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });

      // Outside the selection, the menu selects the day it opened on.
      await clickDay(page, "2026-10-14", { button: "right" });
      await menu.waitFor();
      expect(await selectedDays(page)).toEqual(["2026-10-14"]);
      expect(await menuEntries(page)).toEqual(["New event", "New all-day event", "New task with deadline", "Open day", "Open week"]);
      await shoot(page, "context-menu-en");
      await menu.getByRole("menuitem", { name: "New task with deadline" }).click();
      await page.locator(openPopover).waitFor();
      expect(await page.locator(`${openPopover} [role='radio'][aria-checked='true']`).innerText()).toBe("Task");
      expect(await quickCreateWhen(page)).toBe("due Wed, Oct 14");
      const buttons = await page
        .locator(`${openPopover} .sp-qc-foot button`)
        .evaluateAll((nodes) => nodes.map((button) => button.getBoundingClientRect().top));
      expect(Math.max(...buttons) - Math.min(...buttons)).toBeLessThanOrEqual(1);
      // The save answers only after the person moved on to another day: its late close leaves the focus there.
      const held = Promise.withResolvers<void>();
      let saving = false;
      await page.route("**/api/spaces/Space1/items", async (route) => {
        if (route.request().method() === "POST") {
          saving = true;
          await held.promise;
        }
        await route.continue();
      });
      await page.keyboard.type("Print the price list");
      await page.keyboard.press("Enter");
      await waitFor(() => saving, "the held create request");
      await page.locator(day("2026-10-27")).focus();
      held.resolve();
      await waitFor(() => created.length === 1, "the create request");
      expect(created[0]).toMatchObject({ title: "Print the price list", deadline: "2026-10-14" });
      expect(created[0]!.startsAt).toBeUndefined();
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      expect(await focusedDay(page)).toBe("2026-10-27");

      // The keyboard opens the same menu at the focused day; Escape gives the day the focus back, where the arrows go on.
      await page.keyboard.press("Shift+F10");
      await menu.waitFor();
      expect(await selectedDays(page)).toEqual(["2026-10-27"]);
      const opened = await box(page, ".k2b-context-menu[role='menu']");
      const cell = await cellBox(page, "2026-10-27");
      expect(opened.x >= cell.left && opened.x <= cell.right).toBe(true);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      expect(await focusedDay(page)).toBe("2026-10-27");
      await page.keyboard.press("ArrowRight");
      expect(await selectedDays(page)).toEqual(["2026-10-28"]);
      // Open day goes to the day view.
      await page.keyboard.press("Shift+F10");
      await menu.waitFor();
      await menu.getByRole("menuitem", { name: "Open day" }).click();
      await page.waitForURL(/cv=day&cd=2026-10-28/);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: the view is a quiet value menu that keeps the width of its longest view", async () => {
    const page = await open(desktop);
    try {
      const width = async () => (await page.locator(".sp-cal-view").boundingBox())!.width;
      const month = await width();
      expect(await page.locator(".k2b-calendar-header").getByRole("button", { name: "Month", exact: true }).count()).toBe(1);
      await chooseView(page, "Day");
      await page.waitForURL(/cv=day/);
      await page.locator(".k2b-calendar-header").getByRole("button", { name: "Day", exact: true }).waitFor();
      expect(await width()).toBe(month);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: the views open at the selected day, the week number opens its week, and Page Down aligns the next month with the keys", async () => {
    const page = await open(desktop);
    try {
      await clickDay(page, "2026-10-16");
      expect(await page.locator('[data-week-key="2026-09-28"] .k2b-calendar-month__week-link').getAttribute("aria-label")).toBe(
        "Week 40, open week",
      );
      expect(await page.locator('[data-week-key="2026-10-12"] .k2b-calendar-month__week-link').getAttribute("href")).toContain(
        "cv=week&cd=2026-10-12",
      );

      await page.keyboard.press("Escape");
      await page.keyboard.press("PageDown");
      await page.waitForURL(/cd=2026-11-16/);
      await page.waitForFunction(
        () => document.querySelector("[aria-selected='true']")?.getAttribute("data-calendar-day-key") === "2026-11-16",
      );
      expect(await focusedDay(page)).toBe("2026-11-16");
      await alignedFirst(page, "2026-11-01");
      // The arrows leave the shown month the same way.
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowUp");
      expect(await selectedDays(page)).toEqual(["2026-10-26"]);
      // From a day the other month lacks, Page Up lands on that month's last day: October 31 shows in November's grid.
      await clickDay(page, "2026-10-31");
      await page.keyboard.press("Escape");
      await page.keyboard.press("PageUp");
      await page.waitForURL(/cd=2026-09-30/);
      await page.waitForFunction(
        () => document.querySelector("[aria-selected='true']")?.getAttribute("data-calendar-day-key") === "2026-09-30",
      );
      // The page's view menu opens another view at the selected day.
      await clickDay(page, "2026-09-16");
      await page.keyboard.press("Escape");
      await chooseView(page, "Day");
      await page.waitForURL(/cv=day&cd=2026-09-16/);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: a long event is one bar per week row, torn where a row cuts it, with the date it continues to where it fits", async () => {
    const page = await open(desktop);
    try {
      const setup = await bars(page, "Setup1");
      expect(setup.map(({ label, before, after }) => ({ label, before, after }))).toEqual([
        { label: "Fair setup, October 7 to October 13", before: false, after: true },
        { label: "Fair setup, October 7 to October 13", before: true, after: false },
      ]);
      expect(await hints(page, "Setup1")).toEqual([["end:until 13"], ["start:from 7"]]);
      // Wednesday to the row's end, then Monday and Tuesday of the next row.
      const [first, second] = setup;
      expect(Math.abs(first!.left - (await cellBox(page, "2026-10-07")).left)).toBeLessThanOrEqual(6);
      expect(Math.abs(first!.right - (await cellBox(page, "2026-10-11")).right)).toBeLessThanOrEqual(2);
      expect(Math.abs(second!.left - (await cellBox(page, "2026-10-12")).left)).toBeLessThanOrEqual(2);
      expect(Math.abs(second!.right - (await cellBox(page, "2026-10-13")).right)).toBeLessThanOrEqual(6);
      // The bar keeps its lane on each of its days: the task on Thursday sits below it.
      const badge = (await bars(page, "Badge1"))[0]!;
      expect(badge.top).toBeGreaterThan(first!.bottom);

      const trip = await bars(page, "Trip01");
      expect(trip).toHaveLength(1);
      expect(trip[0]!.label).toMatch(/^Trip to Hamburg, October 20.*09:00.* to October 22.*05:00/);
      expect(await hints(page, "Trip01")).toEqual([[]]);

      // Across the month's end the bar tears only at the week wrap, with both rows already loaded.
      const autumn = await bars(page, "Break1");
      expect(autumn.map(({ before, after }) => ({ before, after }))).toEqual([
        { before: false, after: true },
        { before: true, after: false },
      ]);
      expect(autumn[0]!.label).toBe("Autumn break, October 29 to November 3");
      expect(await hints(page, "Break1")).toEqual([["end:until Nov 3"], ["start:from 29"]]);

      // (Narrow days that drop a hint are a phone's; there the compact month stands in for the grid, mockup v7.)
      await page.setViewportSize({ width: 1440, height: 900 });
      viewRequests.length = 0;
      await page.locator('.k2b-calendar-header__nav-button[aria-label="Next"]').click();
      await page.waitForURL(/cd=2026-11/);
      await page.waitForFunction(() => document.querySelectorAll('[data-space-item-id="Break1"]').length === 2);
      const november = await bars(page, "Break1");
      expect(november.map(({ before, after }) => ({ before, after }))).toEqual([
        { before: false, after: true },
        { before: true, after: false },
      ]);
      expect(Math.abs(november[1]!.right - (await cellBox(page, "2026-11-03")).right)).toBeLessThanOrEqual(6);
      await page.waitForFunction(() => document.querySelectorAll('[data-space-item-id="Break1"] .k2b-calendar-event__hint').length === 2);
      expect(await hints(page, "Break1")).toEqual([["end:until 3"], ["start:from Oct 29"]]);
      await shoot(page, "month-end-en");
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: each cell draws as many entries as fit, +N counts only the rest and lists the day, and resizing never moves the grid", async () => {
    const page = await open(desktop);
    try {
      const counts = await dayOverflow(page, "2026-10-15");
      expect(counts.drawn).toBeGreaterThan(0);
      expect(counts.drawn + counts.more).toBe(6);
      expect(counts.label).toBe(`+${counts.more} more on Thursday, October 15, 2026`);
      // A day beside the crowded one keeps its rows: only the crowded day gives a row to "+N".
      expect(await dayOverflow(page, "2026-10-12")).toEqual({ drawn: 2, more: 0, label: null });
      const shape = await gridShape(page);
      expect(new Set(shape.rows).size).toBe(1);
      expect(shape.misplaced).toEqual([]);
      expect(shape.trackHeight).toBe(shape.weeksHeight);
      expect(shape.columns).toHaveLength(7);

      // Six rows at their least height of 5rem.
      await page.setViewportSize({ width: 1440, height: 560 });
      await page.waitForFunction((drawn) => {
        const cell = document.querySelector('[data-calendar-day-key="2026-10-15"]')!;
        return (
          Array.from(cell.querySelectorAll(".k2b-calendar-month__segment")).filter((segment) => segment.getClientRects().length > 0)
            .length < drawn
        );
      }, counts.drawn);
      const small = await dayOverflow(page, "2026-10-15");
      expect(small.drawn).toBeLessThan(counts.drawn);
      expect(small.drawn + small.more).toBe(6);
      const smallShape = await gridShape(page);
      expect(new Set(smallShape.rows).size).toBe(1);
      expect(smallShape.misplaced).toEqual([]);
      expect(smallShape.trackHeight).toBe(smallShape.weeksHeight);
      expect(smallShape.columns).toEqual(shape.columns);

      await page.setViewportSize({ width: 1440, height: 1300 });
      await page.waitForFunction(drawsNoMore, "2026-10-15");
      expect(await dayOverflow(page, "2026-10-15")).toEqual({ drawn: 6, more: 0, label: null });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForFunction(drawsMore, "2026-10-15");
      // the stylesheet shows "+N" at once; the month finishes its own work after the resize before a click opens the list
      await settled(page);
      await page.locator(`${day("2026-10-15")} .k2b-calendar-month__more:visible`).click();
      await page.locator(openPopover).waitFor();
      expect(await popoverState(page)).toEqual({ kind: "day", quiet: false });
      const listed = await page
        .locator(`${openPopover} [data-calendar-event]`)
        .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-space-item-id")));
      expect(listed).toEqual(["Crowd1", "Crowd2", "Crowd3", "Crowd5", "Crowd6", "Crowd4"]);
      expect(await page.locator(openPopover).getByRole("link", { name: "Open day" }).getAttribute("href")).toContain(
        "cv=day&cd=2026-10-15",
      );
      await shoot(page, "more-popover-en");
      await page.keyboard.press("Escape");
      expect(await isOpen(page, openPopover)).toBe(false);

      // Space lists the focused day, and New event there opens the quick create.
      await page.locator(day("2026-10-23")).focus();
      await page.keyboard.press(" ");
      await page.locator(openPopover).waitFor();
      expect(await page.locator(`${openPopover} .k2b-calendar-day-list__title`).innerText()).toBe("Friday, October 23, 2026");
      await page.locator(openPopover).getByRole("button", { name: "New event" }).click();
      await page.waitForFunction(
        () => document.querySelector<HTMLElement>(".k2b-calendar-popover:popover-open")?.dataset.kind === "create",
      );
      expect(await focusedDay(page)).toBe("INPUT");
    } finally {
      await page.context().close();
    }
  }, 60_000);

  // #4487: the page's first HTML carries only the days the month shows, and of a crowded day only what its cell can draw
  // at any height; the browser loads the window's other entries once it took over, and nothing on screen moves.
  test("desktop: a first picture counts a crowded day's left-out entries in +N, lists the whole day, and fills the window without moving the grid", async () => {
    const busy = Array.from({ length: 24 }, (_, index) =>
      event(`Busy${String(index).padStart(2, "0")}`, `Booth shift ${index + 1}`, 21, "08:00", "09:00"),
    );
    let release: () => void = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    blockRequests.length = 0;
    blockGate = () => gate;
    const count = '[data-k2-part="FilterBar"] [data-slot="end"] > span:first-child';
    const page = await open(desktop, { items: [...sample, ...busy], firstPicture: true });
    try {
      // the browser asks for the whole window at once, before anyone scrolls
      await waitFor(() => blockRequests.length > 0, "the window behind the first picture");
      expect(blockRequests[0]!.searchParams.get("includeTray")).toBe("false");
      const first = await dayOverflow(page, "2026-10-21");
      expect(first.drawn).toBeGreaterThan(0);
      expect(first.drawn + first.more).toBe(busy.length);
      const shape = await gridShape(page);
      const shownCount = await page.locator(count).innerText();
      await shoot(page, "first-picture-1440");
      // "+N" lists the whole day once the window is in
      await page.locator(`${day("2026-10-21")} .k2b-calendar-month__more:visible`).click();
      await page.locator(openPopover).waitFor();
      release();
      // every shift and the trip that runs over the day
      await page.waitForFunction(
        (total) => document.querySelectorAll(".k2b-calendar-popover:popover-open [data-calendar-event]").length === total,
        busy.length + 1,
      );
      expect(
        await page
          .locator(`${openPopover} [data-calendar-event]`)
          .evaluateAll((elements) => elements.filter((element) => element.getAttribute("data-space-item-id")?.startsWith("Busy")).length),
      ).toBe(busy.length);
      await page.keyboard.press("Escape");
      await settled(page);
      expect(await dayOverflow(page, "2026-10-21")).toEqual(first);
      expect(await gridShape(page)).toEqual(shape);
      expect(await page.locator(count).innerText()).toBe(shownCount);
      expect(blockRequests).toHaveLength(1);
      // the whole window draws what the first picture drew: what the month showed before #4487
      await shoot(page, "first-picture-1440-whole");
    } finally {
      blockGate = null;
      release();
      await page.context().close();
    }
  }, 60_000);

  test("phone at 390px: the day view's first picture carries its whole day, and the month's agenda lists its days whole", async () => {
    const busy = Array.from({ length: 12 }, (_, index) =>
      event(`Lane${String(index).padStart(2, "0")}`, `Interview ${index + 1}`, 9, "11:00", "12:00"),
    );
    const hold = () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((done) => {
        release = done;
      });
      blockRequests.length = 0;
      blockServed = 0;
      blockGate = () => gate;
      return () => release();
    };
    let release = hold();
    const dayPage = await open(phone, { items: [...sample, ...busy], firstPicture: true, href: monthHref("2026-10-09", "day") });
    try {
      await waitFor(() => blockRequests.length > 0, "the window behind the first picture");
      // the day counts no left-out entry: a cut would narrow the lanes once the window is in
      expect(await dayPage.locator("[data-day-overflow]").count()).toBe(0);
      const before = await box(dayPage, '[data-space-item-id="Lane01"]');
      await shoot(dayPage, "first-picture-390-day");
      release();
      await waitFor(() => blockServed > 0, "the window");
      await settled(dayPage);
      expect(await box(dayPage, '[data-space-item-id="Lane01"]')).toEqual(before);
    } finally {
      release();
      await dayPage.context().close();
    }
    // the month on the phone lists the chosen day to its week's end: every entry of those days is in the first HTML
    release = hold();
    const monthPage = await open(phone, { items: [...sample, ...busy], firstPicture: true });
    try {
      await waitFor(() => blockRequests.length > 0, "the window behind the first picture");
      expect(await monthPage.locator(".sp-cal-phone a.xp-t", { hasText: "Interview" }).count()).toBe(busy.length);
      await shoot(monthPage, "first-picture-390-month");
    } finally {
      blockGate = null;
      release();
      await monthPage.context().close();
    }
  }, 60_000);

  test("phone in German: the filter bar is one line with its sheet, and the compact month stands below it", async () => {
    const page = await open(phone, { locale: "de" });
    try {
      // The whole period title fits beside Today, the arrows and the symbols (mockup v7, "Phone").
      expect(await periodTitle(page)).toEqual({ text: "Oktober 2026", whole: true });
      const parts = await page.evaluate(() =>
        Array.from(document.querySelector(".k2b-content-calendar")!.children, (child) => child.className.split(" ")[0]),
      );
      expect(parts).toEqual(["k2b-calendar-header", "k2b-calendar-body"]);
      // A symbol without words says its label in the page's tip, which reads `aria-label`; hidden words inside the
      // symbol name it for a screen reader only.
      const labels = (symbols: Element[]) => symbols.map((symbol) => symbol.getAttribute("aria-label"));
      expect(await page.locator(".sp-cal-pnav [data-k2-tip]").evaluateAll(labels)).toEqual(["Zurück", "Weiter"]);
      expect(await page.locator('[data-k2-tip=""]').evaluateAll(labels)).not.toContain(null);
      // The filter bar is one line inside the calendar's header; its first button opens the sheet with every filter.
      const bar = await box(page, '[data-k2-part="FilterBar"]');
      const header = await box(page, ".k2b-calendar-header");
      expect(bar.height).toBeLessThanOrEqual(56);
      expect(bar.y >= header.y && bar.y + bar.height <= header.y + header.height).toBe(true);
      await filterBar(page).getByRole("button", { name: "Filter", exact: true }).tap();
      const filters = page.getByRole("dialog", { name: "Filter" });
      await filters.waitFor();
      for (const name of ["Art", "Zuständigkeit", "Priorität", "Status", "Tags"])
        expect(await filters.getByRole("button", { name: new RegExp(`^${name}`) }).count()).toBe(1);
      await page.keyboard.press("Escape");
      await filters.waitFor({ state: "detached" });
      // Title and Today share the calendar's first row; New event is the page's main button.
      const middle = async (selector: string) => {
        const found = await box(page, selector);
        return Math.round(found.y + found.height / 2);
      };
      // The phone's own Today and title (the month's grid is not shown there) share the row.
      const title = await middle(".sp-cal-ptitle");
      expect(Math.abs((await middle(".sp-cal-ptoday")) - title)).toBeLessThanOrEqual(2);
      expect(await page.locator('[data-k2-workspace] > .k2-btn[data-variant="primary"]').getByText("Neuer Termin").isVisible()).toBe(true);
      // Nothing in the calendar's header leaves it, and the page never scrolls sideways.
      const overflow = await page.evaluate(() => {
        const header = document.querySelector(".k2b-calendar-header")!.getBoundingClientRect();
        return Array.from(document.querySelectorAll(".k2b-calendar-header a, .k2b-calendar-header button")).filter((element) => {
          const rect = element.getBoundingClientRect();
          if (rect.width === 0) return false;
          return rect.right > header.right + 0.5 || rect.left < header.left - 0.5;
        }).length;
      });
      expect(overflow).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

      // The grid's taps, quick create and bars stay with wider screens; the phone shows the compact month (mockup v7).
      expect(await page.locator(".sp-cal-phone .sp-cal-pd").count()).toBe(42);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("phone: the longest month names stand whole beside Today, the arrows and the row's buttons", async () => {
    // "October 2026" always fit; the widest names of both languages ended in "…", in the month and in the day view.
    const cases = [
      ["en", 9, "month", "September 2026"],
      ["de", 9, "month", "September 2026"],
      ["de", 12, "month", "Dezember 2026"],
      ["en", 9, "day", "September 2026"],
      ["de", 9, "day", "September 2026"],
      ["de", 12, "day", "Dezember 2026"],
    ] as const;
    const shown: unknown[] = [];
    for (const [locale, month, view] of cases) {
      const visit = { ...base, id: "Visit1", title: "Visit", startsAt: at(month, 9, "09:00"), endsAt: at(month, 9, "10:00") };
      const page = await open(phone, { locale, href: monthHref(`2026-${String(month).padStart(2, "0")}-09`, view), items: [visit] });
      try {
        shown.push([locale, month, view, await periodTitle(page)]);
      } finally {
        await page.context().close();
      }
    }
    expect(shown).toEqual(cases.map(([locale, month, view, text]) => [locale, month, view, { text, whole: true }]));
  }, 60_000);

  test("every view keeps the filter bar inside its own header; light screenshots of each on a desktop and a phone", async () => {
    for (const [name, view, locale, href] of [
      ["desktop-1440-de", desktop, "de", monthHref()],
      ["phone-390-de", phone, "de", monthHref()],
      ["desktop-1440-en", desktop, "en", monthHref()],
      ["laptop-1100-de", { width: 1100, height: 800, touch: false }, "de", monthHref()],
      ["tablet-900-de", { width: 900, height: 900, touch: false }, "de", monthHref()],
      ["desktop-1440-de-week", desktop, "de", monthHref("2026-10-09", "week")],
      ["desktop-1440-de-day", desktop, "de", monthHref("2026-10-09", "day")],
      ["phone-390-de-week", phone, "de", monthHref("2026-10-09", "week")],
    ] as const) {
      const page = await open(view, { locale, href, scale: 2 });
      try {
        const bar = await box(page, '[data-k2-part="FilterBar"]');
        const header = await box(page, ".k2b-calendar-header");
        expect({
          name,
          ...(await filterBarLines(page)),
          inside: bar.y >= header.y && bar.y + bar.height <= header.y + header.height,
          sideways: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        }).toEqual({ name, oneRowOrEndBelow: true, endBesideWhenRoom: true, inside: true, sideways: 0 });
        await shoot(page, name);
        if (!href.includes("cv=month") || view === phone) continue;
        // The torn end of the setup bar, where it leaves its first week row.
        const first = (await bars(page, "Setup1"))[0]!;
        await page.screenshot({
          path: join(shots, `${name}-torn-end.png`),
          clip: { x: Math.max(0, first.right - 120), y: first.top - 12, width: 132, height: first.bottom - first.top + 24 },
        });
      } finally {
        await page.context().close();
      }
    }
  }, 120_000);
});
