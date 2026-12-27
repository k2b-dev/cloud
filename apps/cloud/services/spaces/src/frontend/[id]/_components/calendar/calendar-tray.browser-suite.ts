import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { dates } from "@k2b/stdlib";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { CalendarItem, SpaceItem, SpaceTag } from "@/contracts";
import { browserName, launchBrowser, mostAtOnce } from "../../../../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../../../../packages/ui/test/ssr-test-plugin";
import { COLLAPSE_MS, LEAVE_DELAY_MS } from "../shared/leaving";
import type { CalendarTray } from "../workspace/workspace-types";
import { type CalendarFilter, parseCalendarRoute } from "./filter";
import { calendarWindow } from "./range";

// Where the tray sits below the day, that the day never moves for it, and how focus moves through it are layout and
// interaction questions, so the calendar route renders on the server and then runs its real island bundle in a real
// browser, as the workspace page does. The scratch root sits inside this package's dependencies, so the island
// bundle resolves Solid from there.
const packageCache = resolve(import.meta.dir, "../../../../../node_modules/.cache");
mkdirSync(packageCache, { recursive: true });
const root = mkdtempSync(join(packageCache, "spaces-calendar-tray-browser-"));
const workspaceDir = resolve(import.meta.dir, "../workspace");
registerSsrTestPlugin({ dev: false, verbose: false, rootDir: root, componentRoots: [workspaceDir] });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: CalendarFixture } = await import("./calendar.browser-fixture");

const ui = resolve(import.meta.dir, "../../../../../../../../../packages/ui/dist");
const styleEntries = [
  resolve(import.meta.dir, "../../../../styles/app.css"),
  resolve(import.meta.dir, "../../../../../../../../../packages/cloud/src/styles/global.css"),
];
/** Light screenshots of the day view with its tray on a phone, tablets, and a desktop, kept for review. */
const shots = join(packageCache, "calendar-v2-shots", browserName, "tray");

// Thursday, October 8, 2026, 14:20 in Kiel: the server renders at this time and the browser's clock shows it.
const NOW = new Date("2026-10-08T12:20:00.000Z");
const TODAY = "2026-10-08";
const timeZone = "Europe/Berlin";
const at = (day: number, time: string) => dates.zonedDateTimeToInstant(`2026-10-${String(day).padStart(2, "0")}T${time}`, timeZone);

const tags: SpaceTag[] = [
  { id: "Tag001", spaceId: "Space1", name: "Release", color: "#8b5cf6" },
  { id: "Tag002", spaceId: "Space1", name: "Kunden", color: "#0ea5e9" },
];
const columns = [{ id: "Col001", spaceId: "Space1", name: "Offen", color: "#f59e0b", rank: "1", isDone: false }];
const base = {
  spaceId: "Space1",
  spaceName: "Produktteam Nord",
  spaceColor: "#3b82f6",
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
} satisfies Omit<CalendarItem, "id" | "title">;
const event = (id: string, title: string, day: number, start: string, end: string, extra: Partial<CalendarItem> = {}): CalendarItem => ({
  ...base,
  id,
  title,
  startsAt: at(day, start),
  endsAt: at(day, end),
  ...extra,
});
const sample: CalendarItem[] = [
  event("Daily8", "Daily Stand-up", 8, "08:30", "09:00"),
  event("Work01", "Workshop Stadtwerke Kiel", 8, "09:30", "11:00", { location: "Raum Förde", tags: [tags[1]!] }),
  event("Plan01", "Release-Planung 4.2", 8, "16:00", "17:30", { location: "Raum Schlei", tags: [tags[0]!] }),
  event("Daily9", "Daily Stand-up", 9, "08:30", "09:00"),
];
/** The reader the page renders for. */
const READER = "99999999-9999-4999-8999-999999999999";
const trayTask = (id: string, title: string, deadline: string | null = null): SpaceItem => ({
  id,
  spaceId: "Space1",
  columnId: "Col001",
  title,
  description: null,
  location: null,
  url: null,
  startsAt: null,
  endsAt: null,
  allDay: false,
  deadline,
  deadlineAllDay: false,
  estimatedDurationMinutes: null,
  activeBlockerCount: 0,
  priority: null,
  recurrence: null,
  recurringEventId: null,
  recurrenceId: null,
  rank: "1024",
  completedAt: null,
  createdBy: null,
  createdAt: "2026-09-01T10:00:00.000Z",
  updatedAt: "2026-09-01T10:00:00.000Z",
  assignees: [],
  tags: [],
});
/** Two overdue tasks, and three undated tasks of the reader of which the tray shows two. */
const sampleTray = (): CalendarTray => ({
  overdue: {
    items: [
      trayTask("Late01", "Vertrag Stadtwerke gegenzeichnen", at(6, "17:00")),
      trayTask("Late02", "Feedback zu Wireframes", at(5, "17:00")),
    ],
    total: 2,
  },
  undated: { items: [trayTask("Open01", "Kundenliste bereinigen"), trayTask("Open02", "Messe-Giveaways bestellen")], total: 3 },
});
const emptyTray = (): CalendarTray => ({ overdue: { items: [], total: 0 }, undated: { items: [], total: 0 } });
/** What the server sends: a tray only for the day view, and none while the calendar shows only events. */
const trayFor = (tray: CalendarTray, view: string, filter: CalendarFilter) => (view === "day" && filter.type !== "event" ? tray : null);
/** The items of the day the route names, as the calendar query returns them. */
const itemsOn = (items: CalendarItem[], date: string) => {
  const key = dates.formatDateKey(new Date(date), dateConfig);
  return items.filter((item) => item.startsAt && dates.formatDateKey(new Date(item.startsAt), dateConfig) === key);
};

