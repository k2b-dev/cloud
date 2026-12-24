import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Locator, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { CalendarItem, SpaceColumn, SpaceItemAssignee, SpaceTag } from "@/contracts";
import { browserName, hoverInPlace, launchBrowser, settled } from "../../../../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../../../../packages/ui/test/ssr-test-plugin";
import { defaultFilter } from "../filter/types";
import { buildSpacesItemLinkBaseUrl } from "../workspace/workspace-types";
import { calendarPersonColor } from "./colors";
import { parseCalendarRoute } from "./filter";
import { calendarWindow } from "./range";

// Whether a color choice moves anything is a layout question, so the calendar route renders on the server and then
// runs its real island bundle in a real browser, as the workspace page does. The island bundle resolves Solid from
// its root, so the scratch root sits inside this package's dependencies.
const packageCache = resolve(import.meta.dir, "../../../../../node_modules/.cache");
mkdirSync(packageCache, { recursive: true });
const root = mkdtempSync(join(packageCache, "spaces-calendar-browser-"));
const workspaceDir = resolve(import.meta.dir, "../workspace");
registerSsrTestPlugin({ dev: false, verbose: false, rootDir: root, componentRoots: [workspaceDir] });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: CalendarFixture, calendarItemDetail } = await import("./calendar.browser-fixture");

const ui = resolve(import.meta.dir, "../../../../../../../../../packages/ui/dist");
const styleEntries = [
  resolve(import.meta.dir, "../../../../styles/app.css"),
  resolve(import.meta.dir, "../../../../../../../../../packages/cloud/src/styles/global.css"),
];
/** Light screenshots of the scenarios, kept for review like the Kanban suite's. */
const shots = join(tmpdir(), "spaces-calendar-colors", browserName);

// Invented demo data: a team planning a spring fair in October 2026.
const columns: SpaceColumn[] = [
  { id: "Col001", spaceId: "Space1", name: "To do", color: "#6b7280", rank: "1", isDone: false },
  { id: "Col002", spaceId: "Space1", name: "In progress", color: "#3b82f6", rank: "2", isDone: false },
  { id: "Col003", spaceId: "Space1", name: "Review", color: "#f59e0b", rank: "3", isDone: false },
  { id: "Col004", spaceId: "Space1", name: "Done", color: "#22c55e", rank: "4", isDone: true },
];
const tag = (id: string, name: string, color: string): SpaceTag => ({ id, spaceId: "Space1", name, color });
const fair = tag("Tag001", "Fair", "#8b5cf6");
const press = tag("Tag002", "Press", "#ec4899");
const logistics = tag("Tag003", "Logistics", "#0ea5e9");
const volunteers = tag("Tag004", "Volunteers", "#22c55e");
const tags = [fair, logistics, press, volunteers];
const person = (id: string, displayName: string): SpaceItemAssignee => ({ id, kind: "user", displayName, avatarHash: null });
const robin = person("11111111-1111-4111-8111-111111111111", "Robin Example");
const kim = person("22222222-2222-4222-8222-222222222222", "Kim Example");
const alex = person("33333333-3333-4333-8333-333333333333", "Alex Doe");

const base = (id: string, title: string, patch: Partial<CalendarItem>): CalendarItem => ({
  id,
  spaceId: "Space1",
  spaceName: "Spring fair",
  spaceColor: "#8b5cf6",
  title,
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
  columnId: "Col001",
  assignees: [],
  activeBlockerCount: 0,
  ...patch,
});
const event = (id: string, title: string, day: number, from: string, to: string, patch: Partial<CalendarItem> = {}) =>
  base(id, title, {
    startsAt: `2026-10-${String(day).padStart(2, "0")}T${from}:00.000Z`,
    endsAt: `2026-10-${String(day).padStart(2, "0")}T${to}:00.000Z`,
    columnId: "Col002",
    ...patch,
  });
const task = (id: string, title: string, day: number, patch: Partial<CalendarItem> = {}) =>
  base(id, title, { deadline: `2026-10-${String(day).padStart(2, "0")}T00:00:00.000Z`, allDay: true, ...patch });
const items: CalendarItem[] = [
  event("Item01", "Kickoff with the town office", 5, "09:00", "10:30", { tags: [fair], assignees: [robin] }),
  task("Item02", "Order banners", 6, { priority: "high", tags: [fair], assignees: [robin], columnId: "Col002" }),
  event("Item03", "Stand layout walk", 7, "14:00", "15:30", { tags: [logistics, fair], assignees: [kim] }),
  task("Item04", "Send the press kit", 9, { priority: "urgent", tags: [press], assignees: [alex] }),
  task("Item05", "Confirm the stage rental", 12, { priority: "medium", tags: [logistics], assignees: [kim], columnId: "Col003" }),
  event("Item06", "Press call", 13, "10:00", "11:00", { tags: [press], assignees: [alex], priority: "high" }),
  task("Item07", "Book the cleaning crew", 13, { priority: "low" }),
  event("Item08", "Volunteer briefing", 14, "15:00", "16:30", { tags: [volunteers, fair, press], assignees: [robin, kim] }),
  task("Item09", "Draft the volunteer schedule", 15, { priority: "medium", tags: [volunteers], assignees: [robin] }),
  task("Item10", "Print the badges", 15, { priority: "urgent", assignees: [kim], columnId: "Col003" }),
  event("Item11", "Team lunch", 16, "12:00", "13:00", { columnId: "Col001" }),
  task("Item12", "Collect insurance quotes", 20, { priority: "low", tags: [logistics] }),
  task("Item13", "Pay the deposit", 21, { priority: "high", columnId: "Col002" }),
  task("Item14", "Ask the bakery about a stand", 22, { priority: "medium", tags: [fair], assignees: [alex] }),
  event("Item15", "Sound check", 23, "16:00", "18:00", { tags: [logistics], assignees: [kim] }),
  base("Item16", "Spring fair", {
    startsAt: "2026-10-24T00:00:00.000Z",
    endsAt: "2026-10-25T00:00:00.000Z",
    allDay: true,
    tags: [fair, press, volunteers],
    columnId: "Col002",
  }),
  task("Item17", "Proofread the flyer", 26, { priority: "low", tags: [press], assignees: [kim] }),
  event("Item18", "Debrief", 28, "09:00", "10:00", { columnId: "Col002" }),
];

