import { old } from "../../../../../../../../../packages/ui/tmp-variants";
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


test.skipIf(browserName !== "webkit")("tmp month step", async () => {
  const now = css; const main = old(css);
  console.log("css", now.length, main.length);
  const out: Record<string, string[]> = { main: [], now: [] };
  for (let pass = 0; pass < 3; pass++) for (const [name, text] of [["main", main], ["now", now]] as const) {
    css = text;
    const page = await open(desktop);
    for (let step = 1; step <= 3; step++) {
      const month = new Date(Date.UTC(2026, 9 + step, 1)).toISOString().slice(0, 7);
      const held = await page.evaluate(async () => {
        const button = document.querySelector<HTMLElement>('.k2b-calendar-header__nav-button[aria-label="Next"]')!;
        const start = performance.now(); let last = start; let gap = 0;
        button.click(); void document.body.offsetHeight; const sync = performance.now() - start;
        while (last - start < 1500) { await new Promise((r) => setTimeout(r, 0)); const t = performance.now(); gap = Math.max(gap, t - last); last = t; }
        return [sync, gap].map((x) => x.toFixed(0)).join("/");
      });
      await page.waitForURL(new RegExp(`cd=${month}`));
      await alignedFirst(page, `${month}-01`);
      out[name]!.push(held);
    }
    await page.context().close();
  }
  console.log("MONTH click with layout / longest hold in ms:", JSON.stringify(out));
}, 240_000);