const dateConfig = { locale: "de", timeZone, weekStartsOn: 1 as const };
const hrefOf = (date: string, view = "day") => `/app/spaces/Space1?view=calendar&cv=${view}&cd=${date}`;

type Case = { html: string; items: CalendarItem[]; tray: CalendarTray };

const serverBody = (options: { canWrite: boolean; items: CalendarItem[]; tray: CalendarTray; href: string }) => {
  setSystemTime(NOW);
  try {
    const route = parseCalendarRoute(new URL(options.href, "http://spaces.local"), dateConfig);
    return renderToString(() =>
      createComponent(CalendarFixture, {
        locale: "de",
        space: { id: "Space1", name: "Project", color: "#15803d" },
        baseUrl: options.href,
        columns,
        tags,
        initialState: {
          ...route,
          range: calendarWindow(route.view === "year" ? "month" : route.view, new Date(route.date), dateConfig),
          items: route.view === "day" ? itemsOn(options.items, route.date) : options.items,
          tray: trayFor(options.tray, route.view, route.filter),
        },
        selectedItemId: "",
        dateConfig,
        canWrite: options.canWrite,
        currentUserId: READER,
      }),
    );
  } finally {
    setSystemTime();
  }
};

let css = "";
let axeScript = "";
let server: ReturnType<typeof Bun.serve>;
const cases = new Map<string, Case>();
const viewRequests: string[] = [];
const completions: unknown[] = [];
/** Tasks checked off in the tray by case and ID, which Undo brings back. */
const removed = new Map<string, SpaceItem>();
/** Holds the answer to a view request until the test lets it go; the answer itself is read when the request comes in. */
let hold: (href: string) => Promise<void> = async () => {};
/** Holds the answer to a completion until the test lets it go. */
let holdCompletion: () => Promise<void> = async () => {};
let browser: Browser;

beforeAll(async () => {
  axeScript = await Bun.file(Bun.resolveSync("axe-core/axe.min.js", ui)).text();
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
      // The case travels in a header, so the page URL is the real route and item links stay detail-only.
      const data = cases.get(request.headers.get("x-case") ?? "");
      if (url.pathname === "/api/spaces/workspace/view") {
        const href = url.searchParams.get("href") ?? "";
        viewRequests.push(href);
        const route = parseCalendarRoute(new URL(href, "http://spaces.local"), dateConfig);
        const body = {
          kind: "calendar",
          ...route,
          range: calendarWindow(route.view === "year" ? "month" : route.view, new Date(route.date), dateConfig),
          items: route.view === "day" ? itemsOn(data?.items ?? [], route.date) : (data?.items ?? []),
          tray: trayFor(data?.tray ?? emptyTray(), route.view, route.filter),
        };
        await hold(href);
        return Response.json(body);
      }
      const completion = /^\/api\/spaces\/Space1\/items\/(\w+)\/(completed|move)$/.exec(url.pathname);
      if (completion && request.method === "POST" && data) {
        const [, itemId, kind] = completion;
        await holdCompletion();
        const key = `${request.headers.get("x-case")}:${itemId}`;
        const body = (await request.json()) as { completed: boolean; claimId?: string; columnId?: string; rank?: string };
        completions.push({ itemId, ...(kind === "move" ? { move: true } : {}), ...body });
        const lists = [data.tray.overdue, data.tray.undated];
        const item = lists.flatMap((list) => list.items).find((candidate) => candidate.id === itemId) ?? removed.get(key)!;
        const changed = { ...item, completedAt: body.completed ? "2026-10-08T09:00:00.000Z" : null, claim: null };
        if (body.completed) {
          for (const list of lists) {
            const kept = list.items.filter((candidate) => candidate.id !== itemId);
            list.total -= list.items.length - kept.length;
            list.items = kept;
          }
          removed.set(key, item);
        } else if (removed.has(key)) {
          // Undo puts the task back where it was: the fixture's tasks keep their place by deadline, as the tray sorts.
          const list = item.deadline ? data.tray.overdue : data.tray.undated;
          list.items = [...list.items, item].sort((a, b) => (b.deadline ?? "").localeCompare(a.deadline ?? "") || a.id.localeCompare(b.id));
          list.total += 1;
          removed.delete(key);
        }
        return Response.json(changed);
      }
      return data
        ? new Response(data.html, { headers: { "content-type": "text/html; charset=utf-8" } })
        : new Response("Not found", { status: 404 });
    },
  });
  browser = await launchBrowser();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const pageHtml = (options: { canWrite: boolean; items: CalendarItem[]; tray: CalendarTray; href: string }) =>
  `<!doctype html><html lang="de" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<link rel="stylesheet" href="/ui/onest.css"><link rel="stylesheet" href="/ui/tabler.css"><style>${css}</style>` +
  "<style>solid-client,solid-island{display:contents}</style></head>" +
  // The workspace main area: a padded flex column the route fills.
  `<body class="k2b-ui" style="margin:0"><main class="k2-ui" data-k2-host-navigation style="display:flex;flex-direction:column;height:100dvh;box-sizing:border-box">${serverBody(options)}</main>` +
  `<script type="module">document.querySelectorAll('solid-island').forEach((e)=>import('/_ssr/'+e.dataset.id+'.js'))</script></body></html>`;

let caseCounter = 0;
type View = { width: number; height: number; touch: boolean };
const phone: View = { width: 390, height: 844, touch: true };
const tablet: View = { width: 1024, height: 1366, touch: true };
const desktop: View = { width: 1440, height: 900, touch: false };