/** By default the URL names the calendar view, as after switching to it; `search` replaces the whole query. */
type Scenario = { locale: "en" | "de"; view: "week" | "month"; colorBy?: string; search?: string };
const query = (scenario: Scenario) =>
  scenario.search ?? `?view=calendar&cv=${scenario.view}&cd=2026-10-12${scenario.colorBy ? `&ccolor=${scenario.colorBy}` : ""}`;
/** The route as the workspace page renders it for a URL, with the island's base URL from the page's own builder. */
const serverBody = (url: URL, locale: "en" | "de") => {
  const dateConfig = { locale, timeZone: "UTC", weekStartsOn: url.searchParams.get("testWeekStarts") === "sun" ? 0 : 1 } as const;
  const route = parseCalendarRoute(url, dateConfig);
  // The view the route itself resolves, so an old link shows the fallback the page gives it.
  const { view } = route;
  return renderToString(() =>
    createComponent(CalendarFixture, {
      locale,
      space: { id: "Space1", name: "Project", color: "#15803d" },
      baseUrl: buildSpacesItemLinkBaseUrl({
        baseSpaceUrl: "/app/spaces/Space1",
        currentView: "calendar",
        filter: defaultFilter,
        hasViewOverride: url.searchParams.has("view"),
        calendarView: view,
        calendarDate: route.date,
        calendarFilter: route.filter,
        dateConfig,
      }),
      columns,
      tags,
      initialState: {
        view,
        date: route.date,
        filter: route.filter,
        range: calendarWindow(view === "year" ? "month" : view, new Date(route.date), dateConfig),
        items,
        tray: null,
        overdue: { total: 3, firstTitle: "Order banners" },
      },
      selectedItemId: url.searchParams.get("item") ?? "",
      dateConfig,
      canWrite: true,
      currentUserId: "99999999-9999-4999-8999-999999999999",
    }),
  );
};

let css = "";
let shortcutScript = "";
let server: ReturnType<typeof Bun.serve>;
const viewRequests: string[] = [];
let browser: Browser;

/**
 * The day the suite runs on, before the scenarios' items: an open task past its day is overdue and turns red, so the
 * server and the page share this clock instead of the real one.
 */
const CLOCK = Date.parse("2026-10-01T06:00:00Z");
/** Starts the page's wall clock at `at`; only `Date` changes, so timers and frames keep running. */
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

beforeAll(async () => {
  setSystemTime(new Date(CLOCK));
  const built = await Promise.all(styleEntries.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  css = [
    "@layer properties, theme, base, components, utilities;",
    ...(await Promise.all(built.map((build) => build.outputs[0]!.text()))),
  ].join("\n");
  // This fixture omits the shell. Mount its real dispatcher to verify the app's published ? command.
  const shortcutEntry = resolve(import.meta.dir, "calendar-shortcuts.fixture.ts");
  const shortcutBuild = await Bun.build({
    entrypoints: [shortcutEntry],
    files: {
      [shortcutEntry]: `import { attachTestCommandShortcuts } from "@k2b/cloud/browser/testing"; attachTestCommandShortcuts();`,
    },
    target: "browser",
  });
  if (!shortcutBuild.success) throw new AggregateError(shortcutBuild.logs, "Could not compile the shortcut dispatcher.");
  shortcutScript = await shortcutBuild.outputs[0]!.text();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/_ssr/")) return new Response(Bun.file(join(root, url.pathname)));
      if (url.pathname.startsWith("/ui/")) return new Response(Bun.file(join(ui, url.pathname.slice(4))));
      if (url.pathname === "/test-shortcuts.js") return new Response(shortcutScript, { headers: { "content-type": "text/javascript" } });
      if (url.pathname === "/api/spaces/workspace/view") {
        viewRequests.push(url.searchParams.get("href") ?? "");
        return Response.json({ message: "The color choice must not load calendar data" }, { status: 500 });
      }
      // The open item's detail, which the page asks for again when its address changes.
      const detail = /^\/api\/spaces\/Space1\/items\/([^/]+)\/detail$/.exec(url.pathname);
      const open = detail && items.find((item) => item.id === detail[1]);
      if (open) return Response.json(calendarItemDetail(open));
      if (url.pathname !== "/app/spaces/Space1") return new Response("Not found", { status: 404 });
      // The page renders what its URL asks for, as the workspace page does on a reload. Locale and theme travel in
      // headers, so the page URL is the real route that the calendar compares its own links with.
      const locale = request.headers.get("x-locale") === "de" ? "de" : "en";
      return new Response(pageHtml(url, locale, request.headers.get("x-theme") === "dark" ? "dark" : "light"), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });
  browser = await launchBrowser();
}, 120_000);

