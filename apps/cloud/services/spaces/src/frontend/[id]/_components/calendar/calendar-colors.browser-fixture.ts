import { afterAll, beforeAll, beforeEach, setSystemTime } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { CalendarItem, SpaceColumn, SpaceItemAssignee, SpaceTag } from "@/contracts";
import { browserName, launchBrowser, settled } from "../../../../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../../../../packages/ui/test/ssr-test-plugin";
import { defaultFilter } from "../filter/types";
import { buildSpacesItemLinkBaseUrl } from "../workspace/workspace-types";
import { parseCalendarRoute } from "./filter";
import { calendarWindow } from "./range";

// What both parts of the calendar colour browser suite need: the page, its server, and the helpers that drive it.
// Whether a color choice moves anything is a layout question, so the calendar route renders on the server and then
// runs its real island bundle in a real browser, as the workspace page does. The island bundle resolves Solid from
// its root, so the scratch root sits inside this package's dependencies.
export const packageCache = resolve(import.meta.dir, "../../../../../node_modules/.cache");
mkdirSync(packageCache, { recursive: true });
export const root = mkdtempSync(join(packageCache, "spaces-calendar-browser-"));
export const workspaceDir = resolve(import.meta.dir, "../workspace");
registerSsrTestPlugin({ dev: false, verbose: false, rootDir: root, componentRoots: [workspaceDir] });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
export const { default: CalendarFixture, calendarItemDetail } = await import("./calendar.browser-fixture");

export const ui = resolve(import.meta.dir, "../../../../../../../../../packages/ui/dist");
export const styleEntries = [
  resolve(import.meta.dir, "../../../../styles/app.css"),
  resolve(import.meta.dir, "../../../../../../../../../packages/cloud/src/styles/global.css"),
];
/** Light screenshots of the scenarios, kept for review like the Kanban suite's. */
export const shots = join(tmpdir(), "spaces-calendar-colors", browserName);

// Invented demo data: a team planning a spring fair in October 2026.
export const columns: SpaceColumn[] = [
  { id: "Col001", spaceId: "Space1", name: "To do", color: "#6b7280", rank: "1", isDone: false },
  { id: "Col002", spaceId: "Space1", name: "In progress", color: "#3b82f6", rank: "2", isDone: false },
  { id: "Col003", spaceId: "Space1", name: "Review", color: "#f59e0b", rank: "3", isDone: false },
  { id: "Col004", spaceId: "Space1", name: "Done", color: "#22c55e", rank: "4", isDone: true },
];
export const tag = (id: string, name: string, color: string): SpaceTag => ({ id, spaceId: "Space1", name, color });
export const fair = tag("Tag001", "Fair", "#8b5cf6");
export const press = tag("Tag002", "Press", "#ec4899");
export const logistics = tag("Tag003", "Logistics", "#0ea5e9");
export const volunteers = tag("Tag004", "Volunteers", "#22c55e");
export const tags = [fair, logistics, press, volunteers];
export const person = (id: string, displayName: string): SpaceItemAssignee => ({ id, kind: "user", displayName, avatarHash: null });
export const robin = person("11111111-1111-4111-8111-111111111111", "Robin Example");
export const kim = person("22222222-2222-4222-8222-222222222222", "Kim Example");
export const alex = person("33333333-3333-4333-8333-333333333333", "Alex Doe");

export const base = (id: string, title: string, patch: Partial<CalendarItem>): CalendarItem => ({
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
export const event = (id: string, title: string, day: number, from: string, to: string, patch: Partial<CalendarItem> = {}) =>
  base(id, title, {
    startsAt: `2026-10-${String(day).padStart(2, "0")}T${from}:00.000Z`,
    endsAt: `2026-10-${String(day).padStart(2, "0")}T${to}:00.000Z`,
    columnId: "Col002",
    ...patch,
  });
export const task = (id: string, title: string, day: number, patch: Partial<CalendarItem> = {}) =>
  base(id, title, { deadline: `2026-10-${String(day).padStart(2, "0")}T00:00:00.000Z`, allDay: true, ...patch });
export const items: CalendarItem[] = [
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
export type Scenario = { locale: "en" | "de"; view: "week" | "month"; colorBy?: string; search?: string };
export const query = (scenario: Scenario) =>
  scenario.search ?? `?view=calendar&cv=${scenario.view}&cd=2026-10-12${scenario.colorBy ? `&ccolor=${scenario.colorBy}` : ""}`;
/** The route as the workspace page renders it for a URL, with the island's base URL from the page's own builder. */
export const serverBody = (url: URL, locale: "en" | "de") => {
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

export let css = "";
export let shortcutScript = "";
export let server: ReturnType<typeof Bun.serve>;
export const viewRequests: string[] = [];
export let browser: Browser;

/**
 * The day the suite runs on, before the scenarios' items: an open task past its day is overdue and turns red, so the
 * server and the page share this clock instead of the real one.
 */
export const CLOCK = Date.parse("2026-10-01T06:00:00Z");
/** Starts the page's wall clock at `at`; only `Date` changes, so timers and frames keep running. */
export const pinPageClock = (at: number) => {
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

export const pageHtml = (url: URL, locale: "en" | "de", theme: "light" | "dark") =>
  `<!doctype html><html lang="${locale}" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<link rel="stylesheet" href="/ui/onest.css"><link rel="stylesheet" href="/ui/tabler.css"><style>${css}</style>` +
  "<style>solid-client,solid-island{display:contents}</style></head>" +
  // The workspace main area: a padded flex column the route fills.
  `<body class="k2b-ui" style="margin:0"><main class="k2-ui" data-k2-host-menu style="display:flex;flex-direction:column;height:100dvh;box-sizing:border-box">${serverBody(url, locale)}</main>` +
  `<script type="module" src="/test-shortcuts.js"></script><script type="module">document.querySelectorAll('solid-island').forEach((e)=>import('/_ssr/'+e.dataset.id+'.js'))</script></body></html>`;

export type View = { width: number; height: number; touch: boolean };
export const phone: View = { width: 390, height: 844, touch: true };
export const desktop: View = { width: 1280, height: 900, touch: false };

export const open = async (view: View, scenario: Scenario, theme: "light" | "dark" = "light") => {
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
export const hydrated = async (page: Page) => {
  await page.evaluate(() => window.document.fonts.ready);
  await page.waitForFunction(
    () => Boolean((document.querySelector(".k2b-calendar-header__nav-button") as { $$click?: unknown } | null)?.$$click),
    undefined,
    { timeout: 15_000 },
  );
};

/** Every item's box, accent, and fill, and the boxes of the calendar's fixed parts, rounded to whole pixels. */
export const layout = (page: Page) =>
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
export const settledLayout = async (page: Page) => {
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
export type Look = { accent: string; fill: string; marker: boolean; flag: boolean; dots: number };
export const looks = (page: Page): Promise<Record<string, Look>> =>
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
export const openMenu = (page: Page) =>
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
export const colorMenu = (page: Page) => page.locator(".sp-cal-color").getByRole("button");
/** Opens the colour choice and picks a colour by its visible label; choosing closes the menu. */
export const chooseColor = async (page: Page, label: string) => {
  await colorMenu(page).click();
  await page.getByRole("menuitemradio", { name: label }).click();
  await page.getByRole("menu").waitFor({ state: "detached" });
  await settled(page);
};
export const shoot = async (page: Page, name: string) => {
  mkdirSync(shots, { recursive: true });
  // Away from the items, so no hover tint shows in the picture.
  await page.mouse.move(0, 0);
  await settled(page);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};