const open = async (
  view: View,
  options: { javaScript?: boolean; canWrite?: boolean; tray?: CalendarTray; href?: string } = {},
): Promise<Page> => {
  const id = `case${++caseCounter}`;
  const href = options.href ?? hrefOf(TODAY);
  const items = [...sample];
  const tray = structuredClone(options.tray ?? sampleTray());
  cases.set(id, { html: pageHtml({ canWrite: options.canWrite ?? true, items, tray, href }), items, tray });
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    isMobile: view.touch && browserName === "chromium",
    hasTouch: view.touch,
    javaScriptEnabled: options.javaScript ?? true,
    timezoneId: timeZone,
    locale: "de-DE",
    colorScheme: "light",
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-case": id },
  });
  await context.clock.setFixedTime(NOW);
  const page = await context.newPage();
  await page.goto(`${server.url}${href.slice(1)}`);
  await page.evaluate(() => window.document.fonts.ready);
  if (options.javaScript ?? true) await hydrated(page);
  return page;
};
/** The data the server answers the page opened last with, which a test may change before a refresh. */
const latestCase = () => cases.get(`case${caseCounter}`)!;
/** Solid attaches its delegated click handler to each item once the island has taken over the server markup. */
const hydrated = (page: Page) =>
  page.waitForFunction(() => Boolean((document.querySelector("[data-calendar-event]") as { $$click?: unknown } | null)?.$$click), {
    timeout: 15_000,
  });