beforeEach(() => {
  viewRequests.length = 0;
});

afterAll(async () => {
  setSystemTime();
  await browser?.close();
  server?.stop(true);
});

const pageHtml = (url: URL, locale: "en" | "de", theme: "light" | "dark") =>
  `<!doctype html><html lang="${locale}" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<link rel="stylesheet" href="/ui/onest.css"><link rel="stylesheet" href="/ui/tabler.css"><style>${css}</style>` +
  "<style>solid-client,solid-island{display:contents}</style></head>" +
  // The workspace main area: a padded flex column the route fills.
  `<body class="k2b-ui" style="margin:0"><main class="k2-ui" data-k2-host-menu style="display:flex;flex-direction:column;height:100dvh;box-sizing:border-box">${serverBody(url, locale)}</main>` +
  `<script type="module" src="/test-shortcuts.js"></script><script type="module">document.querySelectorAll('solid-island').forEach((e)=>import('/_ssr/'+e.dataset.id+'.js'))</script></body></html>`;

type View = { width: number; height: number; touch: boolean };
const phone: View = { width: 390, height: 844, touch: true };
const desktop: View = { width: 1280, height: 900, touch: false };

const open = async (view: View, scenario: Scenario, theme: "light" | "dark" = "light") => {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-locale": scenario.locale, "x-theme": theme },
  });
  await context.addInitScript(pinPageClock, CLOCK);
  const page = await context.newPage();
  await page.goto(`${server.url}app/spaces/Space1${query(scenario)}`);
  await hydrated(page);
  return page;
};
/** The calendar arrows also hydrate in an empty week, where there is no event to click. */
const hydrated = async (page: Page) => {
  await page.evaluate(() => window.document.fonts.ready);
  await page.waitForFunction(
    () => Boolean((document.querySelector(".k2b-calendar-header__nav-button") as { $$click?: unknown } | null)?.$$click),
    undefined,
    { timeout: 15_000 },
  );
};

/** Every item's box, accent, and fill, and the boxes of the calendar's fixed parts, rounded to whole pixels. */
const layout = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return [rect.left, rect.top, rect.width, rect.height].map(Math.round);
    };
    const chips = Array.from(window.document.querySelectorAll<HTMLElement>("[data-calendar-event]"));
    return {
      header: box(window.document.querySelector(".k2b-calendar-header")!),
      toolbar: box(window.document.querySelector('[data-k2-part="FilterBar"]')!),
      calendar: box(window.document.querySelector(".k2b-content-calendar")!),
      items: chips.map((chip) => ({ title: chip.getAttribute("aria-label"), box: box(chip) })),
    };
  });
/**
 * The layout once the week view took its first place: it puts the shown week at the start of its strip as it mounts,
 * at once under the reduced motion these pages ask for. A loaded engine can run that late, so two equal samples prove
 * nothing; the place is taken when the strip has scrolled to the week.
 */
const settledLayout = async (page: Page) => {
  await page.waitForFunction(
    () => {
      const strip = window.document.querySelector<HTMLElement>(".k2b-calendar-week__scroll");
      return Boolean(strip && strip.scrollLeft > 0);
    },
    undefined,
    { timeout: 15_000 },
  );
  await settled(page);
  return layout(page);
};
type Look = { accent: string; fill: string; marker: boolean; flag: boolean; dots: number };
const looks = (page: Page): Promise<Record<string, Look>> =>
  page.evaluate(() =>
    Object.fromEntries(
      Array.from(window.document.querySelectorAll<HTMLElement>("[data-calendar-event]")).map((chip) => {
        const dots = chip.querySelector("[data-spaces-calendar-dots]");
        return [
          chip.dataset.spaceItemId,
          {
            accent: chip.style.getPropertyValue("--k2b-calendar-accent"),
            fill: getComputedStyle(chip).backgroundColor,
            marker: chip.dataset.display === "marker",
            flag: Boolean(chip.querySelector("[data-spaces-calendar-flag]")),
            dots: dots && getComputedStyle(dots).display !== "none" ? dots.children.length : 0,
          },
        ];
      }),
    ),
  );
/** The open menu: whether it needs scrolling, how many colours it offers, whether a label wraps, and whether it offers Reset. */
const openMenu = (page: Page) =>
  page.getByRole("menu").evaluate((menu) => {
    const labels = Array.from(menu.querySelectorAll<HTMLElement>("[role='menuitemradio'] .k2-mi-label"));
    const wrapped = labels.filter(
      (label) => label.getBoundingClientRect().height > Number.parseFloat(getComputedStyle(label).lineHeight) * 1.5,
    );
    return {
      scrolls: menu.scrollHeight > menu.clientHeight,
      choices: menu.querySelectorAll("[role='menuitemradio']").length,
      wrapped: wrapped.length,
      resets: Array.from(menu.querySelectorAll("[role='menuitem']")).filter((item) => /Reset|Zurücksetzen/.test(item.textContent ?? ""))
        .length,
    };
  });