const rounded = async (page: Page, selector: string) => {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} is not on screen`);
  return { x: Math.round(found.x), y: Math.round(found.y), width: Math.round(found.width), height: Math.round(found.height) };
};
const DAY = ".k2b-calendar-days__scroll";
const TRAY = "[data-spaces-task-tray]";
/** Resolves once the server has seen a view request that `match` accepts. */
const requested = async (match: (href: string) => boolean) => {
  for (let tries = 0; tries < 200; tries++) {
    if (viewRequests.some(match)) return;
    await Bun.sleep(25);
  }
  throw new Error(`No such view request among ${JSON.stringify(viewRequests)}`);
};
/** A gate for held answers: `wait` holds them, `open` lets them all go. */
const gate = () => {
  let open!: () => void;
  const wait = new Promise<void>((done) => (open = done));
  return { wait, open };
};
/** The href of the next item detail the page opens in place, or "navigated" when it loads another document instead. */
const nextDetail = (page: Page) =>
  page
    .evaluate(
      () =>
        new Promise<string>((done) => {
          window.addEventListener("spaces-detail-navigation", (event) => done((event as CustomEvent<{ href: string }>).detail.href), {
            once: true,
          });
          setTimeout(() => done("nothing"), 3000);
        }),
    )
    .catch(() => "navigated");
/** What a live update does: the view refreshes the day it shows. */
const invalidate = (page: Page) =>
  page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("spaces-data-invalidated", { detail: { domains: ["view"], cursor: null, itemId: null, cover: () => {} } }),
    ),
  );
/** The accessible name of the focused control in the tray, or "" elsewhere. */
const focusedInTray = (page: Page) =>
  page.evaluate(() => {
    const focused = document.activeElement;
    if (!focused?.closest("[data-spaces-task-tray]")) return "";
    return (
      focused.getAttribute("aria-label") ??
      (focused instanceof HTMLInputElement ? focused.labels?.[0]?.textContent?.trim() : focused.textContent?.trim()) ??
      "tray"
    );
  });

describe(`Spaces task tray in ${browserName}`, () => {
  test.each([desktop, phone])(
    "keeps whole task names in the scrolling tray before and after hydration at %j",
    async (view) => {
      const names = [
        "Reklamation Hagedorn mit Rücksendung abstimmen",
        "Vertrag Stadtwerke gegenzeichnen",
        "Änderungen für größere Büroräume prüfen",
        "Donaudampfschifffahrtsgesellschaftskapitänsmützenbestellungsänderungsrückmeldungsverzeichnis",
      ];
      const tray: CalendarTray = {
        overdue: { items: names.slice(0, 2).map((name, index) => trayTask(`Long${index}`, name, at(6, "17:00"))), total: 2 },
        undated: { items: names.slice(2).map((name, index) => trayTask(`Word${index}`, name)), total: 2 },
      };
      // Measure rendered text, not textContent alone: CSS ellipsis keeps the full DOM text while cutting a word on screen.
      const shown = (page: Page) =>
        page.locator(`${TRAY} .sp-tray-title`).evaluateAll((titles) =>
          titles.map((title) => {
            const text = document.createRange();
            text.selectNodeContents(title);
            const bounds = title.getBoundingClientRect();
            const chip = title.closest(".sp-tray-chip")!.getBoundingClientRect();
            return {
              name: title.textContent,
              width: Math.round(bounds.width),
              full:
                bounds.width + 0.5 >= text.getBoundingClientRect().width &&
                title.clientWidth >= title.scrollWidth &&
                bounds.left >= chip.left &&
                bounds.right <= chip.right,
            };
          }),
        );
      const server = await open(view, { javaScript: false, tray });
      const page = await open(view, { tray });
      try {
        const before = await shown(server);
        const after = await shown(page);
        expect(after).toEqual(before);
        expect(after.map((item) => item.name)).toEqual(names);
        expect(after).toEqual(after.map((item) => ({ ...item, full: true })));
        expect(await rounded(page, DAY)).toEqual(await rounded(server, DAY));
        expect(await rounded(page, TRAY)).toEqual(await rounded(server, TRAY));
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
        // Even one word wider than the phone remains whole; pan the tray to read either end of it.
        const word = page.locator(`${TRAY} .sp-tray-title`).last();
        expect((await word.boundingBox())!.width).toBeGreaterThan(phone.width);
        for (const edge of ["left", "right"] as const) {
          expect(
            await word.evaluate((title, edge) => {
              const scroll = title.closest(".sp-tray-scroll");
              if (!scroll) throw new Error("The task name has no scrolling tray");
              const viewport = scroll.getBoundingClientRect();
              scroll.scrollLeft += title.getBoundingClientRect()[edge] - viewport[edge];
              const position = title.getBoundingClientRect()[edge];
              return position >= viewport.left - 1 && position <= viewport.right + 1;
            }, edge),
          ).toBe(true);
        }
        await page.getByRole("link", { name: names[3], exact: true }).waitFor();
      } finally {
        await server.context().close();
        await page.context().close();
      }
    },
    60_000,
  );

  test("shows the day a long task was due without a swipe on a phone, and after its name on a desktop", async () => {
    const name = "Reklamation Hagedorn mit Rücksendung abstimmen";
    const tray: CalendarTray = {
      overdue: { items: [trayTask("Long0", name, at(6, "17:00"))], total: 1 },
      undated: { items: [], total: 0 },
    };
    for (const view of [phone, desktop]) {
      const page = await open(view, { tray });
      try {
        const due = await page.locator(`${TRAY} .sp-tray-due`).evaluate((element) => {
          const box = element.getBoundingClientRect();
          const strip = element.closest(".sp-tray-scroll")!.getBoundingClientRect();
          const title = element.parentElement!.querySelector(".sp-tray-title")!.getBoundingClientRect();
          // The strip fades out over its last 1.5rem.
          return { clear: box.left >= strip.left && box.right <= strip.right - 24, beforeName: box.right <= title.left };
        });
        expect({ width: view.width, ...due }).toEqual({ width: view.width, clear: true, beforeName: view === phone });
        // The order on screen is the phone's alone: a screen reader hears the name first on every width.
        await page.getByRole("link", { name: new RegExp(`^${name}`) }).waitFor();
      } finally {
        await page.context().close();
      }
    }
  }, 60_000);

  // One case per screen.
  for (const [name, view] of [
    ["desktop-1440", desktop],
    ["ipad-1024", tablet],
    ["phone-390", phone],
  ] as const) {
    const title = `keeps the tray below the day at ${name}, and the day in place whether the tray is full, empty, or loading`;
    test(title, async () => {
      mkdirSync(shots, { recursive: true });
      const server = await open(view, { javaScript: false });
      const serverDay = await rounded(server, DAY);
      const serverTray = await rounded(server, TRAY);
      await server.context().close();

      const full = await open(view);
      const day = await rounded(full, DAY);
      const tray = await rounded(full, TRAY);
      // Hydration moves nothing the server drew.
      expect(day).toEqual(serverDay);
      expect(tray).toEqual(serverTray);
      expect(tray.y).toBeGreaterThanOrEqual(day.y + day.height - 1);
      expect(tray.y + tray.height).toBeLessThanOrEqual(view.height);
      await full.getByText("Vertrag Stadtwerke gegenzeichnen", { exact: true }).waitFor();
      // Nothing in the row reaches past the page, not even the words only a screen reader hears.
      expect(await full.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      const font = await full.locator(TRAY).evaluate(async (tray) => {
        await document.fonts.ready;
        return { family: getComputedStyle(tray).fontFamily, plexLoaded: document.fonts.check('14px "Onest"') };
      });
      expect(font.family).toContain("Onest");
      expect(font.plexLoaded).toBe(true);
      await full.addScriptTag({ content: axeScript });
      expect(
        await full.evaluate<unknown[]>(
          "axe.run('.sp-tray').then(result => result.violations.map(({id, nodes}) => ({id, targets: nodes.map(node => node.target)})))",
        ),
      ).toEqual([]);
      await full.screenshot({ path: join(shots, `${name}.png`) });
      await full.context().close();

      const empty = await open(view, { tray: emptyTray() });
      expect(await rounded(empty, DAY)).toEqual(day);
      expect(await rounded(empty, TRAY)).toEqual(tray);
      const words = empty.getByText("Nichts überfällig und nichts ohne Datum für dich");
      await words.waitFor();
      // the row keeps its height, so its sentence has one line at every width
      expect(await words.evaluate((text) => text.getClientRects().length)).toBe(1);
      await empty.context().close();
    }, 120_000);
  }

  test("keeps the row while a day opens from the month view, so the day does not move when its tasks come in", async () => {
    const page = await open(desktop, { href: hrefOf(TODAY, "month") });
    const loading = gate();
    hold = () => loading.wait;
    try {
      expect(await page.locator(TRAY).count()).toBe(0);
      // the page's view menu ("Monat ▾", mockup v7) opens the day
      await page.locator(".k2b-calendar-header").getByRole("button", { name: "Monat", exact: true }).click();
      await page.locator('[data-k2-part="Menu"]').getByText("Tag", { exact: true }).click();
      await page.locator(`${TRAY}[aria-busy="true"]`).waitFor();
      const before = await rounded(page, DAY);
      expect(await page.locator(TRAY).getByText("Nichts überfällig").count()).toBe(0);
      loading.open();
      await page.getByText("Vertrag Stadtwerke gegenzeichnen", { exact: true }).waitFor();
      expect(await page.locator(TRAY).getAttribute("aria-busy")).toBeNull();
      expect(await rounded(page, DAY)).toEqual(before);
    } finally {
      hold = async () => {};
      loading.open();
      await page.context().close();
    }
  }, 60_000);

  test("empties the row while another filter or day loads, so it offers no task the new route leaves out and opens each in place", async () => {
    const page = await open(desktop);
    const tray = await rounded(page, TRAY);
    const day = await rounded(page, DAY);
    let loading = gate();
    hold = () => loading.wait;
    try {
      viewRequests.splice(0);
      // Only urgent tasks: the row's tasks no longer answer the filter, so it waits for the ones that do.
      // The filter bar under the head: "+ Filter", the field, then its value.
      await page.locator('[data-k2-part="FilterBar"]').getByRole("button", { name: "Filter", exact: true }).click();
      await page.getByRole("menuitem", { name: "Priorität" }).click();
      await page.getByRole("option", { name: "Dringend", exact: true }).click();
      await page.keyboard.press("Escape");
      await requested((href) => href.includes("cpriority=urgent"));
      await page.locator(`${TRAY}[aria-busy="true"]`).waitFor({ timeout: 5000 });
      expect(await page.locator(`${TRAY} li`).count()).toBe(0);
      expect(await rounded(page, TRAY)).toEqual(tray);
      expect(await rounded(page, DAY)).toEqual(day);
      loading.open();
      await page.locator(`${TRAY}:not([aria-busy])`).getByText("Vertrag Stadtwerke gegenzeichnen", { exact: true }).waitFor();

      // A day beyond the loaded ones, through Go to: until it is in, the row links to no day the page has not reached.
      loading = gate();
      viewRequests.splice(0);
      await page.evaluate(() => {
        const detail = { commands: [] as Array<{ id: string; action: () => void }> };
        window.dispatchEvent(new CustomEvent("cloud.command.collect", { detail }));
        detail.commands.find((command) => command.id === "calendar.goto")?.action();
      });
      await page.getByRole("textbox", { name: "Gehe zu" }).fill("1.12.");
      await page.getByRole("textbox", { name: "Gehe zu" }).press("Enter");
      await requested((href) => href.includes("cd=2026-12-01"));
      await page.locator(`${TRAY}[aria-busy="true"]`).waitFor({ timeout: 5000 });
      expect(await page.locator(`${TRAY} a`).count()).toBe(0);
      loading.open();
      await page.waitForURL(/cd=2026-12-01/);
      const opened = nextDetail(page);
      await page.getByRole("link", { name: /Feedback zu Wireframes/ }).click();
      const href = await opened;
      expect(href).toContain("cd=2026-12-01");
      expect(href).toContain("cpriority=urgent");
      expect(href).toContain("item=Late02");
    } finally {
      hold = async () => {};
      loading.open();
      await page.context().close();
    }
  }, 60_000);

  test("reaches the tray right after the day with the keyboard", async () => {
    viewRequests.splice(0);
    const page = await open(desktop);
    try {
      // The last stop of the calendar, wherever its day ends.
      // Focusing it scrolls the day stream to its end, which loads later days into the run it belongs to.
      await page.evaluate(() => {
        const calendar = document.querySelector(".k2b-content-calendar")!;
        const stops = [...calendar.querySelectorAll<HTMLElement>("a[href], button, input, [tabindex]:not([tabindex='-1'])")].filter(
          (element) => !element.closest("[data-spaces-task-tray]") && element.getClientRects().length > 0,
        );
        const last = stops.at(-1)!;
        last.setAttribute("data-last-stop", "");
        last.focus();
      });
      await requested((href) => href.includes("view=calendar") && href.includes("cv=day"));
      await page.locator(".k2b-content-calendar:not([aria-busy])").waitFor();
      expect(
        await page.evaluate(() => {
          const active = document.activeElement;
          return active?.hasAttribute("data-last-stop")
            ? "the calendar's last stop"
            : `${active?.tagName}.${active?.className}: ${active?.textContent?.slice(0, 100)}`;
        }),
      ).toBe("the calendar's last stop");
      await page.keyboard.press("Tab");
      expect(await focusedInTray(page)).toBe("Als erledigt markieren: Vertrag Stadtwerke gegenzeichnen");
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("keeps keyboard focus in the tray when a task checked off there leaves it", async () => {
    const page = await open(desktop);
    await page.getByRole("checkbox", { name: "Als erledigt markieren: Vertrag Stadtwerke gegenzeichnen" }).focus();
    await page.keyboard.press("Space");
    await page.locator('[data-spaces-tray-item="Late01"]').waitFor({ state: "detached" });
    // Focus moves to the box of the task that took its place, so the reader can go on checking tasks off.
    await page.waitForFunction(
      () => document.activeElement?.closest("[data-spaces-tray-item]")?.getAttribute("data-spaces-tray-item") === "Late02",
    );
    expect(await focusedInTray(page)).toBe("Als erledigt markieren: Feedback zu Wireframes");
    await page.context().close();
  }, 60_000);

  test("keeps a box checked while its change is in flight, whatever the reader presses meanwhile", async () => {
    const page = await open(desktop);
    const refresh = gate();
    hold = () => refresh.wait;
    try {
      completions.splice(0);
      viewRequests.splice(0);
      const box = page.getByRole("checkbox", { name: "Als erledigt markieren: Vertrag Stadtwerke gegenzeichnen" });
      await box.focus();
      await page.keyboard.press("Space");
      await requested(() => true);
      // The task is done but the tray waits for the refresh; another Space neither unchecks the box nor sends again.
      await page.keyboard.press("Space");
      expect(await box.isChecked()).toBe(true);
      expect(await focusedInTray(page)).toBe("Als erledigt markieren: Vertrag Stadtwerke gegenzeichnen");
      expect(completions).toEqual([{ itemId: "Late01", completed: true }]);
      refresh.open();
      await page.locator('[data-spaces-tray-item="Late01"]').waitFor({ state: "detached" });
    } finally {
      hold = async () => {};
      refresh.open();
      await page.context().close();
    }
  }, 60_000);

  test("keeps keyboard focus on a task of the tray while a refresh brings the same tasks again", async () => {
    const page = await open(desktop);
    try {
      const link = page.getByRole("link", { name: /Feedback zu Wireframes/ });
      await link.focus();
      // A mark on the element shows whether the refresh kept it or drew a new one.
      await link.evaluate((element) => element.setAttribute("data-kept", ""));
      // The refresh brings the same tasks and one more undated task beyond the row, whose count shows once it is in.
      latestCase().tray.undated.total = 4;
      const most = await mostAtOnce(page, '[data-spaces-tray-item="Late02"]', async () => {
        await invalidate(page);
        await page.getByRole("link", { name: "Alle anzeigen: 4 deiner Aufgaben ohne Datum" }).waitFor();
      });
      // A refresh that brings the same tasks again must show each one only once.
      expect(most).toBe(1);
      expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-kept") ?? false)).toBe(true);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("a refused tray completion retries at the box without a stale toast action", async () => {
    const page = await open(desktop);
    try {
      // The checked-off row leaves by itself, so the test holds the time.
      await page.clock.install({ time: NOW });
      await page.clock.pauseAt(new Date("2026-10-08T12:21:00.000Z"));
      completions.splice(0);
      const path = "**/api/spaces/Space1/items/Late01/completed";
      await page.route(path, (route) =>
        route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Try again" }) }),
      );
      const box = page.getByRole("checkbox", { name: "Als erledigt markieren: Vertrag Stadtwerke gegenzeichnen" });
      // The immediate refusal can restore the box before check() verifies its post-click checked state.
      await box.click();
      const failure = page.locator('[data-k2-part="Toast"] [data-type="error"]');
      await failure.waitFor();
      expect(await box.isChecked()).toBe(false);
      expect(completions).toEqual([]);
      expect(await failure.getByRole("button").evaluateAll((buttons) => buttons.map((b) => b.getAttribute("aria-label")))).toEqual([
        "Schließen",
      ]);
      await page.unroute(path);
      // A click, not `check()`: that reads the box again, which a slow run may have taken away.
      await box.click();
      // The row's time to leave starts with the tick. It is checked once the refresh after the completion is in.
      await page.getByRole("button", { name: "Rückgängig" }).waitFor();
      await page.clock.runFor(600);
      expect(await page.locator('[data-spaces-tray-item="Late01"]:not(.sp-tray-collapse) [data-done]').count()).toBe(1);
      // The old 503 toast cannot replay its click while the successful task leaves, or after it left.
      expect(await failure.getByRole("button").evaluateAll((buttons) => buttons.map((b) => b.getAttribute("aria-label")))).toEqual([
        "Schließen",
      ]);
      await page.clock.runFor(300);
      await page.locator('[data-spaces-tray-item="Late01"]').waitFor({ state: "detached" });
      expect(completions).toEqual([{ itemId: "Late01", completed: true }]);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("checks off a task the reader claimed with that claim", async () => {
    const tray = sampleTray();
    tray.undated.items[0] = {
      ...tray.undated.items[0]!,
      claim: {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        actor: { kind: "user", id: READER },
        displayName: "Lena",
        avatarHash: null,
        claimedAt: "2026-10-08T08:00:00.000Z",
      },
    };
    const page = await open(desktop, { tray });
    completions.splice(0);
    await page.locator('[data-spaces-tray-item="Open01"] input[type=checkbox]').click();
    await page.locator('[data-spaces-tray-item="Open01"]').waitFor({ state: "detached" });
    expect(completions).toEqual([{ itemId: "Open01", completed: true, claimId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }]);
    await page.context().close();
  }, 60_000);

  test("checks a task off in the tray and opens another one in place, while the day stays where it is", async () => {
    const page = await open(desktop);
    completions.splice(0);
    const before = await rounded(page, '[data-space-item-id="Work01"]');
    await page.locator('[data-spaces-tray-item="Late01"] input[type=checkbox]').click();
    await page.locator("[data-k2-part=Toast]", { hasText: "Eintrag erledigt" }).waitFor();
    expect(completions).toEqual([{ itemId: "Late01", completed: true }]);
    await page.locator('[data-spaces-tray-item="Late01"]').waitFor({ state: "detached" });
    expect(await rounded(page, '[data-space-item-id="Work01"]')).toEqual(before);

    const opened = nextDetail(page);
    await page.getByRole("link", { name: /Feedback zu Wireframes/ }).click();
    expect(await opened).toContain("cv=day&cd=2026-10-08&item=Late02");
    // The reader has three undated tasks and sees two, so the tray links to the list with all of them.
    expect(await page.getByRole("link", { name: "Alle anzeigen: 3 deiner Aufgaben ohne Datum" }).getAttribute("href")).toBe(
      "/app/spaces/Space1?view=list&type=task&assignedTo=me&deadline=none&sort=priority.asc",
    );
    await page.context().close();
  }, 60_000);

  test.each(["toast", "checkbox"] as const)(
    "shows a completed tray task before it leaves, and %s Undo restores it and dismisses its toast",
    async (source) => {
      const page = await open(desktop);
      const answer = gate();
      try {
        // Checkbox Undo belongs to the held row, toast Undo also works after it leaves. Own that lifecycle instead
        // of racing the 700 ms grace period against CI transport and rendering time.
        await page.clock.install({ time: NOW });
        await page.clock.pauseAt(new Date("2026-10-08T12:21:00.000Z"));
        completions.splice(0);
        const tray = await rounded(page, TRAY);
        const box = page
          .locator('[data-spaces-tray-item="Late01"]')
          .getByRole("checkbox", { name: "Als erledigt markieren: Vertrag Stadtwerke gegenzeichnen" });
        holdCompletion = () => answer.wait;
        await page.locator('[data-spaces-tray-item="Late01"] input[type=checkbox]').click();
        // The tick shows at once, with the title struck through, while the server still works on it.
        expect(await box.isChecked()).toBe(true);
        await page.locator('[data-spaces-tray-item="Late01"] [data-done]').waitFor();
        expect(completions).toEqual([]);
        // A slow completion can use up the grace period before its refresh returns. Exercise that boundary too.
        if (source === "toast") await page.clock.runFor(LEAVE_DELAY_MS);
        holdCompletion = async () => {};
        answer.open();
        // The toast offers Undo once the refresh after the completion is in, so the next view answer is the Undo's.
        const undo = page.getByRole("button", { name: "Rückgängig" });
        await undo.waitFor({ state: "visible" });
        if (source === "toast") {
          await page.locator('[data-spaces-tray-item="Late01"].sp-tray-collapse').waitFor({ state: "attached" });
          // A collapsed input still has a rectangle. Its next neighbour owns that point now; the clipped row
          // must never steal a person's click on the visible neighbour, even before its removal timer runs.
          expect(
            await box.evaluate((input) => {
              const rect = input.getBoundingClientRect();
              return document
                .elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
                ?.closest("[data-spaces-tray-item]")
                ?.getAttribute("data-spaces-tray-item");
            }),
          ).toBe("Late02");
          await page.clock.runFor(COLLAPSE_MS);
          await page.locator('[data-spaces-tray-item="Late01"]').waitFor({ state: "detached" });
        } else {
          await page.locator('[data-spaces-tray-item="Late01"]:not(.sp-tray-collapse) input:checked').waitFor({ state: "visible" });
        }
        const most = await mostAtOnce(page, '[data-spaces-tray-item="Late01"]', async () => {
          const [refreshed] = await Promise.all([
            page.waitForResponse((response) => response.url().includes("/api/spaces/workspace/view")),
            source === "toast" ? undo.click() : box.uncheck(),
          ]);
          await page.clock.resume();
          await undo.waitFor({ state: "detached", timeout: 1000 });
          await page.locator('[data-spaces-tray-item="Late01"] [data-done]').waitFor({ state: "detached" });
          await refreshed.finished();
        });
        // Undo must put back exactly one row, never the leaving one beside the restored one.
        expect(most).toBe(1);
        // Undo restores the status and position the task had, with the same completion change.
        expect(completions).toEqual([
          { itemId: "Late01", completed: true },
          { itemId: "Late01", move: true, columnId: "Col001", rank: "1024", completed: false },
        ]);
        expect(await box.isChecked()).toBe(false);
        expect(
          await page
            .locator(`${TRAY} li[data-spaces-tray-item]`)
            .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-spaces-tray-item"))),
        ).toEqual(["Late01", "Late02", "Open01", "Open02"]);
        expect(await rounded(page, TRAY)).toEqual(tray);
      } finally {
        holdCompletion = async () => {};
        answer.open();
        await page.context().close();
      }
    },
    60_000,
  );

  test("closes the gap of tasks that leave and of their part without a jump", async () => {
    const page = await open(desktop);
    /** Where the first undated task starts once the task has collapsed, and once it has gone. */
    const leave = async (id: string) => {
      const positions = page.evaluate(
        (itemId) =>
          new Promise<{ collapsed: number; gone: number }>((done) => {
            const tray = document.querySelector("[data-spaces-task-tray]")!;
            const x = () => tray.querySelector('[data-spaces-tray-item="Open01"]')!.getBoundingClientRect().x;
            let collapsed: number | null = null;
            const observer = new MutationObserver(() => {
              const row = tray.querySelector(`[data-spaces-tray-item="${itemId}"]`);
              if (row?.classList.contains("sp-tray-collapse") && collapsed === null) collapsed = x();
              if (!row && collapsed !== null) {
                observer.disconnect();
                done({ collapsed, gone: x() });
              }
            });
            observer.observe(tray, { subtree: true, childList: true, attributes: true });
          }),
        id,
      );
      await page.locator(`[data-spaces-tray-item="${id}"] input[type=checkbox]`).click();
      return positions;
    };
    // A task shrinks to nothing, its padding and the gap after it included, so nothing moves once it has gone.
    const one = await leave("Late02");
    expect(one.gone).toBe(one.collapsed);
    // The last overdue task takes its heading and the space before the next part with it.
    const part = await leave("Late01");
    expect(part.gone).toBe(part.collapsed);
    expect(part.gone).toBeLessThan(one.gone);
    await page.context().close();
  }, 60_000);

  test("offers no tray checkbox to a reader who may not change tasks", async () => {
    const page = await open(desktop, { canWrite: false });
    await page.getByText("Vertrag Stadtwerke gegenzeichnen", { exact: true }).waitFor();
    expect(await page.locator(`${TRAY} input[type=checkbox]`).count()).toBe(0);
    await page.context().close();
  }, 60_000);

  test("fits Today, the arrows, the period and the page's menus in one header row at every width, Today first, with New event at the top of the sidebar", async () => {
    for (const view of [phone, tablet, { width: 1366, height: 1024, touch: true }, desktop]) {
      const page = await open(view);
      // The approved mockup v7: "Heute ‹ › Zeitraum … Filter · Monat ▾ · Tags ▾" in one row; the title gives way first.
      const row = await page.locator(".k2b-calendar-header").evaluate((header) => {
        const boxes = [
          ...header.querySelectorAll(
            ".k2b-calendar-header__today, .k2b-calendar-header__nav-button, .k2b-calendar-header__title, [data-k2-part='FilterBar'] button",
          ),
        ]
          .map((element) => element.getBoundingClientRect())
          .filter((rect) => rect.width > 0);
        const today = header.querySelector(".k2b-calendar-header__today")!.getBoundingClientRect();
        const first = header.querySelector(".k2b-calendar-header__nav-button")!.getBoundingClientRect();
        return {
          parts: boxes.length >= 5,
          oneRow: Math.max(...boxes.map((rect) => rect.top)) < Math.min(...boxes.map((rect) => rect.bottom)),
          todayFirst: today.right <= first.left,
        };
      });
      expect({ width: view.width, ...row }).toEqual({ width: view.width, parts: true, oneRow: true, todayFirst: true });
      // New event left the calendar's header: it stands at the top of the sidebar (head rule, #4636), on a phone it is the
      // page's main button.
      const create =
        view === phone
          ? page.locator('[data-k2-workspace] > .k2-btn[data-variant="primary"]').getByText("Neuer Termin")
          : page.locator('[data-k2-part="Nav"] [aria-label="Neuer Termin"]');
      await create.waitFor({ state: view === phone ? "visible" : "attached" });
      await page.context().close();
    }
  }, 90_000);

  // Even a long title leaves the checkbox whole and the gap of the chip's other parts before its first letter.
  test("keeps the checkbox of a task whole and a gap away from its title", async () => {
    for (const view of [desktop, phone]) {
      const page = await open(view);
      await page.getByText("Vertrag Stadtwerke gegenzeichnen", { exact: true }).waitFor();
      const chips = await page.locator(`${TRAY} [data-spaces-tray-item]`).evaluateAll((items) =>
        items.flatMap((item) => {
          const box = item.querySelector("[data-k2-mark]")?.getBoundingClientRect();
          const link = item.querySelector("a")?.getBoundingClientRect();
          if (!box || !link) return [];
          const field = item.querySelector(".sp-tray-check")!.getBoundingClientRect();
          return [
            {
              id: item.getAttribute("data-spaces-tray-item"),
              gap: Math.round(link.left - box.right),
              whole: field.width >= box.width - 0.5,
            },
          ];
        }),
      );
      expect(chips.length).toBeGreaterThan(0);
      expect(chips).toEqual(chips.map((chip) => ({ ...chip, gap: 6, whole: true })));
      await page.context().close();
    }
  }, 60_000);
});

test("Enter in the duration plans the task, and a second try takes the first one's error away", async () => {
  const page = await open(desktop);
  try {
    let answers = 0;
    await page.route("**/api/spaces/Space1/items/Late01", (handler) =>
      handler.request().method() === "PATCH" && ++answers === 1 ? handler.abort("internetdisconnected") : handler.fulfill({ json: {} }),
    );
    await page
      .locator('[data-spaces-tray-item="Late01"]')
      .getByRole("button", { name: /einplanen/ })
      .click();
    const dialog = page.getByRole("dialog");
    const minutes = dialog.locator('input[type="number"]');
    await minutes.fill("45");
    await minutes.press("Enter");
    // the message a person sees; the hidden live region for assistive technology keeps its last words
    const error = page.getByText("Keine Verbindung zum Server.", { exact: false }).and(page.locator(":not([data-ui-sdk-announcer])"));
    await error.waitFor();
    // the dialog and what was typed stay for the next try
    expect(await minutes.inputValue()).toBe("45");
    // and so does the focus: Enter tries again
    await dialog.locator('input[type="number"]:focus').waitFor();
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "detached" });
    await page
      .getByText(/eingeplant/)
      .first()
      .waitFor();
    await error.waitFor({ state: "detached" });
    expect(answers).toBe(2);
  } finally {
    await page.context().close();
  }
}, 60_000);

test("planning a tray task with the keyboard preserves the deadline", async () => {
  const page = await open(phone);
  try {
    const route = "**/api/spaces/Space1/items/Late01";
    await page.route(route, (handler) => handler.fulfill({ json: {} }));
    const action = page.locator('[data-spaces-tray-item="Late01"]').getByRole("button", { name: /einplanen/ });
    await action.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    const minutes = dialog.locator('input[type="number"]');
    await minutes.fill("45");
    const write = page.waitForRequest((request) => request.method() === "PATCH" && request.url().endsWith("/Late01"));
    await dialog.getByRole("button", { name: "Einplanen", exact: true }).press("Enter");
    const body = (await write).postDataJSON();
    expect(body.deadline).toBeUndefined();
    expect(body.allDay).toBe(false);
    expect(Date.parse(body.endsAt) - Date.parse(body.startsAt)).toBe(45 * 60000);
    expect(dates.formatDateKey(body.startsAt, dateConfig)).toBe(TODAY);
  } finally {
    await page.context().close();
  }
}, 60000);