/** The colour choice at the end of the page's filter bar, in words ("Tag ▾", mockup v7). */
const colorMenu = (page: Page) => page.locator(".sp-cal-color").getByRole("button");
/** Opens the colour choice and picks a colour by its visible label; choosing closes the menu. */
const chooseColor = async (page: Page, label: string) => {
  await colorMenu(page).click();
  await page.getByRole("menuitemradio", { name: label }).click();
  await page.getByRole("menu").waitFor({ state: "detached" });
  await settled(page);
};
const shoot = async (page: Page, name: string) => {
  mkdirSync(shots, { recursive: true });
  // Away from the items, so no hover tint shows in the picture.
  await page.mouse.move(0, 0);
  await settled(page);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

describe(`Spaces calendar colors in ${browserName}`, () => {
  for (const width of [1024, 1280, 1440])
    for (const locale of ["en", "de"] as const)
      test(`${width} ${locale}: the live week number is stable across the longest year-boundary title with a filter`, async () => {
        const page = await open(
          { ...desktop, width },
          { locale, view: "week", search: "?view=calendar&cv=week&cd=2026-12-28&cpriority=high" },
        );
        try {
          const head = page.locator(".k2b-calendar-header");
          const badge = head.locator(".sp-cal-week-label");
          const corner = page.locator(".k2b-calendar-week__corner");
          const prefix = locale === "de" ? "KW" : "W";
          await page.waitForFunction(
            () =>
              document.querySelector(".sp-cal-week-label")?.textContent ===
              document.querySelector(".k2b-calendar-week__corner")?.textContent,
          );
          expect(await badge.textContent()).toBe(`${prefix} 53`);
          const before = (await badge.boundingBox())!.x;
          const header = (await head.boundingBox())!;
          const group = (await head.locator(".sp-cal-group").boundingBox())!;
          expect(group.height).toBeLessThanOrEqual(52);
          const title = (await head.locator(".k2b-calendar-header__title").boundingBox())!;
          expect(title.width).toBeGreaterThan(0);
          expect(title.x + title.width).toBeLessThanOrEqual(before);
          const overflow = await head.locator("button:visible, .k2-stmt:visible, .sp-cal-exc:visible").evaluateAll((elements) =>
            elements.flatMap((element) => {
              const rect = element.getBoundingClientRect();
              const row = element.closest("header")!.getBoundingClientRect();
              return rect.left < row.left - 1 || rect.right > row.right + 1
                ? [[element.className, rect.left, rect.right, row.left, row.right]]
                : [];
            }),
          );
          expect(overflow).toEqual([]);
          if (width === 1024) {
            const active = head.getByRole("button", { name: "Filter", exact: true });
            expect(await active.locator("..").getAttribute("data-active")).toBe("");
          }
          expect(group.x + group.width).toBeLessThanOrEqual(header.x + header.width);
          await head.locator(".k2b-calendar-header__nav-button").last().click();
          await page.waitForFunction((label) => document.querySelector(".k2b-calendar-week__corner")?.textContent === label, `${prefix} 1`);
          expect(await badge.textContent()).toBe(await corner.textContent());
          expect(Math.abs((await badge.boundingBox())!.x - before)).toBeLessThanOrEqual(1);
        } finally {
          await page.context().close();
        }
      }, 60_000);

  test("Sunday-first: the head follows the first visible day rather than the focus day's week start", async () => {
    const page = await open(
      { ...desktop, width: 1440 },
      { locale: "de", view: "week", search: "?view=calendar&cv=week&cd=2026-12-28&testWeekStarts=sun" },
    );
    try {
      await settled(page);
      const scroll = page.locator(".k2b-calendar-week__scroll");
      await scroll.evaluate((element) => {
        const column = element.querySelector<HTMLElement>("[data-calendar-column]")!;
        element.scrollLeft += column.getBoundingClientRect().width;
      });
      await page.waitForFunction(() => document.querySelector(".k2b-calendar-week__corner")?.textContent === "KW 53");
      expect(await page.locator(".sp-cal-week-label").textContent()).toBe("KW 53");
      await page.waitForURL(/cd=2026-12-28/);
      expect(await page.locator(".sp-cal-week-label").textContent()).toBe(await page.locator(".k2b-calendar-week__corner").textContent());
    } finally {
      await page.context().close();
    }
  }, 60_000);

  for (const locale of ["en", "de"] as const)
    test(`${locale}: calendar shortcuts live in the page menu and return focus there`, async () => {
      const page = await open({ ...desktop, width: 1440 }, { locale, view: "week" });
      try {
        const label = locale === "de" ? "Tastenkürzel" : "Keyboard shortcuts";
        expect(await page.locator(".k2b-calendar-header").getByRole("button", { name: label, exact: true }).count()).toBe(0);
        const menu = page.getByRole("button", { name: locale === "de" ? "Space-Menü" : "Space menu", exact: true });
        await menu.focus();
        await page.keyboard.press("Enter");
        await page.getByRole("menuitem", { name: label, exact: true }).click();
        await page.getByRole("dialog", { name: label, exact: true }).waitFor();
        await page.keyboard.press("Escape");
        await page.getByRole("dialog", { name: label, exact: true }).waitFor({ state: "hidden" });
        expect(await menu.evaluate((button) => button === document.activeElement)).toBe(true);
        await page.keyboard.press("Shift+?");
        await page.getByRole("dialog", { name: label, exact: true }).waitFor();
        await page.keyboard.press("Escape");
        await page.getByRole("dialog", { name: label, exact: true }).waitFor({ state: "hidden" });
        expect(await menu.evaluate((button) => button === document.activeElement)).toBe(true);
      } finally {
        await page.context().close();
      }
    }, 60_000);

  test("a narrow pane keeps the period and three icon buttons visible with a full-width desktop outside it", async () => {
    const page = await open(desktop, { locale: "de", view: "month" });
    try {
      const host = page.locator(".sp-cal");
      const head = host.locator(".k2b-calendar-header");
      const view = head.locator(".sp-cal-view button");
      const color = head.locator(".sp-cal-color button");
      const filter = head.getByRole("button", { name: "Filter", exact: true });
      await view.focus();
      for (const width of [440, 390, 320]) {
        await host.evaluate((element, width) => {
          element.style.width = width + "px";
        }, width);
        await settled(page);
        await shoot(page, "toolbar-" + width);
        for (const action of [view, color, filter]) {
          expect(await action.getAttribute("data-icon-only")).toBe("");
          expect((await action.innerText()).trim()).toBe("");
        }
        expect(await view.getAttribute("aria-label")).toBe("Kalenderansicht: Monat");
        expect(await color.getAttribute("aria-label")).toBe("Tags (Farbe nach)");
        expect(await filter.locator('.ti-filter, [data-icon="filter"]').count()).toBe(1);
        const layout = await head.evaluate((header) => {
          const row = header.getBoundingClientRect();
          const boxes = Array.from(header.querySelectorAll("a, button"))
            .map((element) => element.getBoundingClientRect())
            .filter((box) => box.width > 0)
            .sort((a, b) => a.left - b.left);
          return {
            visible: boxes.length,
            titleFits: Array.from(header.querySelectorAll(".k2b-calendar-header__zoom")).some((e) => e.scrollWidth <= e.clientWidth),
            overflow: boxes.filter((box) => box.left < row.left - 1 || box.right > row.right + 1).map((box) => box.left),
            overlaps: boxes
              .filter((box, i) =>
                boxes.slice(0, i).some((other) => other.right > box.left + 1 && other.bottom > box.top + 1 && other.top < box.bottom - 1),
              )
              .map((box) => box.left),
          };
        });
        expect(layout.visible).toBe(8);
        expect(layout.overflow).toEqual([]);
        expect(layout.overlaps).toEqual([]);
        expect(layout.titleFits).toBe(true);
        await head.getByRole("link", { name: "3 überfällig" }).waitFor({ state: "visible" });
        expect(await view.evaluate((button) => button === document.activeElement)).toBe(true);
      }
      await filter.click();
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
      await host.evaluate((element) => element.style.removeProperty("width"));
      await settled(page);
      expect(await view.innerText()).toContain("Monat");
      expect(await color.innerText()).toContain("Tags");
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("phone: Filter is a named icon button and follows view and colour in Tab order", async () => {
    const page = await open(phone, { locale: "de", view: "week", search: "?view=calendar&cv=week&cd=2026-10-12&cpriority=high" });
    try {
      const head = page.locator(".k2b-calendar-header");
      const filter = head.getByRole("button", { name: "Filter", exact: true });
      expect(await filter.getAttribute("data-icon-only")).toBe("");
      expect((await filter.innerText()).trim()).toBe("");
      expect(await filter.locator("..").getAttribute("data-active")).toBe("");
      await filter.locator("..").locator("span[aria-hidden=true]").waitFor({ state: "visible" });
      expect(await filter.locator('.ti-filter, [data-icon="filter"]').count()).toBe(1);
      const view = head.locator(".sp-cal-view button");
      const color = head.getByRole("button", { name: "Tags (Farbe nach)", exact: true });
      expect(await view.getAttribute("data-icon-only")).toBe("");
      expect(await color.getAttribute("data-icon-only")).toBe("");
      await view.focus();
      await page.keyboard.press("Tab");
      expect(await color.evaluate((button) => button === document.activeElement)).toBe(true);
      await page.keyboard.press("Tab");
      expect(await filter.evaluate((button) => button === document.activeElement)).toBe(true);
      const viewBox = (await view.boundingBox())!;
      const filterBox = (await filter.boundingBox())!;
      expect(viewBox.x + viewBox.width).toBeLessThanOrEqual(filterBox.x);
      await filter.click();
      await page.getByRole("dialog").waitFor();
    } finally {
      await page.context().close();
    }
  }, 60_000);

  for (const locale of ["en", "de"] as const)
    test(`${locale} day: the day view and colouring by tags have distinct names`, async () => {
      const page = await open(
        { ...desktop, width: 1440 },
        {
          locale,
          view: "week",
          search: "?view=calendar&cv=day&cd=2026-10-12",
        },
      );
      try {
        const head = page.locator(".k2b-calendar-header");
        expect(await head.getByRole("button", { name: locale === "de" ? "Tag" : "Day", exact: true }).count()).toBe(1);
        const colour = head.getByRole("button", { name: locale === "de" ? "Tags (Farbe nach)" : "Tags (Color by)", exact: true });
        await colour.focus();
        await page.keyboard.press("Enter");
        await page.getByRole("menuitemradio", { name: "Tags", exact: true }).waitFor();
        await page.keyboard.press("Escape");
        expect(await colour.evaluate((button) => button === document.activeElement)).toBe(true);
      } finally {
        await page.context().close();
      }
    }, 60_000);

  for (const width of [1440, 390])
    for (const view of ["week", "month"] as const)
      for (const locale of ["en", "de"] as const)
        test(`${width} ${locale} ${view}: the calendar head has one view choice, distinct colour choice and overdue link`, async () => {
          const page = await open({ width, height: width === 390 ? 844 : 900, touch: width === 390 }, { locale, view });
          try {
            await settled(page);
            const head = page.locator(".k2b-calendar-header");
            const label = locale === "de" ? (view === "week" ? "Woche" : "Monat") : view === "week" ? "Week" : "Month";
            const views = head.locator(".sp-cal-view").getByRole("button");
            expect(await head.locator(".sp-cal-view button").count()).toBe(1);
            expect(await views.count()).toBe(1);
            if (width === 390) {
              expect(await views.getAttribute("aria-label")).toContain(label);
              expect(await head.locator(".sp-cal-color button").getAttribute("aria-label")).toContain(
                locale === "de" ? "Farbe nach" : "Color by",
              );
            } else expect(await views.textContent()).toContain(label);
            expect(await head.getByRole("button", { name: locale === "de" ? "Tag" : "Day", exact: true }).count()).toBe(0);
            const overdue = page.locator(width === 390 ? ".sp-cal-excl" : ".sp-cal-exc");
            await overdue.waitFor({ state: "visible" });
            expect(await overdue.textContent()).toContain(locale === "de" ? "3 überfällig" : "3 overdue");
            const target = new URL((await overdue.getAttribute("href"))!, page.url());
            expect(target.searchParams.get("view")).toBe("list");
            expect(target.searchParams.get("deadline")).toBe("overdue");
            if (width === 1440) {
              const group = await head.locator(".sp-cal-group").boundingBox();
              const header = await head.boundingBox();
              expect(group && header).toBeTruthy();
              expect(group!.width).toBeLessThanOrEqual(510);
              expect(header!.x + header!.width - group!.x - group!.width).toBeLessThanOrEqual(64);
              expect(await head.locator(".sp-cal-group").evaluate((element) => getComputedStyle(element).gap)).toBe("8px");
              const week = head.locator(".sp-cal-week-label");
              expect(await week.count()).toBe(view === "week" ? 1 : 0);
              if (view === "week") {
                expect(await week.textContent()).toBe(await page.locator(".k2b-calendar-week__corner").textContent());
                expect(await week.textContent()).toBe(locale === "de" ? "KW 42" : "W 42");
              }
              expect(
                await head.getByRole("button", { name: locale === "de" ? "Tastenkürzel" : "Keyboard shortcuts", exact: true }).count(),
              ).toBe(0);
              const colour = head.getByRole("button", { name: locale === "de" ? "Tags (Farbe nach)" : "Tags (Color by)", exact: true });
              await colour.waitFor({ state: "visible" });
              const count = head.locator('[data-slot="end"] > span:first-child');
              await count.waitFor({ state: "visible" });
              expect(await count.textContent()).toMatch(locale === "de" ? /\d+ Einträge/ : /\d+ entries/);
              const boxes = await head
                .locator(
                  '.sp-cal-exc, [data-slot="statements"] > span button:visible, [data-slot="end"] > span:first-child, .sp-cal-view, .sp-cal-color',
                )
                .evaluateAll((all) =>
                  all.map((element) => {
                    const r = element.getBoundingClientRect();
                    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
                  }),
                );
              expect(boxes.length).toBe(5);
              expect(boxes.every((box) => box.right <= width && box.right > box.left)).toBe(true);
              expect(Math.max(...boxes.map((box) => box.top)) < Math.min(...boxes.map((box) => box.bottom))).toBe(true);
              expect(boxes.map((box) => box.left)).toEqual(boxes.map((box) => box.left).toSorted((a, b) => a - b));
            } else {
              const tabs = page.getByRole("navigation", { name: locale === "de" ? "Ansichten" : "Views", exact: true });
              const labels = await tabs.getByRole("link").allTextContents();
              expect(labels.map((label) => label.trim())).toEqual(
                locale === "de" ? ["Liste", "Tabelle", "Kanban", "Kalender"] : ["List", "Table", "Kanban", "Calendar"],
              );
              expect(await tabs.getByRole("button").count()).toBe(0);
            }
          } finally {
            await page.context().close();
          }
        }, 60_000);

  test("desktop month: tag colors, task markers, flags, and dots; another color moves nothing and survives a reload", async () => {
    const page = await open(desktop, { locale: "en", view: "month" });
    try {
      await shoot(page, "01-month-by-tag");
      const before = await layout(page);
      // The colour choice shows its colour in words (mockup v7: "Tags ▾"), at the width of its widest word; its name
      // says what it chooses, so a screen reader can distinguish it from the day view.
      expect(await page.getByRole("button", { name: "Tags (Color by)", exact: true }).count()).toBe(1);
      const tagged = await looks(page);
      // Events and tasks take their first tag's color; untagged items their status color, then neutral gray.
      expect(tagged.Item03).toMatchObject({ accent: "#0ea5e9", marker: false, dots: 1 });
      expect(tagged.Item08).toMatchObject({ accent: "#22c55e", dots: 2 });
      expect(tagged.Item04).toMatchObject({ accent: "#ec4899", marker: true, flag: true, fill: "rgba(0, 0, 0, 0)" });
      expect(tagged.Item07).toMatchObject({ accent: "#6b7280", marker: true, flag: false });
      expect(tagged.Item10).toMatchObject({ accent: "#f59e0b", flag: true });
      expect(tagged.Item03!.fill).not.toBe("rgba(0, 0, 0, 0)");
      // A task is a marker on the plain surface; hovering it tints it and moves nothing.
      await hoverInPlace(page.locator('[data-space-item-id="Item05"]'));
      await settled(page);
      expect((await looks(page)).Item05!.fill).not.toBe("rgba(0, 0, 0, 0)");
      expect(await layout(page)).toEqual(before);
      await page.mouse.move(0, 0);

      // The choice is one menu at the end of the filter bar, so the bar keeps its row.
      await colorMenu(page).click();
      expect(await page.getByRole("menuitemradio", { name: "Tags" }).getAttribute("aria-checked")).toBe("true");
      expect(await openMenu(page)).toEqual({ scrolls: false, choices: 4, wrapped: 0, resets: 0 });
      await shoot(page, "07-color-menu");
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      await chooseColor(page, "Person");
      await page.waitForURL(/ccolor=person/);
      const byPerson = await looks(page);
      expect(byPerson.Item01!.accent).not.toBe(tagged.Item01!.accent);
      expect(byPerson.Item08!.dots).toBe(1);
      expect(byPerson.Item07!.accent).toBe("#a1a1aa");
      expect(await layout(page)).toEqual(before);
      expect(viewRequests).toEqual([]);
      await shoot(page, "03-month-by-person");
      // Another color is no filter: the menu keeps its size and offers no Reset, and the bar shows no Reset either.
      await colorMenu(page).click();
      expect(await openMenu(page)).toEqual({ scrolls: false, choices: 4, wrapped: 0, resets: 0 });
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      expect(
        await page
          .locator('[data-k2-part="FilterBar"]')
          .getByRole("button", { name: /^(Reset|Zurücksetzen)$/ })
          .count(),
      ).toBe(0);

      await chooseColor(page, "Status");
      await page.waitForURL(/ccolor=status/);
      expect((await looks(page)).Item04!.accent).toBe("#6b7280");
      expect(await layout(page)).toEqual(before);
      await shoot(page, "02-month-by-status");

      await page.reload();
      await hydrated(page);
      expect((await looks(page)).Item04!.accent).toBe("#6b7280");
      expect(await layout(page)).toEqual(before);

      await chooseColor(page, "Priority");
      await page.waitForURL(/ccolor=priority/);
      expect((await looks(page)).Item04!.accent).toBe("#ef4444");
      await shoot(page, "04-month-by-priority");
      // Picking Tag again returns to the default URL.
      await chooseColor(page, "Tags");
      await page.waitForURL((url) => !url.searchParams.has("ccolor"));
      expect(await looks(page)).toEqual(tagged);
      expect(viewRequests).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop month from the saved view with a filter and an open item: another color keeps the item and loads nothing", async () => {
    // Without a view override the page's base URL names no view, while the calendar's own links always name it and
    // write the filters after it; both describe the same calendar data.
    const page = await open(desktop, { locale: "en", view: "month", search: "?cv=month&cd=2026-10-12&cassigned=assigned&item=Item03" });
    try {
      // The open item's detail stands beside the calendar; the place it leaves the calendar is the one to keep.
      await page.locator(".k2-pane[data-detail]").waitFor();
      await settled(page);
      const before = await layout(page);
      expect(await page.locator('[data-space-item-id="Item03"]').getAttribute("data-selected")).toBe("true");
      await chooseColor(page, "Person");
      await page.waitForURL(/ccolor=person/);
      const url = new URL(page.url());
      expect(url.searchParams.get("item")).toBe("Item03");
      expect(url.searchParams.get("cassigned")).toBe("assigned");
      expect((await looks(page)).Item03!.accent).toBe(calendarPersonColor("Kim Example"));
      expect(await page.locator('[data-space-item-id="Item03"]').getAttribute("data-selected")).toBe("true");
      expect(await layout(page)).toEqual(before);
      expect(viewRequests).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop week in German: the all-day markers and timed events keep their places for every color", async () => {
    const page = await open(desktop, { locale: "de", view: "week" });
    try {
      const before = await settledLayout(page);
      await shoot(page, "05-week-by-tag");
      for (const label of ["Priorität", "Person", "Status"]) {
        await chooseColor(page, label);
        expect(await layout(page)).toEqual(before);
      }
      expect(viewRequests).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("phone month: the compact month's dots take the colour choice, and another colour moves nothing", async () => {
    // The approved mockup v7 ("Phone"): a compact month with dots in the entries' colours stands in for the grid.
    const dots = (page: Page) =>
      page
        .locator(".sp-cal-phone .sp-cal-dts > i:not(.sp-cal-more)")
        .evaluateAll((items) => items.map((item) => (item as HTMLElement).style.getPropertyValue("--sp-c")));
    const page = await open(phone, { locale: "de", view: "month" });
    let tagged: string[] = [];
    let place: Awaited<ReturnType<Locator["boundingBox"]>> = null;
    try {
      await shoot(page, "06-phone-month-by-tag");
      tagged = await dots(page);
      expect(tagged.length).toBeGreaterThan(0);
      place = await page.locator(".sp-cal-phone").boundingBox();
    } finally {
      await page.context().close();
    }
    const person = await open(phone, { locale: "de", view: "month", colorBy: "person" });
    try {
      await shoot(person, "08-phone-month-by-person");
      expect(await dots(person)).not.toEqual(tagged);
      expect(await person.locator(".sp-cal-phone").boundingBox()).toEqual(place);
      expect(viewRequests).toEqual([]);
    } finally {
      await person.context().close();
    }
  }, 60_000);

  test("an old link to the removed timeline opens the month view of its day, with the four views in its menu", async () => {
    const page = await open(desktop, { locale: "en", view: "month", search: "?view=calendar&cv=timeline&cd=2026-10-12" });
    try {
      // The four views are the page's view menu ("Month ▾", mockup v7), with the month chosen.
      await page.locator(".k2b-calendar-header").getByRole("button", { name: "Month", exact: true }).click();
      const views = await page
        .getByRole("menu")
        .locator("[role='menuitemradio']")
        .evaluateAll((items) => items.map((item) => [item.textContent?.trim(), item.getAttribute("aria-checked")]));
      expect(views).toEqual([
        ["Day", "false"],
        ["Week", "false"],
        ["Month", "true"],
        ["Year", "false"],
      ]);
      await page.keyboard.press("Escape");
      expect(await page.locator('[data-space-item-id="Item03"]').count()).toBe(1);
      // The page's live regions for announcements (the SDK's and v2's own) are always there and say nothing; no other alert shows.
      expect(await page.locator("[role='alert']:not([data-ui-sdk-announcer], [data-k2-news])").allTextContents()).toEqual([]);
      expect(viewRequests).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  for (const theme of ["light", "dark"] as const) {
    test(`${theme} theme keeps every dot 3:1 against what it sits on, by tag and by person, on desktop and phone`, async () => {
      const weak: unknown[] = [];
      let marks = 0;
      for (const [view, colorBy] of [
        [desktop, "tag"],
        [desktop, "person"],
        [phone, "tag"],
        [phone, "person"],
      ] as const) {
        const page = await open(view, { locale: "en", view: "month", colorBy }, theme);
        try {
          const found = await page.evaluate(() => {
            // Resolve a computed color to sRGB channels through a 1x1 canvas, whatever syntax the engine returns.
            const canvas = window.document.createElement("canvas").getContext("2d")!;
            const channels = (color: string) => {
              canvas.clearRect(0, 0, 1, 1);
              canvas.fillStyle = color;
              canvas.fillRect(0, 0, 1, 1);
              return Array.from(canvas.getImageData(0, 0, 1, 1).data);
            };
            const luminance = (rgb: number[]) => {
              const [r, g, b] = rgb.map((value) => {
                const channel = value / 255;
                return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
              });
              return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
            };
            /** The first opaque background behind an element: what its mark is seen against. */
            const behind = (element: HTMLElement) => {
              for (let node = element.parentElement; node; node = node.parentElement) {
                const rgba = channels(getComputedStyle(node).backgroundColor);
                if (rgba[3] === 255) return rgba.slice(0, 3);
              }
              return channels(getComputedStyle(window.document.documentElement).backgroundColor).slice(0, 3);
            };
            const dots = window.document.querySelectorAll<HTMLElement>(
              "[data-spaces-calendar-dots] > span, .sp-cal-dts > i:not(.sp-cal-more), .k2b-calendar-dot, .k2b-calendar-year__indicator:not([data-today]), .sp-cal-rg:not([data-on])",
            );
            // a task's ring draws its color as its edge, a dot as its fill
            const markOf = (mark: HTMLElement) =>
              mark.classList.contains("sp-cal-rg") ? getComputedStyle(mark).borderTopColor : getComputedStyle(mark).backgroundColor;
            return Array.from(dots)
              .filter((dot) => dot.getClientRects().length > 0)
              .map((dot) => {
                const [light, dark] = [luminance(channels(markOf(dot)).slice(0, 3)), luminance(behind(dot))].sort((a, b) => b - a);
                return { dot: markOf(dot), ratio: Math.round(((light! + 0.05) / (dark! + 0.05)) * 100) / 100 };
              });
          });
          marks += found.length;
          weak.push(...found.filter((entry) => entry.ratio < 3).map((entry) => ({ view: view.width, colorBy, ...entry })));
        } finally {
          await page.context().close();
        }
      }
      expect(marks).toBeGreaterThan(0);
      expect(weak).toEqual([]);
    }, 90_000);
  }

  test("dark theme keeps the title text readable on every tinted fill", async () => {
    const page = await open(desktop, { locale: "en", view: "month" }, "dark");
    try {
      const readable = await page.evaluate(() => {
        // Resolve a computed color to sRGB channels through a 1x1 canvas, whatever syntax the engine returns.
        const canvas = window.document.createElement("canvas").getContext("2d")!;
        const channels = (color: string) => {
          canvas.clearRect(0, 0, 1, 1);
          canvas.fillStyle = color;
          canvas.fillRect(0, 0, 1, 1);
          return Array.from(canvas.getImageData(0, 0, 1, 1).data.slice(0, 3));
        };
        const luminance = (rgb: number[]) => {
          const [r, g, b] = rgb.map((value) => {
            const channel = value / 255;
            return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        return Array.from(window.document.querySelectorAll<HTMLElement>("[data-calendar-event]:not([data-display='marker'])")).map(
          (chip) => {
            const [light, dark] = [
              luminance(channels(getComputedStyle(chip).color)),
              luminance(channels(getComputedStyle(chip).backgroundColor)),
            ].sort((a, b) => b - a);
            return { title: chip.getAttribute("aria-label"), readable: (light! + 0.05) / (dark! + 0.05) >= 4.5 };
          },
        );
      });
      expect(readable.length).toBeGreaterThan(0);
      expect(readable.filter((entry) => !entry.readable)).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 60_000);
});
