import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { dates } from "@k2b/stdlib";
import type axeCore from "axe-core";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { CalendarItem, SpaceItem, SpaceItemTemplate, SpaceTag, UpdateItem } from "@/contracts";
import { PERSON_COLORS } from "../../../../../../../../../packages/ui/src/surfaces/person-color";
import { browserName, launchBrowser, recordMarks, settled } from "../../../../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../../../../packages/ui/test/ssr-test-plugin";
import { recurrenceConflicts } from "../../../../presentation/recurrence";
import { SPACE_COLORS } from "../../../_components/space-colors";
import type { CalendarTray } from "../workspace/workspace-types";
import { calendarDaysGroups } from "./calendar-days.browser-groups";
import { type SeriesServer, seriesServer } from "./calendar-series.test-fixture";
import { CALENDAR_NEUTRAL_COLOR, CALENDAR_PRIORITY_COLORS } from "./colors";
import { parseCalendarRoute } from "./filter";
import { CALENDAR_DAY_HOURS, type CalendarRange, calendarWindow } from "./range";

// The day and week views are layout and pointer questions: the calendar route renders on the server and then runs its
// real island bundle in a real browser, as the workspace page does, against an API that answers like the server. The
// scratch root sits inside this package's dependencies, so the island bundle resolves Solid from there.
const packageCache = resolve(import.meta.dir, "../../../../../node_modules/.cache");
mkdirSync(packageCache, { recursive: true });
const root = mkdtempSync(join(packageCache, "spaces-calendar-days-browser-"));
const workspaceDir = resolve(import.meta.dir, "../workspace");
registerSsrTestPlugin({ dev: false, verbose: false, rootDir: root, componentRoots: [workspaceDir] });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: CalendarFixture } = await import("./calendar.browser-fixture");

const ui = resolve(import.meta.dir, "../../../../../../../../../packages/ui/dist");
const styleEntries = [
  resolve(import.meta.dir, "../../../../styles/app.css"),
  resolve(import.meta.dir, "../../../../../../../../../packages/cloud/src/styles/global.css"),
];
/** Light screenshots of the day and week views, kept for review. */
const shots = join(packageCache, "calendar-v2-shots", browserName, "days");

// Friday, October 9, 2026, 10:48 in Kiel: the server renders at this time and the browser's clock shows it.
const NOW = new Date("2026-10-09T08:48:00.000Z");
const TODAY = "2026-10-09";
const timeZone = "Europe/Berlin";
const dateConfig = { locale: "de", timeZone, weekStartsOn: 1 as const };
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", import.meta.dir), "utf8");
declare global {
  interface Window {
    axe?: typeof axeCore;
  }
}
const at = (day: string, time: string) => dates.zonedDateTimeToInstant(`2026-${day}T${time}`, timeZone, { disambiguation: "compatible" });
const iso = (time: string, later: number) => new Date(Date.parse(time) + later).toISOString();
const hrefOf = (date: string, view = "day") => `/app/spaces/Space1?view=calendar&cv=${view}&cd=${date}`;

// Invented demo data: a logistics team in autumn.
const tags: SpaceTag[] = [
  { id: "Tag001", spaceId: "Space1", name: "Touren", color: "#0ea5e9" },
  { id: "Tag002", spaceId: "Space1", name: "Lager", color: "#f59e0b" },
  { id: "Tag003", spaceId: "Space1", name: "Einkauf", color: "#8b5cf6" },
  { id: "Tag004", spaceId: "Space1", name: "Team", color: "#14b8a6" },
  { id: "Tag005", spaceId: "Space1", name: "Messe", color: "#ec4899" },
  { id: "Tag006", spaceId: "Space1", name: "Kunde", color: "#ef4444" },
];
const [touren, lager, einkauf, team, messe, kunde] = tags as [SpaceTag, SpaceTag, SpaceTag, SpaceTag, SpaceTag, SpaceTag];
const columns = [{ id: "Col001", spaceId: "Space1", name: "Offen", color: "#a1a1aa", rank: "1", isDone: false }];
const base = {
  spaceId: "Space1",
  spaceName: "Team Logistik",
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
  columnId: "Col001",
  assignees: [],
  activeBlockerCount: 0,
} satisfies Omit<CalendarItem, "id" | "title">;
const event = (
  id: string,
  title: string,
  day: string,
  start: string,
  endDay: string,
  end: string,
  tag: SpaceTag,
  extra: Partial<CalendarItem> = {},
) => ({
  ...base,
  id,
  title,
  startsAt: at(day, start),
  endsAt: at(endDay, end),
  tags: [tag],
  ...extra,
});
const task = (id: string, title: string, day: string, time: string, tag: SpaceTag, extra: Partial<CalendarItem> = {}) => ({
  ...base,
  id,
  title,
  deadline: at(day, time),
  tags: [tag],
  ...extra,
});
const allDay = (id: string, title: string, first: string, after: string, tag: SpaceTag) => ({
  ...base,
  id,
  title,
  allDay: true,
  startsAt: at(first, "00:00"),
  // The midnight after the last day, as Spaces stores all-day ranges.
  endsAt: at(after, "00:00"),
  tags: [tag],
});
const sample = (): CalendarItem[] => [
  event("Week05", "Wochenstart", "10-05", "09:00", "10-05", "09:30", team),
  event("Revw05", "Touren-Review September", "10-05", "13:00", "10-05", "14:30", touren),
  event("Ware06", "Wareneingang Großlieferung", "10-06", "08:00", "10-06", "12:00", lager, { priority: "high" }),
  task("Zoll07", "Zollpapiere Lieferung 4711", "10-07", "12:00", einkauf, { priority: "urgent" }),
  event("Hage08", "Kundentermin Hagedorn GmbH", "10-08", "10:00", "10-08", "11:00", kunde, { location: "Videocall" }),
  event("Stand9", "Standup", "10-09", "09:15", "10-09", "09:30", team),
  event("Call09", "Lieferantencall Spedition Nord", "10-09", "10:30", "10-09", "11:15", einkauf, { location: "Telefon" }),
  event("Lunch9", "Mittag mit Team Lager", "10-09", "12:30", "10-09", "13:15", team),
  event("Tour09", "Tourenplanung KW 43", "10-09", "14:00", "10-09", "15:30", touren),
  task("Fracht", "Frachtbriefe prüfen", "10-09", "16:00", lager),
  event("Wabs09", "Wochenabschluss", "10-09", "16:30", "10-09", "17:00", team),
  event("Sond10", "Sonderschicht Lager", "10-10", "08:00", "10-10", "12:00", lager),
  event("Invt12", "Inventur-Vorbereitung", "10-12", "10:00", "10-12", "12:00", lager),
  event("Fahr13", "Fahrerschulung Ladungssicherung", "10-13", "08:30", "10-13", "16:00", touren, { location: "Halle 1" }),
  event("Scan13", "Wartung Scanner-System", "10-13", "23:00", "10-14", "01:30", lager),
  event("Bewe14", "Bewerbungsgespräch Disponent", "10-14", "09:00", "10-14", "10:00", team),
  event("Budg14", "Budgetrunde Q4", "10-14", "16:00", "10-14", "17:00", einkauf, { priority: "high" }),
  task("Plan14", "Tourenplan KW 43 freigeben", "10-14", "16:00", touren, { priority: "high" }),
  event("Retr16", "Retro Herbstsaison", "10-16", "14:00", "10-16", "15:00", team),
  event("Umzu16", "Nachtumzug Regalreihe C", "10-16", "22:00", "10-17", "04:00", lager, { priority: "high" }),
  allDay("Vide19", "Schulungsvideos drehen", "10-19", "10-22", team),
  event("Lind20", "Kundentermin Lindner Logistik", "10-20", "10:00", "10-20", "11:00", kunde),
  allDay("Mess22", "Messe Logistik Nord, Hamburg", "10-22", "10-28", messe),
  event("Gesp23", "Messe: Gespräch Brandt & Söhne", "10-23", "15:00", "10-23", "16:00", messe),
  event("Nach28", "Messe-Nachbereitung", "10-28", "10:00", "10-28", "11:30", messe),
];
/** The reader the page renders for. */
const READER = "99999999-9999-4999-8999-999999999999";
const trayTask = (id: string, title: string, deadline: string | null = null, extra: Partial<SpaceItem> = {}): SpaceItem => ({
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
  ...extra,
});
const sampleTray = (): CalendarTray => ({
  overdue: { items: [trayTask("Late01", "Reklamation Hagedorn beantworten", at("10-08", "17:00"))], total: 1 },
  undated: {
    items: [trayTask("Open01", "Regalbeschriftung erneuern", null, { tags: [lager] }), trayTask("Open02", "Notfallplan aktualisieren")],
    total: 2,
  },
});

/** Whether the calendar query places an item in the days: events overlap them, tasks are due in them, nights included. */
const inRange = (item: CalendarItem, range: CalendarRange) => {
  const from = Date.parse(range.from);
  const to = Date.parse(range.to) + CALENDAR_DAY_HOURS[0] * 3_600_000;
  if (item.startsAt && item.endsAt) return Date.parse(item.startsAt) < to && Date.parse(item.endsAt) > from;
  return Boolean(item.deadline) && Date.parse(item.deadline!) >= from && Date.parse(item.deadline!) < to;
};
const rangeOf = (view: string, date: string, from?: string | null, to?: string | null): CalendarRange =>
  from && to ? { from, to } : calendarWindow(view === "week" ? "week" : "day", new Date(date), dateConfig);
/** The tray as the server answers it: open tasks without a time slot, so a task planned into the day leaves it. */
const waitingTray = (tray: CalendarTray): CalendarTray => {
  const waiting = (list: CalendarTray["overdue"]) => {
    const items = list.items.filter((entry) => !(entry.startsAt && entry.endsAt));
    return { items, total: items.length };
  };
  return { overdue: waiting(tray.overdue), undated: waiting(tray.undated) };
};

type Case = { html: string; items: CalendarItem[]; tray: CalendarTray; series?: SeriesServer };

// Invented templates of the same team; `&tpl=1` puts them into the calendar's "+" menus and quick create.
const calendarTemplate = (id: string, kind: "task" | "event", name: string, patch: Partial<SpaceItemTemplate>): SpaceItemTemplate => ({
  id,
  spaceId: "Space1",
  kind,
  name,
  icon: null,
  title: name,
  description: null,
  priority: null,
  tags: [],
  assignees: [],
  assignCreator: false,
  checklist: [],
  estimatedDurationMinutes: null,
  location: null,
  url: null,
  allDay: false,
  durationMinutes: null,
  timeOfDay: null,
  dateRule: { type: "none" },
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  ...patch,
});
const calendarTemplates: SpaceItemTemplate[] = [
  calendarTemplate("Tpl001", "event", "Kundentermin", {
    icon: "ti ti-users",
    title: "Kundentermin ",
    timeOfDay: "10:00",
    durationMinutes: 60,
  }),
  calendarTemplate("Tpl002", "event", "Lieferantenbesuch", { icon: "ti ti-truck", durationMinutes: 90, location: "Halle 2" }),
  calendarTemplate("Tpl003", "task", "Wochenbericht", {
    icon: "ti ti-report",
    title: "Wochenbericht KW {{week}}",
    checklist: ["Zahlen holen", "Bericht schicken", "Ablage"],
    dateRule: { type: "weekdays", weekdays: ["FR"] },
  }),
];

const serverBody = (options: { canWrite: boolean; items: CalendarItem[]; tray: CalendarTray; href: string }) => {
  setSystemTime(NOW);
  try {
    const route = parseCalendarRoute(new URL(options.href, "http://spaces.local"), dateConfig);
    const range = rangeOf(route.view, route.date);
    return renderToString(() =>
      createComponent(CalendarFixture, {
        locale: "de",
        space: { id: "Space1", name: "Project", color: "#15803d" },
        baseUrl: options.href,
        columns,
        tags,
        templates: options.href.includes("tpl=1") ? calendarTemplates : [],
        initialState: {
          ...route,
          range,
          items: options.items.filter((item) => inRange(item, range)),
          tray: route.view === "day" ? options.tray : null,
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
const viewRequests: Array<{ href: string; from: string | null; to: string | null; includeTray: string | null }> = [];
const writes: Array<{ method: string; path: string; body: unknown }> = [];
/** Paths of writes the server refuses. */
const refused = new Set<string>();
/** Paths of events whose repetition someone changed meanwhile. */
const repeatsDifferently = new Set<string>();
/** Series that the server keeps as they are by now, whatever the page still shows of them. */
const seriesNow = new Map<string, Pick<SpaceItem, "startsAt" | "endsAt" | "allDay" | "recurrence">>();
/** Holds the answer to a write of such a series until the test lets it go. */
let holdWrite: Promise<void> | undefined;
/** Tasks someone has claimed since the page was read; a fresh read of one names the claim. */
const claimedNow = new Set<string>();
/** A work claim as the API carries it on a task. */
const claimOf = (displayName: string) => ({
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  actor: { kind: "user" as const, id: "88888888-8888-4888-8888-888888888888" },
  displayName,
  avatarHash: null,
  claimedAt: "2026-10-09T08:00:00.000Z",
});
/** Holds the answer to a range request until the test lets it go. */
let hold: (from: string | null) => Promise<void> = async () => {};
let browser: Browser;

beforeAll(async () => {
  axeScript = await Bun.file(Bun.resolveSync("axe-core/axe.min.js", ui)).text();
  mkdirSync(shots, { recursive: true });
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
      if (url.pathname === "/api/spaces/workspace/view") {
        const href = url.searchParams.get("href") ?? "";
        const from = url.searchParams.get("from");
        const to = url.searchParams.get("to");
        viewRequests.push({ href, from, to, includeTray: url.searchParams.get("includeTray") });
        const route = parseCalendarRoute(new URL(href, "http://spaces.local"), dateConfig);
        const range = rangeOf(route.view, route.date, from, to);
        const body = {
          kind: "calendar",
          ...route,
          range,
          items: (data?.items ?? []).filter((item) => inRange(item, range)),
          tray: route.view === "day" && url.searchParams.get("includeTray") !== "false" && data ? waitingTray(data.tray) : null,
        };
        await hold(from);
        return Response.json(body);
      }
      // Whether a series still makes the event of a date itself; a series that no test changes always does.
      if (url.searchParams.has("recurrence_id") && url.pathname.endsWith("/detail")) {
        const asked = `${url.pathname.slice("/api/spaces/Space1".length)}?recurrence_id=${url.searchParams.get("recurrence_id")}`;
        return data?.series?.handle("GET", asked, null) ?? Response.json({ recurringContext: { isOverride: false } });
      }
      const item = /^\/api\/spaces\/Space1\/items\/(\w+)$/.exec(url.pathname);
      const read = item && data?.series?.handle("GET", `/items/${item[1]}`, null);
      if (read && request.method === "GET") return read;
      if (item && request.method === "GET") {
        // An entry the calendar shows reads back with its own fields, as a copy of it needs them.
        const shown = data?.items.find((entry) => entry.id === item[1] || entry.recurringEventId === item[1]);
        return Response.json({
          ...trayTask(item[1]!, shown?.title ?? item[1]!),
          ...(shown
            ? {
                startsAt: shown.startsAt,
                endsAt: shown.endsAt,
                allDay: shown.allDay,
                deadline: shown.deadline,
                location: shown.location,
                recurrence: shown.recurrence,
                tags: shown.tags,
              }
            : {}),
          ...seriesNow.get(item[1]!),
          claim: claimedNow.has(item[1]!) ? claimOf("Jonas Weber") : null,
        });
      }
      if (request.method !== "GET" && url.pathname.startsWith("/api/spaces/Space1/items")) {
        const body = request.headers.get("content-type")?.includes("json") ? await request.json() : null;
        writes.push({ method: request.method, path: url.pathname, body });
        const answered = data?.series?.handle(request.method, url.pathname.slice("/api/spaces/Space1".length), body);
        if (answered) return answered;
        if (repeatsDifferently.has(url.pathname))
          return Response.json({ code: "RECURRENCE_CONFLICT", message: "Repetition changed" }, { status: 409 });
        const kept = item && seriesNow.get(item[1]!);
        if (kept && request.method === "PATCH") {
          await holdWrite;
          const patch = body as UpdateItem;
          if (recurrenceConflicts(patch, kept.recurrence, dateConfig))
            return Response.json({ code: "RECURRENCE_CONFLICT", message: "Repetition changed" }, { status: 409 });
          const { startsAt = kept.startsAt, endsAt = kept.endsAt, allDay = kept.allDay } = patch;
          seriesNow.set(item[1]!, { startsAt, endsAt, allDay, recurrence: kept.recurrence && { ...kept.recurrence, dtstart: startsAt } });
          return Response.json({ ...trayTask(item[1]!, item[1]!), ...seriesNow.get(item[1]!) });
        }
        if (refused.has(url.pathname))
          return Response.json(
            // A task claimed meanwhile refuses its time slot with the service's own words.
            { message: item && claimedNow.has(item[1]!) ? "Release the task claim before converting it to an event" : "Refused" },
            { status: 409 },
          );
        if (request.method === "PATCH" && item && data) {
          // As the server stores it: the fields the change names, the others as they were. A task planned from the
          // tray joins the calendar with its deadline.
          const id = item[1]!;
          const patch = body as Partial<CalendarItem>;
          const waiting = [...data.tray.overdue.items, ...data.tray.undated.items].find((entry) => entry.id === id);
          if (waiting) Object.assign(waiting, patch);
          const shown = data.items.find((entry) => entry.id === id);
          if (shown) Object.assign(shown, patch);
          else if (waiting) data.items.push({ ...base, id, title: waiting.title, deadline: waiting.deadline, ...patch });
          return Response.json({ ...trayTask(id, id), ...patch });
        }
        if (request.method === "POST" && url.pathname === "/api/spaces/Space1/items" && data) {
          // As the server stores it: a created entry with a time is in the next read of its range, with its tags.
          const created = body as Partial<CalendarItem> & { tagIds?: string[] };
          const id = `New${String(data.items.filter((entry) => entry.id.startsWith("New")).length + 1).padStart(3, "0")}`;
          if (created.startsAt || created.deadline)
            data.items.push({
              ...base,
              id,
              title: created.title ?? "Neu",
              columnId: created.columnId ?? base.columnId,
              startsAt: created.startsAt ?? null,
              endsAt: created.endsAt ?? null,
              allDay: created.allDay ?? false,
              deadline: created.deadline ?? null,
              location: created.location ?? null,
              tags: tags.filter((tag) => created.tagIds?.includes(tag.id)),
            });
          return Response.json(trayTask(id, created.title ?? "Neu"));
        }
        return Response.json(trayTask("New001", (body as { title?: string } | null)?.title ?? "Neu"));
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

afterEach(async () => {
  await Promise.all(browser.contexts().map((context) => context.close()));
  cases.clear();
});

const pageHtml = (options: { canWrite: boolean; items: CalendarItem[]; tray: CalendarTray; href: string; theme?: "light" | "dark" }) =>
  `<!doctype html><html lang="de" class="${options.theme ?? "light"}"><head><title>Project calendar</title><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<link rel="stylesheet" href="/ui/onest.css"><link rel="stylesheet" href="/ui/tabler.css"><style>${css}</style>` +
  "<style>solid-client,solid-island{display:contents}</style></head>" +
  `<body class="k2b-ui" style="margin:0"><main class="k2-ui" data-k2-host-navigation style="display:flex;flex-direction:column;height:100dvh;box-sizing:border-box">${serverBody(options)}</main>` +
  `<script type="module">document.querySelectorAll('solid-island').forEach((e)=>import('/_ssr/'+e.dataset.id+'.js'))</script></body></html>`;

let caseCounter = 0;
type View = { width: number; height: number; touch: boolean };
const phone: View = { width: 390, height: 844, touch: true };
const tablet: View = { width: 1024, height: 1366, touch: true };
const desktop: View = { width: 1440, height: 900, touch: false };

const open = async (
  view: View,
  options: {
    canWrite?: boolean;
    href?: string;
    motion?: boolean;
    ready?: string;
    theme?: "light" | "dark";
    items?: CalendarItem[];
    tray?: CalendarTray;
    series?: SeriesServer;
  } = {},
): Promise<Page> => {
  const id = `case${++caseCounter}`;
  const href = options.href ?? hrefOf(TODAY);
  const items = options.items ?? sample();
  const tray = options.tray ?? sampleTray();
  cases.set(id, {
    html: pageHtml({ canWrite: options.canWrite ?? true, items, tray, href, theme: options.theme }),
    items,
    tray,
    series: options.series,
  });
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    isMobile: view.touch && browserName === "chromium",
    hasTouch: view.touch,
    timezoneId: timeZone,
    locale: "de-DE",
    colorScheme: options.theme ?? "light",
    reducedMotion: options.motion ? "no-preference" : "reduce",
    extraHTTPHeaders: { "x-case": id },
  });
  await context.clock.setFixedTime(NOW);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.setDefaultNavigationTimeout(10_000);
  await page.goto(`${server.url}${href.slice(1)}`);
  await page.evaluate(() => window.document.fonts.ready);
  await page.waitForFunction(
    (ready) => Boolean((document.querySelector(ready) as { $$click?: unknown } | null)?.$$click),
    options.ready ?? "[data-calendar-event]",
    { timeout: 15_000 },
  );
  await settled(page);
  const route = new URL(href, server.url);
  if (route.searchParams.get("cv") === "week" && !view.touch) {
    const first = dates.formatDateKey(dates.startOfWeek(new Date(route.searchParams.get("cd")!), dateConfig), dateConfig);
    await page.waitForURL((url) => url.searchParams.get("cd") === first);
  } else if (route.searchParams.get("cv") === "day") {
    await page.waitForFunction(() => document.querySelector(".k2b-calendar-header__today")?.getAttribute("data-direction") === "here");
  }
  return page;
};
const box = async (page: Page, selector: string) => {
  await settled(page);
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} is not on screen`);
  return { x: Math.round(found.x), y: Math.round(found.y), width: Math.round(found.width), height: Math.round(found.height) };
};
const DAYS = ".k2b-calendar-days__scroll";
const WEEK = ".k2b-calendar-week__scroll";
const band = (id: string) => `.k2b-calendar-band[data-calendar-entry="${id}"]`;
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
/** A sideways gesture is complete once the strip snapped and its visible day committed to the URL. */
const weekRested = (page: Page, previousLeft: number) =>
  page.waitForFunction((previous) => {
    const scroller = document.querySelector<HTMLElement>(".k2b-calendar-week__scroll")!;
    const columns = [...scroller.querySelectorAll<HTMLElement>("[data-calendar-column]")];
    const width = columns[0]!.getBoundingClientRect().width;
    const index = Math.round(scroller.scrollLeft / width);
    return (
      scroller.scrollLeft > previous &&
      Math.abs(scroller.scrollLeft / width - index) < 0.02 &&
      new URL(location.href).searchParams.get("cd") === columns[index]?.dataset.calendarBody
    );
  }, previousLeft);
const title = (page: Page) => page.locator(".k2b-calendar-header__title > span").first().textContent();
/** Runs a command the calendar published for the page's shortcut dispatcher, as its key would. */
const runCommand = (page: Page, id: string) =>
  page.evaluate((command) => {
    const detail = { commands: [] as Array<{ id: string; action: () => void }> };
    window.dispatchEvent(new CustomEvent("cloud.command.collect", { detail }));
    detail.commands.find((entry) => entry.id === command)?.action();
  }, id);
/**
 * Notes every item the page opens in its detail, and marks the document: a full page load would lose the mark. The
 * workspace's detail island commits these; this page has none, so the URL stays.
 */
const watchDetail = (page: Page) =>
  page.evaluate(() => {
    const state = window as unknown as { opened: string[]; sameDocument: boolean };
    state.opened = [];
    state.sameDocument = true;
    window.addEventListener("spaces-detail-navigation", (event) => {
      const detail = (event as CustomEvent<{ href: string; itemId: string | null }>).detail;
      if (detail.itemId) state.opened.push(detail.href);
    });
  });
const opened = async (page: Page) => {
  await page.waitForFunction(() => (window as unknown as { opened?: string[] }).opened?.length);
  return page.evaluate(() => {
    const state = window as unknown as { opened: string[]; sameDocument?: boolean };
    return { href: state.opened.at(-1)!, sameDocument: state.sameDocument === true };
  });
};
/** The hours of the day view at this size: the distance from one hour line to the next. */
const hourHeight = async (page: Page) => {
  await settled(page);
  return page
    .locator(".k2b-calendar-days__day[data-today] .k2b-calendar-days__hour")
    .evaluateAll((hours) => hours[1]!.getBoundingClientRect().top - hours[0]!.getBoundingClientRect().top);
};
/** Drags an entry by its title, from its middle, by `dy` pixels. */
const dragBy = async (page: Page, selector: string, dy: number) => {
  await settled(page);
  const area = (await page.locator(selector).boundingBox())!;
  const x = area.x + Math.min(area.width / 2, 40);
  const y = area.y + area.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + dy / 2, { steps: 4 });
  await page.mouse.move(x, y + dy, { steps: 4 });
  await page.mouse.up();
};
/** Waits until `read` returns a value, as the page answers asynchronously. */
const eventually = async <T>(read: () => T | undefined | null): Promise<T> => {
  const deadline = performance.now() + 5_000;
  while (performance.now() < deadline) {
    const value = read();
    if (value !== undefined && value !== null) return value;
    await Bun.sleep(25);
  }
  throw new Error(`The fixture did not observe: ${read.toString()}`);
};

/** Time changes refresh the canonical snapshot; inspect their final presentation after that read completed. */
const withRefreshedCalendar = async (page: Page, change: () => Promise<void>) => {
  const [snapshot] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/api/spaces/workspace/view"),
    change(),
  ]);
  await snapshot.finished();
  await settled(page);
};

describe(`Spaces day and week views in ${browserName}`, () => {
  test(`[${calendarDaysGroups.quickCreate}] quick create with no templates offers creation without an empty heading`, async () => {
    for (const view of [desktop, phone]) {
      const page = await open(view);
      try {
        await page.locator(".k2b-calendar-days__day[data-today] .k2b-calendar-gap__button").filter({ hasText: "1 Std. 15 frei" }).click();
        const quick = page.locator(".k2b-calendar-popover:popover-open");
        await quick.getByRole("button", { name: /^Vorlage · Terminvorlage für Fr 9\. Okt$/ }).click();
        const menu = page.locator('[data-k2-part="Menu"]');
        await menu.getByRole("menuitem", { name: /^Vorlage erstellen/ }).waitFor();
        expect(await menu.getByText(/^Terminvorlagen/).count()).toBe(0);
        expect(await menu.getByText("Der gewählte Zeitraum bleibt, die Vorlage füllt den Rest.", { exact: true }).count()).toBe(0);
      } finally {
        await page.context().close();
      }
    }
  }, 60_000);

  test.each([desktop, phone])(
    `[${calendarDaysGroups.quickCreate}] quick create uses v2 controls, stays in the viewport, and returns focus on Escape at %j`,
    async (view) => {
      mkdirSync(shots, { recursive: true });
      const page = await open(view, { href: `${hrefOf(TODAY)}&tpl=1` });
      try {
        const trigger = page.locator(".k2b-calendar-days__day[data-today] .k2b-calendar-gap__button").filter({ hasText: "1 Std. 15 frei" });
        await trigger.focus();
        await trigger.click();
        const popover = page.locator(".k2b-calendar-popover:popover-open");
        await popover.waitFor();
        await popover.getByRole("textbox").fill("Rückruf Spedition");
        await popover.getByRole("radio", { name: "Aufgabe", exact: true }).click();
        await popover.getByRole("radio", { name: "Termin", exact: true }).click();
        expect(await popover.locator("[data-spaces-quick-create-when]").textContent()).toBe("Fr 9. Okt · 11:15–12:30");
        await settled(page);
        const footer = await popover.getByRole("button", { name: "Anlegen", exact: true }).boundingBox();
        const font = await popover.getByRole("textbox").evaluate(async (input) => {
          await document.fonts.ready;
          return { family: getComputedStyle(input).fontFamily, plexLoaded: document.fonts.check('14px "Onest"') };
        });
        expect(font.family).toContain("Onest");
        expect(font.plexLoaded).toBe(true);
        await page.addScriptTag({ content: axeScript });
        expect(
          await page.evaluate<unknown[]>(
            "axe.run('.sp-qc').then(result => result.violations.map(({id, nodes}) => ({id, targets: nodes.map(node => node.target)})))",
          ),
        ).toEqual([]);
        await page.screenshot({ path: join(shots, `quick-create-light-${view.width}.png`) });
        await popover.getByRole("button", { name: /^Vorlage · Terminvorlage für Fr 9\. Okt$/ }).click();
        try {
          await page
            .locator('[data-k2-part="Menu"]')
            .getByRole("menuitem", { name: /^Lieferantenbesuch/ })
            .click();
        } catch (failure) {
          // A native modal can make a detached menu inert without an inert attribute; retain both surfaces as evidence.
          console.error("quick-create menu DOM", {
            viewport: view,
            dom: await page.evaluate(() => {
              const menu = document.querySelector('[data-k2-part="Menu"]');
              return {
                active: document.activeElement?.outerHTML ?? null,
                menu: menu?.outerHTML.slice(0, 1600) ?? null,
                inertAncestor: menu?.closest("[inert]")?.outerHTML.slice(0, 1600) ?? null,
                dialogs: [...document.querySelectorAll("dialog[open]")].map((dialog) => ({
                  html: dialog.outerHTML.slice(0, 1600),
                  modal: dialog.matches(":modal"),
                  containsMenu: menu ? dialog.contains(menu) : false,
                })),
                popovers: [...document.querySelectorAll("[popover]")].map((popover) => ({
                  html: popover.outerHTML.slice(0, 1600),
                  open: popover.matches(":popover-open"),
                  containsMenu: menu ? popover.contains(menu) : false,
                })),
              };
            }),
          });
          throw failure;
        }
        await page.getByRole("alertdialog").getByRole("button", { name: "Ersetzen", exact: true }).click();
        await page.locator('[data-k2-part="Menu"]').waitFor({ state: "hidden" });
        expect(await popover.getByRole("textbox").inputValue()).toBe("Lieferantenbesuch");
        await settled(page);
        expect(await popover.getByRole("button", { name: "Anlegen", exact: true }).boundingBox()).toEqual(footer);
        const bounds = await popover.boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(view.width);
        expect(bounds!.y).toBeGreaterThanOrEqual(0);
        expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(view.height);
        await page.keyboard.press("Escape");
        await popover.waitFor({ state: "hidden" });
        expect(await trigger.evaluate((button) => document.activeElement === button)).toBe(true);
      } finally {
        await page.context().close();
      }
    },
    60_000,
  );

  test(`[${calendarDaysGroups.dayLayout}] show the days down the page from 06:00, with the night of the day before folded and empty days merged`, async () => {
    const page = await open(desktop);
    const unused = await page
      .locator(".k2b-calendar-days__track")
      .evaluate((track) => track.closest(".k2b-calendar-days__scroll")!.clientWidth - track.getBoundingClientRect().width);
    expect(Math.abs(unused)).toBeLessThanOrEqual(1);
    // Today opens with now in view, below today's heading.
    const heading = page.locator(".k2b-calendar-days__day[data-today] .k2b-calendar-days__head");
    expect(await heading.textContent()).toContain("Heute");
    expect(await heading.textContent()).toContain("Freitag, 9. Oktober");
    expect(await page.locator(".k2b-calendar-header__title > span").first().textContent()).toBe("Oktober 2026");
    // No weather on the day heads (mockup v7 draws none; QA round 22): Spaces reads none and passes none.
    expect(await page.locator(".k2b-calendar-days__badge, .k2b-calendar-week__badge, .k2b-calendar-month__badge").count()).toBe(0);
    // The day starts at six; the night is a folded row unless an entry lies in it.
    const today = page.locator(".k2b-calendar-days__day[data-today]");
    expect(await today.locator(".k2b-calendar-days__hour").first().textContent()).toBe("06:00");
    expect(await today.locator(".k2b-calendar-fold").textContent()).toContain("Nacht · 22–06");
    const tuesday = page.locator('.k2b-calendar-days__day[data-calendar-keys="2026-10-13"]');
    expect(await tuesday.locator(".k2b-calendar-night__bar").textContent()).toContain("Nacht · Di 13. → Mi 14.");
    expect(await tuesday.locator(band("Scan13")).count()).toBe(1);
    // Sunday holds nothing and folds into one row.
    const sunday = page.locator('.k2b-calendar-days__day[data-calendar-keys="2026-10-11"]');
    expect(await sunday.getAttribute("data-empty")).toBe("true");
    expect(await sunday.locator(".k2b-calendar-days__empty").textContent()).toContain("Nichts geplant");
    // The running event is marked as running and says what is left.
    expect(await page.locator(band("Call09")).getAttribute("data-running")).toBe("true");
    expect(await page.locator(band("Call09")).textContent()).toContain("noch 27 Min");
    // Free time is labelled; a deadline is a dashed line with a box.
    expect(await today.locator(".k2b-calendar-gap__button").first().textContent()).toContain("frei");
    await page.getByRole("checkbox", { name: "Erledigt: Frachtbriefe prüfen" }).waitFor();
    // The Today button shows a calm dot while today is on screen.
    expect(await page.locator(".k2b-calendar-header__today").getAttribute("data-direction")).toBe("here");
    await page.screenshot({ path: join(shots, "day-desktop-1440.png") });
    await page.locator(DAYS).evaluate((element) => element.scrollBy(0, 1400));
    await page.waitForFunction(() => document.querySelector(".k2b-calendar-header__today")?.getAttribute("data-direction") === "up");
    expect(await page.locator(".k2b-calendar-header__today").getAttribute("data-direction")).toBe("up");
    await page.screenshot({ path: join(shots, "day-night-desktop-1440.png") });
    await page.context().close();

    for (const [name, view] of [
      ["day-phone-390", phone],
      ["day-ipad-1024", tablet],
    ] as const) {
      const small = await open(view);
      expect(await small.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      await small.screenshot({ path: join(shots, `${name}.png`) });
      await small.context().close();
    }
  }, 40_000);

  // One truth for both ways to a day: the toolbar's count and the day view's empty line follow the same rule.
  test(`[${calendarDaysGroups.dayLayout}] a day the night before still reaches into is free from 06:00, opened directly and in its row below the day before`, async () => {
    const direct = await open(desktop, { items: [event("Nach08", "Nachtlieferung", "10-08", "23:30", "10-09", "01:30", lager)] });
    try {
      const line = direct.locator(".sp-cal-toolbar").getByText("Ab 06:00 frei", { exact: true });
      await line.waitFor();
      // The line keeps one width for all it says, so it moves nothing beside it; the words must fit in it.
      expect(await line.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
      expect(await direct.locator(".sp-cal-toolbar").textContent()).not.toContain("Nichts geplant");
      // The picture the server sends says it too, before the calendar reports the days in view.
      expect(await (await direct.request.get(direct.url())).text()).toContain("Ab 06:00 frei");
    } finally {
      await direct.context().close();
    }
    const scrolled = await open(desktop, {
      items: [
        event("Schi09", "Schicht Lager", "10-09", "08:00", "10-09", "12:00", lager),
        event("Nach09", "Nachtlieferung", "10-09", "23:30", "10-10", "01:30", lager),
      ],
    });
    try {
      await scrolled.locator(".sp-cal-toolbar").getByText("2 Einträge", { exact: true }).waitFor();
      const next = scrolled.locator('.k2b-calendar-days__day[data-calendar-keys^="2026-10-10"]');
      expect(await next.locator(".k2b-calendar-days__empty-status").textContent()).toBe("Ab 06:00 nichts geplant");
    } finally {
      await scrolled.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.dayLayout}] an entry over midnight never cuts the date the open night writes there`, async () => {
    for (const [name, view] of [
      ["desktop-1440", desktop],
      ["phone-390", phone],
    ] as const) {
      const page = await open(view, {
        items: [
          event("Kurz09", "Nachtlieferung", "10-09", "23:30", "10-10", "00:30", lager),
          event("Frei10", "Spätschicht", "10-10", "22:00", "10-10", "22:45", lager),
          event("Knap11", "Übergabe", "10-11", "23:45", "10-12", "00:00", lager),
        ],
      });
      try {
        const night = (key: string) => page.locator(`.k2b-calendar-days__day[data-calendar-keys="2026-10-${key}"]`);
        await night("11").locator(band("Knap11")).waitFor();
        // A night with room says when the next date starts; an entry in its place has the bar name both dates.
        expect(await night("10").locator(".k2b-calendar-days__midnight").allTextContents()).toEqual(["So 11. Okt"]);
        expect(await night("09").locator(".k2b-calendar-night__bar").textContent()).toContain("Nacht · Fr 9. → Sa 10.");
        await settled(page);
        const cut = await page.evaluate(() => {
          const boxes = [...document.querySelectorAll(".k2b-calendar-band")].map((element) => element.getBoundingClientRect());
          return [...document.querySelectorAll(".k2b-calendar-days__midnight")]
            .filter((label) => {
              const date = label.getBoundingClientRect();
              return boxes.some(
                (entry) => entry.top < date.bottom && entry.bottom > date.top && entry.left < date.right && entry.right > date.left,
              );
            })
            .map((label) => label.textContent);
        });
        expect({ name, cut }).toEqual({ name, cut: [] });
        await night("09").locator(band("Kurz09")).scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(shots, `day-midnight-${name}.png`) });
      } finally {
        await page.context().close();
      }
    }
  }, 40_000);

  test(`[${calendarDaysGroups.dayCreation}] the head's Space menu offers both kinds of templates, and the quick create takes a template`, async () => {
    const page = await open(desktop, { href: `${hrefOf(TODAY)}&tpl=1` });
    try {
      // Head rule (#4636): New event is the sidebar's main action; the ways to create, templates too, are in the Space menu.
      const head = page.locator('[data-k2-workspace] > div[data-k2-column] > [data-slot="head"]');
      expect(await head.getByRole("button", { name: "Neuer Termin" }).count()).toBe(0);
      await head.getByRole("button", { name: "Space-Menü" }).click();
      const menu = page.getByRole("menu");
      await menu.waitFor();
      const labels = await menu.locator("[role='menuitem'] .k2-mi-label").allTextContents();
      const from = labels.indexOf("Leerer Termin");
      expect(labels.slice(from, from + 6)).toEqual([
        "Leerer Termin",
        "Leere Aufgabe mit Frist",
        "Vorlage erstellen …",
        "Kundentermin",
        "Lieferantenbesuch",
        "Wochenbericht",
      ]);
      await page.screenshot({ path: join(shots, "plus-toolbar-menu-1440.png") });
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });

      // The quick create in free time offers Template at a fixed width; a template fills the title, the slot stays.
      await page.locator(".k2b-calendar-days__day[data-today] .k2b-calendar-gap__button").filter({ hasText: "1 Std. 15 frei" }).click();
      const popover = page.locator(".k2b-calendar-popover:popover-open");
      await popover.waitFor();
      const trigger = popover.getByRole("button", { name: "Vorlage" });
      await settled(page);
      const details = await popover.getByRole("button", { name: "Mit Details" }).boundingBox();
      const footer = await popover.getByRole("button", { name: "Anlegen" }).boundingBox();
      await trigger.click();
      const templates = page.locator('[data-k2-part="Menu"]');
      await templates.waitFor();
      await popover
        .locator("[data-spaces-quick-create-from]")
        .getByText("Der gewählte Zeitraum bleibt, die Vorlage füllt den Rest.", { exact: true })
        .waitFor();
      await templates.getByText("Terminvorlagen · Fr 9. Okt", { exact: true }).waitFor();
      await page.screenshot({ path: join(shots, "plus-quick-create-templates-1440.png") });
      await templates.getByRole("menuitem", { name: /^Lieferantenbesuch/ }).click();
      await settled(page);
      expect(await popover.getByRole("textbox").inputValue()).toBe("Lieferantenbesuch");
      expect(await popover.locator("[data-spaces-quick-create-from]").textContent()).toBe("Ort Halle 2 · Zeit aus dem Zeitraum");
      expect(await popover.locator("[data-spaces-quick-create-when]").textContent()).toBe("Fr 9. Okt · 11:15–12:30");
      // Choosing a template moves nothing in the quick create.
      expect(await popover.getByRole("button", { name: "Mit Details" }).boundingBox()).toEqual(details);
      expect(await popover.getByRole("button", { name: "Anlegen" }).boundingBox()).toEqual(footer);
      await page.screenshot({ path: join(shots, "plus-quick-create-chosen-1440.png") });
      writes.splice(0);
      await popover.getByRole("button", { name: "Anlegen" }).click();
      await eventually(() => writes.find((write) => write.method === "POST"));
      expect(writes.find((write) => write.method === "POST")?.body).toMatchObject({
        title: "Lieferantenbesuch",
        location: "Halle 2",
        startsAt: at("10-09", "11:15"),
        endsAt: at("10-09", "12:30"),
      });
    } finally {
      await page.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.dayCreation}] creates in free time through the quick create, and checks a task off with its box`, async () => {
    const page = await open(desktop);
    writes.splice(0);
    await page.locator(".k2b-calendar-days__day[data-today] .k2b-calendar-gap__button").filter({ hasText: "1 Std. 15 frei" }).click();
    const popover = page.locator(".k2b-calendar-popover:popover-open");
    await popover.waitFor();
    expect(await popover.locator("[data-spaces-quick-create-when]").textContent()).toBe("Fr 9. Okt · 11:15–12:30");
    await popover.getByRole("textbox").fill("Rückruf Spedition");
    // A slow save leaves the focus and selection on the day the person moved to.
    const held = Promise.withResolvers<void>();
    let saving = false;
    await page.route("**/api/spaces/Space1/items", async (route) => {
      if (route.request().method() === "POST") {
        saving = true;
        await held.promise;
      }
      await route.continue();
    });
    await popover.getByRole("textbox").press("Enter");
    await eventually(() => saving || undefined);
    const day = page.locator('.k2b-calendar-days__day[data-calendar-keys="2026-10-13"] .k2b-calendar-days__title-button');
    await day.focus();
    await day.press("Enter");
    expect(await day.getAttribute("aria-pressed")).toBe("true");
    held.resolve();
    expect(
      await eventually(() => writes.find((write) => write.method === "POST" && write.path === "/api/spaces/Space1/items")?.body),
    ).toMatchObject({
      title: "Rückruf Spedition",
      startsAt: at("10-09", "11:15"),
      endsAt: at("10-09", "12:30"),
      allDay: false,
    });
    await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
    expect(await day.evaluate((element) => element === document.activeElement)).toBe(true);
    expect(await day.getAttribute("aria-pressed")).toBe("true");

    // The celebration ends by itself after about two seconds, so the test holds the time while it shows.
    await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
    await page.getByRole("checkbox", { name: "Erledigt: Frachtbriefe prüfen" }).click();
    // It was the last to-do due today, so today's heading celebrates for a moment in the place of its note.
    const note = page.locator(".k2b-calendar-days__day[data-today] .k2b-calendar-days__note");
    expect(await note.getAttribute("data-cheer")).toBe("true");
    expect(await note.locator(".k2b-calendar-days__cheer").textContent()).toBe("Alles für heute erledigt");
    // A screen reader hears it after a moment.
    await page.clock.runFor(100);
    await page.waitForFunction(() =>
      document.querySelector('[data-politeness="polite"]')?.textContent?.includes("Alles für heute erledigt"),
    );
    expect(await eventually(() => writes.find((write) => write.path === "/api/spaces/Space1/items/Fracht/completed")?.body)).toMatchObject({
      completed: true,
    });
    // Reopening the task at once ends the moment; otherwise it ends by itself.
    await page.getByRole("checkbox", { name: "Erledigt: Frachtbriefe prüfen" }).click();
    expect(await note.getAttribute("data-cheer")).toBeNull();
    await page.getByRole("checkbox", { name: "Erledigt: Frachtbriefe prüfen" }).click();
    await page.clock.runFor(2_000);
    expect(await note.getAttribute("data-cheer")).toBe("true");
    await page.clock.runFor(200);
    expect(await note.getAttribute("data-cheer")).toBeNull();
    await page.context().close();
  }, 40_000);

  test(`[${calendarDaysGroups.dayCreation}] a drag in free time opens the quick create at the drawn time and keeps it open`, async () => {
    const page = await open(desktop);
    try {
      // Chromium 156 light-dismisses a popover that opens while it dispatches the pointerup that ends the drag.
      const gap = (await page
        .locator(".k2b-calendar-days__day[data-today] .k2b-calendar-gap")
        .filter({ hasText: "1 Std. 15 frei" })
        .boundingBox())!;
      const day = (await page.locator(".k2b-calendar-days__day[data-today]").boundingBox())!;
      const x = day.x + day.width - 6;
      await page.mouse.move(x, gap.y + 4);
      await page.mouse.down();
      await page.mouse.move(x, gap.y + 30, { steps: 3 });
      await page.mouse.move(x, gap.y + gap.height - 4, { steps: 3 });
      await page.mouse.up();
      const popover = page.locator(".k2b-calendar-popover:popover-open");
      await popover.waitFor();
      expect(await popover.locator("[data-spaces-quick-create-when]").textContent()).toBe("Fr 9. Okt · 11:15–12:30");
      await settled(page);
      expect(await popover.count()).toBe(1);
    } finally {
      await page.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.dayCreation}] a drag down a week day from 10:00 to 11:30 opens the quick create at that time`, async () => {
    const page = await open(desktop, { href: hrefOf(TODAY, "week") });
    try {
      // Where an hour's line is: the gutter places each label's top on its line (the port's 56 px hours included).
      const lineAt = (label: string) =>
        page.evaluate((text) => {
          const hour = [...document.querySelectorAll<HTMLElement>(".k2b-calendar-week__hour:not([data-night])")].find(
            (element) => element.textContent?.trim() === text,
          )!;
          return (hour.offsetParent as HTMLElement).getBoundingClientRect().top + Number.parseFloat(getComputedStyle(hour).top);
        }, label);
      const ten = await lineAt("10:00");
      const half = ((await lineAt("11:00")) + (await lineAt("12:00"))) / 2;
      const column = (await page.locator('[data-calendar-column][data-calendar-body="2026-10-07"]').boundingBox())!;
      const x = column.x + column.width / 2;
      await page.mouse.move(x, ten + 2);
      await page.mouse.down();
      await page.mouse.move(x, ten + 30, { steps: 3 });
      // the end rounds up to the next quarter hour, so the pointer stops just above the 11:30 line
      await page.mouse.move(x, half - 3, { steps: 3 });
      await page.mouse.up();
      const popover = page.locator(".k2b-calendar-popover:popover-open");
      await popover.waitFor();
      expect(await popover.locator("[data-spaces-quick-create-when]").textContent()).toBe("Mi 7. Okt · 10:00–11:30");
    } finally {
      await page.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.dayRowBelow}] plans a task from the row below into free time by dragging it there`, async () => {
    const page = await open(desktop);
    writes.splice(0);
    const chip = page.locator("[data-spaces-task-tray] a").filter({ hasText: "Regalbeschriftung erneuern" });
    const gap = page.locator(".k2b-calendar-days__day[data-today] .k2b-calendar-gap").filter({ hasText: "1 Std. 15 frei" });
    const from = (await chip.boundingBox())!;
    const to = (await gap.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 40, from.y - 60, { steps: 4 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    // The gap says the task fits before it lands.
    await page.locator('.k2b-calendar-gap[data-hit="fit"]').waitFor();
    expect(await page.locator(".k2b-calendar-ghost__fit").textContent()).toBe("passt");
    await page.mouse.up();
    expect(await eventually(() => writes.find((write) => write.method === "PATCH")?.body)).toMatchObject({ allDay: false });
    const patch = writes.find((write) => write.method === "PATCH")!;
    expect(patch.path).toBe("/api/spaces/Space1/items/Open01");
    const planned = patch.body as { startsAt: string; endsAt: string };
    // An hour inside the gap from 11:15 to 12:30.
    expect(Date.parse(planned.endsAt) - Date.parse(planned.startsAt)).toBe(3_600_000);
    expect(Date.parse(planned.startsAt)).toBeGreaterThanOrEqual(Date.parse(at("10-09", "11:15")));
    expect(Date.parse(planned.endsAt)).toBeLessThanOrEqual(Date.parse(at("10-09", "12:30")));
    await page.context().close();
  }, 40_000);

  test(`[${calendarDaysGroups.dayRowBelow}] the row below the day ends in a fade over its own padding, so a cut task or hint never stops at the edge`, async () => {
    const page = await open(desktop);
    try {
      const scroll = page.locator("[data-spaces-task-tray] .sp-tray-scroll");
      const start = await scroll.evaluate((element) => {
        const style = getComputedStyle(element);
        return { overflows: element.scrollWidth > element.clientWidth, mask: style.maskImage || style.webkitMaskImage };
      });
      // At 1440 px the row holds more than fits, and its end fades out.
      expect(start.overflows).toBe(true);
      expect(start.mask).toContain("linear-gradient");
      await scroll.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
      });
      await settled(page);
      // At the end of the scroll, the hint stands clear of the 24 px fade.
      const gap = await page.evaluate(() => {
        const row = document.querySelector("[data-spaces-task-tray] .sp-tray-scroll")!.getBoundingClientRect();
        const hint = document.querySelector("[data-spaces-task-tray] .sp-tray-hint")!.getBoundingClientRect();
        return Math.round(row.right - hint.right);
      });
      expect(gap).toBeGreaterThanOrEqual(24);
    } finally {
      await page.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.dayRowBelow}] offers no drag for a task the server would refuse to plan, and says why on its row`, async () => {
    const tray = sampleTray();
    tray.undated.items.push(
      trayTask("Open03", "Inventur vorbereiten", null, { estimatedDurationMinutes: 45 }),
      trayTask("Open04", "Kasse abrechnen", null, { claim: claimOf("Jonas Weber") }),
    );
    tray.undated.total = 4;
    const page = await open(desktop, { tray });
    try {
      writes.splice(0);
      const row = (title: string) => page.locator("[data-spaces-task-tray] li").filter({ hasText: title });
      // A task that can be planned keeps its grip and its drag; the two others say why they cannot, and what to do.
      expect(await row("Notfallplan aktualisieren").getAttribute("data-calendar-drag-source")).toBe("");
      expect(await row("Notfallplan aktualisieren").locator(".sp-tray-grip").count()).toBe(1);
      for (const [title, note, next] of [
        ["Inventur vorbereiten", "Geschätzt, nicht einplanbar", "Zum Einplanen zuerst die geschätzte Dauer entfernen"],
        ["Kasse abrechnen", "Übernommen, nicht einplanbar", "Zum Einplanen zuerst die Übernahme freigeben"],
      ] as const) {
        expect(await row(title).getAttribute("data-calendar-drag-source")).toBeNull();
        expect(await row(title).locator(".sp-tray-grip").count()).toBe(0);
        expect(await row(title).locator(".sp-tray-note").textContent()).toBe(note);
        expect(await row(title).locator("a").getAttribute("title")).toBe(next);
      }
      // Dragging one anyway draws no ghost and plans nothing.
      const chip = row("Inventur vorbereiten").locator("a");
      const gap = page.locator(".k2b-calendar-days__day[data-today] .k2b-calendar-gap").filter({ hasText: "1 Std. 15 frei" });
      const from = (await chip.boundingBox())!;
      const to = (await gap.boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + 40, from.y - 60, { steps: 4 });
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
      expect(await page.locator(".k2b-calendar-ghost").count()).toBe(0);
      await page.mouse.up();
      await settled(page);
      expect(writes.filter((write) => write.method === "PATCH")).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.dayRowBelow}] a plan the server refuses says why and what to do first, never nothing`, async () => {
    // Someone claimed the task after the page was read: the row still offers the drag, the server refuses the slot.
    refused.add("/api/spaces/Space1/items/Open02");
    claimedNow.add("Open02");
    const page = await open(desktop);
    try {
      writes.splice(0);
      const chip = page.locator("[data-spaces-task-tray] a").filter({ hasText: "Notfallplan aktualisieren" });
      const gap = page.locator(".k2b-calendar-days__day[data-today] .k2b-calendar-gap").filter({ hasText: "1 Std. 15 frei" });
      const from = (await chip.boundingBox())!;
      const to = (await gap.boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + 40, from.y - 60, { steps: 4 });
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
      await page.locator('.k2b-calendar-gap[data-hit="fit"]').waitFor();
      await page.mouse.up();
      expect(await eventually(() => writes.find((write) => write.method === "PATCH")?.path)).toBe("/api/spaces/Space1/items/Open02");
      // The toast shows it, and a live region repeats it for screen readers a moment later.
      await page.getByText("„Notfallplan aktualisieren“ ist übernommen. Zum Einplanen zuerst die Übernahme freigeben.").first().waitFor();
    } finally {
      refused.clear();
      claimedNow.clear();
      await page.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.dayScrolling}] loads the weeks before and after while the reader scrolls, without moving what they see`, async () => {
    const page = await open(desktop);
    const earlier = Promise.withResolvers<void>();
    hold = async (from) => {
      if (from && Date.parse(from) < Date.parse(at("10-02", "00:00"))) await earlier.promise;
    };
    try {
      viewRequests.splice(0);
      // Near the first loaded day the view asks for the week before, without the tray.
      await page.locator(DAYS).evaluate((element) => {
        element.scrollTop = 200;
      });
      expect(await eventually(() => viewRequests.find((request) => request.from))).toMatchObject({ includeTray: "false" });
      const visible = await page.locator(".k2b-calendar-days__day").nth(1).boundingBox();
      const anchor = await page.locator(".k2b-calendar-days__day").nth(1).getAttribute("data-calendar-keys");
      earlier.resolve();
      await page.locator('.k2b-calendar-days__day[data-calendar-keys*="2026-09-2"]').first().waitFor();
      await settled(page);
      // The week came in above; the day the reader looked at stays where it was.
      const after = await page.locator(`.k2b-calendar-days__day[data-calendar-keys="${anchor}"]`).boundingBox();
      expect(Math.round(after!.y)).toBe(Math.round(visible!.y));

      viewRequests.splice(0);
      await page.locator(DAYS).evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      expect(await eventually(() => viewRequests.find((request) => request.from)?.from)).toBe(at("10-31", "00:00"));
      await page.locator('.k2b-calendar-days__day[data-calendar-keys*="2026-11-0"]').first().waitFor();
    } finally {
      hold = async () => {};
      earlier.resolve();
      await page.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.dayScrolling}] keeps the URL on the day the reader scrolled to, and a filter keeps that day, the loaded days, and the place`, async () => {
    const page = await open(desktop);
    // The reader rests in the middle of Monday, away from the day starts the view settles onto.
    await page.locator(DAYS).evaluate((element) => {
      const monday = element.querySelector<HTMLElement>('[data-calendar-keys="2026-10-12"]')!;
      element.scrollTop = monday.offsetTop + 300;
    });
    await page.waitForURL(/cd=2026-10-12/);
    expect(await page.locator(".k2b-calendar-header__title > span").first().textContent()).toBe("Oktober 2026");
    await settled(page);
    const monday = '.k2b-calendar-days__day[data-calendar-keys="2026-10-12"]';
    const before = await box(page, monday);
    viewRequests.splice(0);
    // The filter bar in the calendar's header: "+ Filter", the field, then its value.
    await page.locator('[data-k2-part="FilterBar"]').getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("menuitem", { name: "Priorität" }).click();
    await page.getByRole("option", { name: "Hoch", exact: true }).click();
    await page.keyboard.press("Escape");
    expect(await eventually(() => viewRequests.find((request) => request.href.includes("cpriority=high")))).toMatchObject({
      href: expect.stringContaining("cd=2026-10-12"),
      from: at("10-02", "00:00"),
      to: at("10-31", "00:00"),
    });
    await page.waitForURL((url) => url.searchParams.get("cpriority") === "high");
    await settled(page);
    // The filtered days arrived around the same day, so Monday stays where the reader had it.
    await settled(page);
    expect((await box(page, monday)).y).toBe(before.y);
    await page.context().close();
  }, 40_000);

  test(`[${calendarDaysGroups.dayScrolling}] loads the earlier week again with a new filter after the reader scrolled to another loaded day`, async () => {
    const page = await open(desktop);
    const earlier = Promise.withResolvers<void>();
    const first = at("10-02", "00:00");
    hold = async (from) => {
      if (from && Date.parse(from) < Date.parse(first)) await earlier.promise;
    };
    try {
      await page.locator(DAYS).evaluate((element) => {
        element.scrollTop = element.querySelector<HTMLElement>('[data-calendar-keys="2026-10-12"]')!.offsetTop;
      });
      await page.waitForURL(/cd=2026-10-12/);
      viewRequests.splice(0);
      await page.locator(DAYS).evaluate((element) => {
        element.scrollTop = 0;
      });
      const pending = await eventually(() => viewRequests.find((request) => request.from && Date.parse(request.from) < Date.parse(first)));
      expect(pending.includeTray).toBe("false");
      // The filter bar under the head: "+ Filter", the field, then its value.
      await page.locator('[data-k2-part="FilterBar"]').getByRole("button", { name: "Filter", exact: true }).click();
      await page.getByRole("menuitem", { name: "Priorität" }).click();
      await page.getByRole("option", { name: "Hoch", exact: true }).click();
      await page.keyboard.press("Escape");
      expect(
        await eventually(() => viewRequests.find((request) => request.href.includes("cpriority=high") && request.from === first)),
      ).toMatchObject({
        from: first,
        to: at("10-31", "00:00"),
      });
      // The filter's URL commits only after its snapshot arrived; the earlier week is still held back.
      await page.waitForFunction(() => new URL(window.location.href).searchParams.get("cpriority") === "high");
      earlier.resolve();
      const retried = await eventually(() =>
        viewRequests.find(
          (request) => request.href.includes("cpriority=high") && request.from && Date.parse(request.from) < Date.parse(first),
        ),
      );
      expect(retried).toMatchObject({ from: pending.from, to: first, includeTray: "false" });
      // The earlier block is September 25 through October 1; empty days may share one heading.
      await page.waitForSelector('[data-calendar-keys*="2026-09-28"]', { state: "attached" });
      expect(await page.locator('[data-calendar-keys*="2026-09-28"]').count()).toBe(1);
    } finally {
      hold = async () => {};
      earlier.resolve();
      await page.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.desktopWeek}] shows the week as a strip of days that scrolls sideways, settles on a day, and pages by weeks`, async () => {
    const page = await open(desktop, { href: hrefOf(TODAY, "week") });
    const title = () => page.locator(".k2b-calendar-header__title > span").first().textContent();
    expect(await title()).toBe("5.–11. Okt 2026");
    expect(await page.locator(".k2b-calendar-week__corner").textContent()).toBe("KW 41");
    const columnWidth = (await box(page, "[data-calendar-column]")).width;
    const left = () => page.locator(WEEK).evaluate((element) => element.scrollLeft);
    const start = await left();
    // The week opens with now in its upper third, so the hours may start scrolled; a sideways gesture keeps them there.
    const top = await page.locator(WEEK).evaluate((element) => element.scrollTop);
    // A sideways trackpad gesture with a little drift up and down moves only the days, and settles on a day start.
    await gesture(page, WEEK, 32, 5, 10);
    await weekRested(page, start);
    const moved = await left();
    expect(moved).toBeGreaterThan(start);
    expect(Math.abs(moved / columnWidth - Math.round(moved / columnWidth))).toBeLessThan(0.02);
    expect(await page.locator(WEEK).evaluate((element) => element.scrollTop)).toBe(top);
    // Shift with the wheel goes sideways too.
    await gesture(page, WEEK, 0, 120, 2, true);
    await weekRested(page, moved);
    expect(await left()).toBeGreaterThan(moved);
    // The arrows go to the start of the next week; Today comes back and points the way while away.
    await page.locator(".k2b-calendar-header__nav-button").nth(1).click();
    await page.waitForURL(/cd=2026-10-12/);
    expect(await title()).toBe("12.–18. Okt 2026");
    expect(await page.locator(".k2b-calendar-header__today").getAttribute("data-direction")).toBe("left");
    await page.screenshot({ path: join(shots, "week-nights-desktop-1440.png") });
    await page.locator(".k2b-calendar-header__today").click();
    await page.waitForURL(/cd=2026-10-05/);
    expect(await title()).toBe("5.–11. Okt 2026");
    await page.screenshot({ path: join(shots, "week-desktop-1440.png") });
    await page.context().close();

    // A long all-day event breaks at the end of the week and names where it goes on.
    const bars = await open(desktop, { href: hrefOf("2026-10-19", "week") });
    const fair = bars.locator(".k2b-calendar-week__slot .k2b-calendar-event", { hasText: "Messe Logistik Nord" }).first();
    expect(await fair.getAttribute("data-continues-after")).toBe("true");
    expect(await fair.locator('.k2b-calendar-event__hint[data-edge="end"]').textContent()).toBe("bis 27.");
    await bars.screenshot({ path: join(shots, "week-bars-desktop-1440.png") });
    await bars.context().close();
  }, 40_000);

  test(`[${calendarDaysGroups.phoneWeek}] phone week keeps the requested week and opens a day from its strip`, async () => {
    // A phone shows the week as a strip of its days with dots, then the agenda of the week in My work's rows (approved
    // mockup v7, "Phone"); a day of the strip opens there, and New event is the page's floating button.
    const small = await open(phone, { href: hrefOf(TODAY, "week") });
    const strip = small.locator(".sp-cal-phone .sp-cal-pd");
    expect(await strip.count()).toBe(7);
    await small.locator(".k2b-calendar-week").waitFor({ state: "hidden" });
    await small.locator(".sp-cal-phone .xp-gh").first().waitFor();
    // The phone strip links Saturday to its calendar date. The shared UI test guards hidden-grid reports.
    expect(await strip.nth(5).getAttribute("href")).toContain("cd=2026-10-10");
    await strip.nth(5).click();
    await small.waitForURL(/cd=2026-10-10/);
    expect(await strip.nth(5).getAttribute("aria-current")).toBe("date");
    await small.screenshot({ path: join(shots, "week-phone-390.png") });
    await small.context().close();
  }, 40_000);

  test(`[${calendarDaysGroups.phoneWeek}] a free week on the phone is one motif in the free height; free days beside others are one line`, async () => {
    const free = await open(phone, { href: hrefOf("2027-03-10", "week"), items: [], ready: ".k2b-calendar-header__today" });
    try {
      const state = free.locator('.sp-cal-phone [data-k2-part="Empty"]');
      await state.waitFor();
      expect(await state.count()).toBe(1);
      expect(await state.textContent()).toBe("Nichts geplant für Mo 8 – So 14. März.");
      const found = await state.evaluate((element) => {
        const motif = element.querySelector<SVGElement>('[data-k2-part="Illustration"]')!;
        const agenda = element.parentElement!.getBoundingClientRect();
        const calendar = element.closest(".sp-cal-phone")!.getBoundingClientRect();
        return {
          motif: motif.dataset.name,
          days: document.querySelectorAll(".sp-cal-phone .xp-gh").length,
          gap: calendar.bottom - agenda.bottom,
        };
      });
      // the agenda reaches the bottom, so the motif stands in the middle of the room under the days
      expect({ motif: found.motif, days: found.days }).toEqual({ motif: "calendar", days: 0 });
      expect(Math.abs(found.gap)).toBeLessThanOrEqual(1);
      await free.screenshot({ path: join(shots, "week-free-phone-390.png") });
    } finally {
      await free.context().close();
    }
    const some = await open(phone, { href: hrefOf(TODAY, "week") });
    try {
      await some.locator(".sp-cal-phone .xp-gh").first().waitFor();
      expect(await some.locator('.sp-cal-phone [data-k2-part="Illustration"]').count()).toBe(0);
    } finally {
      await some.context().close();
    }
  }, 60_000);

  test(`[${calendarDaysGroups.phoneWeek}] days still being read claim nothing: another view loads before it says what is planned`, async () => {
    const page = await open(phone, { href: hrefOf(TODAY, "month"), ready: ".sp-cal-phone .sp-cal-pd[href]" });
    const answer = Promise.withResolvers<void>();
    hold = () => answer.promise;
    try {
      const agenda = page.locator(".sp-cal-agenda");
      await page.locator(".k2b-calendar-header").getByRole("button", { name: "Kalenderansicht: Monat" }).click();
      await page.locator('[data-k2-part="Menu"]').getByText("Woche", { exact: true }).click();
      // The week starts without any entry, although it has some: its place loads and does not call it free.
      await agenda.locator('[data-k2-part="Loading"]').waitFor();
      expect(await agenda.locator('[data-k2-part="Empty"]').count()).toBe(0);
      answer.resolve();
      await agenda.locator(".xp-gh").first().waitFor();
      expect(await agenda.locator('[data-k2-part="Loading"], [data-k2-part="Illustration"]').count()).toBe(0);
    } finally {
      hold = async () => {};
      answer.resolve();
      await page.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.phoneWeek}] a week whose entries a filter may hide names the filter and clears it; the colours stay`, async () => {
    const page = await open(phone, {
      href: `${hrefOf("2027-03-10", "week")}&ctype=event&ccolor=person`,
      items: [],
      ready: ".k2b-calendar-header__today",
    });
    try {
      const state = page.locator('.sp-cal-agenda [data-k2-part="Empty"]');
      await state.getByText("Keine passenden Einträge.").waitFor();
      expect(await state.locator('[data-k2-part="Illustration"]').getAttribute("data-name")).toBe("search");
      await page.screenshot({ path: join(shots, "week-filtered-phone-390.png") });
      await state.getByRole("button", { name: "Filter zurücksetzen" }).click();
      await state.getByText("Nichts geplant für Mo 8 – So 14. März.").waitFor();
      expect(await state.locator('[data-k2-part="Illustration"]').getAttribute("data-name")).toBe("calendar");
      await page.waitForURL((url) => !url.searchParams.has("ctype") && url.searchParams.get("ccolor") === "person");
    } finally {
      await page.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.phoneWeek}] the phone agenda's tick checks a task off as the grid's box does, with Undo; a reader's tick stays closed`, async () => {
    const page = await open(phone, { href: hrefOf(TODAY, "week") });
    try {
      const tick = page.locator(".sp-cal-phone").getByRole("button", { name: "Erledigt: Frachtbriefe prüfen" });
      expect(await tick.getAttribute("aria-pressed")).toBe("false");
      // the box shows no words, so the page's tip says its label
      expect(await tick.getAttribute("data-k2-tip")).toBe("");
      await tick.click();
      expect(
        await eventually(() => writes.find((write) => write.path === "/api/spaces/Space1/items/Fracht/completed")?.body),
      ).toMatchObject({
        completed: true,
      });
      await page.getByRole("button", { name: "Rückgängig" }).first().waitFor();
    } finally {
      await page.context().close();
    }
    const reader = await open(phone, { canWrite: false, href: hrefOf(TODAY, "week") });
    try {
      expect(await reader.locator(".sp-cal-phone").getByRole("button", { name: "Erledigt: Frachtbriefe prüfen" }).isDisabled()).toBe(true);
    } finally {
      await reader.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.detailNavigation}] opens an item in place after the reader scrolled, also in a week its URL names by its first day`, async () => {
    const page = await open(desktop);
    try {
      await watchDetail(page);
      await page.locator(DAYS).evaluate((element) => {
        const monday = element.querySelector<HTMLElement>('[data-calendar-keys="2026-10-12"]')!;
        element.scrollTop = monday.offsetTop;
      });
      await page.waitForURL(/cd=2026-10-12/);
      viewRequests.splice(0);
      await page.locator(`${band("Invt12")} .k2b-calendar-event`).click();
      const first = await opened(page);
      expect(first.sameDocument).toBe(true);
      expect(first.href).toContain("cd=2026-10-12");
      expect(first.href).toContain("item=Invt12");
      // The detail commits the item to the history; Back returns to the day the reader scrolled to without loading.
      await page.evaluate((href) => window.history.pushState(null, "", href), first.href);
      await page.evaluate(() => window.history.back());
      await page.waitForURL((url) => !url.searchParams.has("item"));
      await settled(page);
      // A week loaded at an end names its days; the snapshot of another day would not.
      expect(viewRequests.filter((request) => !request.from)).toEqual([]);
      expect(await page.locator(band("Invt12")).count()).toBe(1);
      expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true);
    } finally {
      await page.context().close();
    }

    // The week names its first day in the URL, not the day it was opened at.
    const week = await open(desktop, { href: hrefOf(TODAY, "week") });
    try {
      await watchDetail(week);
      await week.waitForURL(/cd=2026-10-05/);
      await week.locator(`${band("Tour09")} .k2b-calendar-event`).click();
      const opening = await opened(week);
      expect(opening.sameDocument).toBe(true);
      expect(opening.href).toContain("cd=2026-10-05");
      expect(opening.href).toContain("item=Tour09");
      // The tray opens its tasks the same way after scrolling.
    } finally {
      await week.context().close();
    }

    const tray = await open(desktop);
    try {
      await watchDetail(tray);
      await tray.locator(DAYS).evaluate((element) => {
        element.scrollTop = element.querySelector<HTMLElement>('[data-calendar-keys="2026-10-12"]')!.offsetTop;
      });
      await tray.waitForURL(/cd=2026-10-12/);
      await tray.locator("[data-spaces-task-tray] a").filter({ hasText: "Notfallplan aktualisieren" }).click();
      const task = await opened(tray);
      expect(task.sameDocument).toBe(true);
      expect(task.href).toContain("cd=2026-10-12");
      expect(task.href).toContain("item=Open02");
    } finally {
      await tray.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.detailNavigation}] Back closes an item on the day the reader scrolled to while it was open`, async () => {
    const page = await open(desktop);
    try {
      await watchDetail(page);
      await page.locator(DAYS).evaluate((element) => {
        element.scrollTop = element.querySelector<HTMLElement>('[data-calendar-keys="2026-10-12"]')!.offsetTop;
      });
      await page.waitForURL(/cd=2026-10-12/);
      viewRequests.splice(0);
      await page.locator(`${band("Invt12")} .k2b-calendar-event`).click();
      const first = await opened(page);
      expect(first.href).toContain("cd=2026-10-12");
      expect(first.href).toContain("item=Invt12");
      // This fixture has no detail island, so the test commits the history entry it would push.
      await page.evaluate((href) => window.history.pushState(null, "", href), first.href);
      await page.locator(DAYS).evaluate((element) => {
        element.scrollTop = element.querySelector<HTMLElement>('[data-calendar-keys="2026-10-13"]')!.offsetTop;
      });
      await page.waitForURL((url) => url.searchParams.get("cd") === "2026-10-13" && url.searchParams.get("item") === "Invt12");
      await page.evaluate(() => window.history.back());
      await page.waitForURL((url) => url.searchParams.get("cd") === "2026-10-13" && !url.searchParams.has("item"));
      await settled(page);
      expect(viewRequests.filter((request) => !request.from)).toEqual([]);
      const heading = await box(page, '[data-calendar-keys="2026-10-13"] > .k2b-calendar-days__head');
      const view = await box(page, DAYS);
      expect(heading.y).toBe(view.y);
      expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true);
    } finally {
      await page.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.taskPlanning}] moves a deadline within the hours, where it stays a deadline at its new time`, async () => {
    const page = await open(desktop);
    try {
      writes.splice(0);
      const hour = await hourHeight(page);
      await withRefreshedCalendar(page, () => dragBy(page, '.k2b-calendar-marker[data-calendar-entry="Fracht"] .k2b-calendar-event', hour));
      expect(await eventually(() => writes.find((write) => write.method === "PATCH")?.body)).toEqual({
        deadline: at("10-09", "17:00"),
        startsAt: null,
        endsAt: null,
        allDay: false,
      });
      // After the refresh it is still a dashed line in the hours, not an entry of the all-day row.
      await page
        .locator('.k2b-calendar-marker[data-calendar-entry="Fracht"] .k2b-calendar-marker__time')
        .filter({ hasText: "17:00" })
        .waitFor();
      const today = page.locator(".k2b-calendar-days__day[data-today]");
      expect(await today.locator('.k2b-calendar-marker[data-calendar-entry="Fracht"]').count()).toBe(1);
      expect(await today.locator('.k2b-calendar-days__all-day [data-space-item-id="Fracht"]').count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.undo}] a moved entry offers Undo, which writes its times back and shows it there; Ctrl+Z does so while the toast stands`, async () => {
    const page = await open(desktop);
    try {
      writes.splice(0);
      const call = `${band("Call09")} .k2b-calendar-event`;
      const before = await box(page, call);
      const hour = await hourHeight(page);
      const back = { startsAt: at("10-09", "10:30"), endsAt: at("10-09", "11:15"), allDay: false, expectedRecurrence: null };
      const patches = () => writes.filter((write) => write.method === "PATCH" && write.path === "/api/spaces/Space1/items/Call09");
      const toast = page.locator(".k2-toast", { hasText: "Lieferantencall Spedition Nord verschoben" });

      await withRefreshedCalendar(page, () => dragBy(page, call, hour));
      expect(await eventually(() => patches()[0]?.body)).toEqual({
        startsAt: at("10-09", "11:30"),
        endsAt: at("10-09", "12:15"),
        allDay: false,
        expectedRecurrence: null,
      });
      await withRefreshedCalendar(page, () => toast.getByRole("button", { name: "Rückgängig" }).click());
      expect(patches().map((write) => write.body)).toHaveLength(2);
      expect(patches()[1]!.body).toEqual(back);
      expect(await box(page, call)).toEqual(before);

      // the same with Ctrl+Z, which does nothing once the toast has gone
      await withRefreshedCalendar(page, () => dragBy(page, call, hour));
      await toast.waitFor();
      await withRefreshedCalendar(page, () => page.keyboard.press("Control+z"));
      expect(patches()[3]!.body).toEqual(back);
      expect(await box(page, call)).toEqual(before);
      await toast.waitFor({ state: "detached" });
      await page.keyboard.press("Control+z");
      await settled(page);
      expect(patches()).toHaveLength(4);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test(`[${calendarDaysGroups.undo}] Alt+Down moves the focused entry a slot later with the same change and Undo, and the focus stays on it`, async () => {
    const page = await open(desktop);
    try {
      writes.splice(0);
      const call = `${band("Call09")} .k2b-calendar-event`;
      const before = await box(page, call);
      const patches = () => writes.filter((write) => write.method === "PATCH" && write.path === "/api/spaces/Space1/items/Call09");
      const focused = () =>
        page.evaluate(() => document.activeElement?.closest<HTMLElement>("[data-calendar-entry]")?.dataset.calendarEntry);

      await page.locator(call).focus();
      await withRefreshedCalendar(page, () => page.keyboard.press("Alt+ArrowDown"));
      expect(await eventually(() => patches()[0]?.body)).toEqual({
        startsAt: at("10-09", "10:45"),
        endsAt: at("10-09", "11:30"),
        allDay: false,
        expectedRecurrence: null,
      });
      await page.waitForFunction(() =>
        [...document.querySelectorAll("[aria-live]")].some((region) =>
          region.textContent?.includes("„Lieferantencall Spedition Nord“ verschoben auf Freitag, 9. Oktober, 10:45–11:30"),
        ),
      );
      await page.locator(".k2-toast", { hasText: "Lieferantencall Spedition Nord verschoben" }).waitFor();
      expect(await focused()).toBe("Call09");

      await withRefreshedCalendar(page, () => page.keyboard.press("Control+z"));
      expect(patches()[1]!.body).toEqual({
        startsAt: at("10-09", "10:30"),
        endsAt: at("10-09", "11:15"),
        allDay: false,
        expectedRecurrence: null,
      });
      expect(await box(page, call)).toEqual(before);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test(`[${calendarDaysGroups.undoMore}] a refused Undo leaves the entry where it was moved and says why, and Retry takes it back`, async () => {
    const page = await open(desktop);
    try {
      writes.splice(0);
      const call = `${band("Call09")} .k2b-calendar-event`;
      const before = await box(page, call);
      const hour = await hourHeight(page);
      await withRefreshedCalendar(page, () => dragBy(page, call, hour));
      const moved = await box(page, call);
      refused.add("/api/spaces/Space1/items/Call09");
      await page
        .locator(".k2-toast", { hasText: "Lieferantencall Spedition Nord verschoben" })
        .getByRole("button", { name: "Rückgängig" })
        .click();
      const failed = page.locator(".k2-toast", { hasText: "Refused" });
      await failed.waitFor();
      await settled(page);
      expect(await box(page, call)).toEqual(moved);
      refused.clear();
      await withRefreshedCalendar(page, () => failed.getByRole("button", { name: "Erneut versuchen" }).click());
      expect(await box(page, call)).toEqual(before);
      expect(writes.filter((write) => write.method === "PATCH").at(-1)!.body).toEqual({
        startsAt: at("10-09", "10:30"),
        endsAt: at("10-09", "11:15"),
        allDay: false,
        expectedRecurrence: null,
      });
    } finally {
      refused.clear();
      await page.context().close();
    }
  }, 60_000);

  for (const view of [desktop, { ...phone, touch: false }])
    test(`[${calendarDaysGroups.repetition}] at ${view.width} an entry goes back to its place when someone changed the repetition meanwhile, and one sentence says why`, async () => {
      const start = at("10-09", "13:30");
      const series = event("Jour09", "Jour fixe Lager", "10-09", "13:30", "10-09", "14:15", lager, {
        recurrence: { rrule: "FREQ=WEEKLY;COUNT=5", dtstart: start, exdate: [] },
        recurringEventId: "JourFx",
        recurrenceId: start,
      });
      const items = [...sample().filter((entry) => !["Lunch9", "Tour09"].includes(entry.id)), series];
      const page = await open(view, { items });
      try {
        writes.splice(0);
        const hour = await hourHeight(page);
        const patches = (id: string) => writes.filter((write) => write.method === "PATCH" && write.path.endsWith(`/${id}`));
        const says = page.locator(".k2-toast", {
          hasText: "Nicht gespeichert: Jemand hat den Beginn oder die Wiederholung geändert.",
        });
        const dismiss = async () => {
          await says.getByRole("button").click();
          await says.waitFor({ state: "detached" });
        };
        const back = async (selector: string, move: () => Promise<void>) => {
          const before = await box(page, selector);
          await withRefreshedCalendar(page, move);
          await says.waitFor();
          expect(await box(page, selector)).toEqual(before);
        };

        // The whole series, whose repetition this page shows.
        const entry = `${band("Jour09")} .k2b-calendar-event`;
        repeatsDifferently.add("/api/spaces/Space1/items/JourFx");
        await page.locator(entry).scrollIntoViewIfNeeded();
        await back(entry, async () => {
          await dragBy(page, entry, hour);
          await page.getByRole("button", { name: "Gesamte Serie" }).click();
        });
        expect(patches("JourFx").map((write) => write.body)).toEqual([
          { startsAt: at("10-09", "14:30"), endsAt: at("10-09", "15:15"), allDay: false, expectedRecurrence: series.recurrence },
        ]);
        await page.screenshot({ path: join(shots, `series-not-moved-light-${view.width}.png`) });
        // The sentence is read out, and nothing offers to try the same again.
        await page.waitForFunction(() =>
          [...document.querySelectorAll("[aria-live]")].some((region) =>
            region.textContent?.includes("Nicht gespeichert: Jemand hat den Beginn oder die Wiederholung geändert."),
          ),
        );
        expect(await says.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(0);
        await dismiss();

        // A single event that someone made a series of.
        const call = `${band("Call09")} .k2b-calendar-event`;
        repeatsDifferently.add("/api/spaces/Space1/items/Call09");
        await back(call, () => dragBy(page, call, hour));
        expect(patches("Call09").at(-1)!.body).toMatchObject({ expectedRecurrence: null });
        await dismiss();

        // The same between moving it and Undo: it is a series by now, which Undo leaves where it is.
        repeatsDifferently.clear();
        await withRefreshedCalendar(page, () => dragBy(page, call, hour));
        const moved = await box(page, call);
        repeatsDifferently.add("/api/spaces/Space1/items/Call09");
        const undo = page.locator(".k2-toast", { hasText: "verschoben" }).getByRole("button", { name: "Rückgängig" });
        await withRefreshedCalendar(page, () => undo.click());
        await says.waitFor();
        expect(await says.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(0);
        expect(await box(page, call)).toEqual(moved);
      } finally {
        repeatsDifferently.clear();
        await page.context().close();
      }
    }, 60_000);

  test(`[${calendarDaysGroups.repetition}] a series moves twice before the calendar read the first move, and not once someone changed or removed its repetition`, async () => {
    const start = at("10-09", "13:30");
    const recurrence = { rrule: "FREQ=WEEKLY;COUNT=5", dtstart: start, exdate: [] };
    const series = event("Jour09", "Jour fixe Lager", "10-09", "13:30", "10-09", "14:15", lager, {
      recurrence,
      recurringEventId: "JourFx",
      recurrenceId: start,
    });
    const items = [...sample().filter((entry) => !["Lunch9", "Tour09"].includes(entry.id)), series];
    const page = await open(desktop, { items });
    const reads = Promise.withResolvers<void>();
    try {
      writes.splice(0);
      seriesNow.set("JourFx", { startsAt: start, endsAt: at("10-09", "14:15"), allDay: false, recurrence });
      hold = () => reads.promise;
      const hour = await hourHeight(page);
      const entry = `${band("Jour09")} .k2b-calendar-event`;
      await page.locator(entry).scrollIntoViewIfNeeded();
      // The calendar lets nobody lift an entry while it saves one, also shortly after the answer.
      const lifts = page.locator(`${entry}[aria-keyshortcuts*="Alt+ArrowDown"]`);
      const drag = async () => {
        await lifts.waitFor();
        const [answer] = await Promise.all([
          page.waitForResponse((response) => response.request().method() === "PATCH"),
          dragBy(page, entry, hour).then(() => page.getByRole("button", { name: "Gesamte Serie" }).click()),
        ]);
        return answer.status();
      };
      // The first answer is still on its way: another drag sends nothing, so nothing of it can be refused. The browser must
      // not drag the link of the entry either: WebKit then loses the press of the next drag.
      const answer = Promise.withResolvers<void>();
      holdWrite = answer.promise;
      const first = drag();
      const patches = () => writes.filter((write) => write.method === "PATCH").length;
      await eventually(() => patches() || null);
      await lifts.waitFor({ state: "detached" });
      await dragBy(page, entry, hour);
      answer.resolve();
      expect(await first).toBe(200);
      expect(patches()).toBe(1);
      const moved = seriesNow.get("JourFx")!;
      expect(moved.startsAt).toBe(at("10-09", "14:30"));
      expect(await drag()).toBe(200);
      // The page still shows the repetition with its old start; the save names the one that its time counts from.
      expect(writes.at(-1)!.body).toMatchObject({ expectedRecurrence: { rrule: recurrence.rrule, dtstart: moved.startsAt } });
      const twice = seriesNow.get("JourFx")!;
      expect(twice.startsAt).toBe(at("10-09", "15:30"));
      expect(await page.locator(".k2-toast").count()).toBe(0);

      for (const theirs of [{ ...recurrence, rrule: "FREQ=DAILY;COUNT=5", dtstart: twice.startsAt }, null]) {
        const now = { ...twice, recurrence: theirs };
        seriesNow.set("JourFx", now);
        expect(await drag()).toBe(409);
        expect(seriesNow.get("JourFx")).toEqual(now);
      }
    } finally {
      seriesNow.clear();
      holdWrite = undefined;
      hold = async () => {};
      reads.resolve();
      await page.context().close();
    }
  }, 60_000);

  /** Weekly from Wednesday, October 7, 09:00 to 10:00: October 7, 14, 21, 28 and November 4. */
  const weekly = { id: "JourFx", title: "Jour fixe", startsAt: at("10-07", "09:00"), endsAt: at("10-07", "10:00"), everyDays: 7, count: 5 };
  const HOUR = 3_600_000;
  const answers = { occurrence: "Nur dieser Termin", future: "Dieser und folgende Termine", series: "Gesamte Serie" };
  /** Takes the entry and lets it go a day earlier, or stretches it by an hour; `meanwhile` runs while the button is down. */
  const takeEntry = async (page: Page, id: string, change: "move" | "resize", meanwhile?: () => Promise<void>) => {
    const entry = page.locator(band(id));
    await entry.scrollIntoViewIfNeeded();
    await settled(page);
    const area = (await entry.boundingBox())!;
    const [x, y] = [area.x + Math.min(area.width / 2, 40), area.y + area.height / 2];
    const column = page.locator("[data-calendar-column]", { has: entry });
    const width = (await column.boundingBox())!.width;
    const grip = (await entry.locator('.k2b-calendar-band__grip[data-edge="end"]').boundingBox())!;
    const [from, to] =
      change === "move"
        ? [
            { x, y },
            { x: x - width, y },
          ]
        : [
            { x, y: grip.y + grip.height / 2 },
            { x, y: grip.y + grip.height / 2 + area.height },
          ];
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await meanwhile?.();
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
  };
  /** The page hears of a change by somebody else, as from the live connection, and has read it. */
  const liveUpdate = (page: Page) =>
    withRefreshedCalendar(page, () =>
      page.evaluate(() => {
        window.dispatchEvent(
          new CustomEvent("spaces-data-invalidated", { detail: { domains: ["view"], cursor: null, itemId: null, cover: () => {} } }),
        );
      }),
    );
  const notSaved = (page: Page) =>
    page.locator(".k2-toast", { hasText: "Nicht gespeichert: Jemand hat den Beginn oder die Wiederholung geändert." });
  const answer = (page: Page, scope: keyof typeof answers) => page.getByRole("button", { name: answers[scope] }).click();
  /** The days that have more than one event. */
  const doubled = (server: SeriesServer) => {
    const days = server.events().map((event) => dates.formatDateKey(new Date(event.startsAt), dateConfig));
    return days.filter((day, index) => days.indexOf(day) !== index);
  };
  type Others = { group: string; name: string; first?: boolean; act: (server: SeriesServer) => void };
  const others: Others[] = [
    { group: calendarDaysGroups.seriesMoved, name: "only moves the series", act: (server) => server.moveSeries(5 * HOUR) },
    {
      group: calendarDaysGroups.seriesSetAgain,
      name: "removes the repetition and sets it again, and the first date was on another day",
      first: true,
      act: (server) => {
        server.removeRepetition();
        server.setRepetition();
      },
    },
    {
      group: calendarDaysGroups.seriesSame,
      name: "removes the repetition and sets it again from the same start",
      act: (server) => {
        server.removeRepetition();
        server.setRepetition();
      },
    },
  ];
  /** October 7 is on Thursday at 14:00 when the first date was changed, and October 14 is at 11:00. */
  const jourFixe = (first = false) => {
    const items: CalendarItem[] = [];
    const server = seriesServer(items, weekly, base);
    if (first) server.change("JourFx", at("10-07", "09:00"), "Auftakt", at("10-08", "14:00"), at("10-08", "15:00"));
    server.change("JourFx", at("10-14", "09:00"), "Mit Mara", at("10-14", "11:00"), at("10-14", "12:00"));
    return { items, server };
  };

  for (const other of others)
    test(`[${other.group}] while the question is open somebody ${other.name}: the entry lands where it was dropped, or goes back and one sentence says why`, async () => {
      for (const change of ["move", "resize"] as const)
        for (const scope of ["occurrence", "future", "series"] as const) {
          const { items, server } = jourFixe(other.first);
          const page = await open(desktop, { items, series: server, href: hrefOf("2026-10-19", "week") });
          try {
            const id = `JourFx:${at("10-21", "09:00")}`;
            const place = await box(page, band(id));
            await takeEntry(page, id, change);
            await page.getByRole("button", { name: answers[scope] }).waitFor();
            other.act(server);
            // The page may hear of it before the person answers.
            if (change === "resize") await liveUpdate(page);
            const [before, double] = [server.events(), doubled(server)];
            // The date still exists only in the last case, where one event alone can be changed as it was seen.
            const saved = scope === "occurrence" && other === others[2];
            await withRefreshedCalendar(page, () => answer(page, scope));
            const now = { change, scope, notice: await notSaved(page).count(), events: server.events() };
            if (saved) {
              const lands = change === "move" ? [at("10-20", "09:00"), at("10-20", "10:00")] : [at("10-21", "09:00"), at("10-21", "11:00")];
              expect(now.notice).toBe(0);
              expect(now.events).toContainEqual({ title: "Jour fixe", startsAt: lands[0]!, endsAt: lands[1]! });
              expect(now.events).toHaveLength(before.length);
              expect(doubled(server)).toEqual(double);
            } else {
              expect(now).toEqual({ change, scope, notice: 1, events: before });
              // Nothing stays where it was dropped: the calendar shows what the server has.
              const kept = items.some((item) => item.id === id) ? await box(page, band(id)) : null;
              if (kept) expect(kept).toEqual(place);
              else expect(await page.locator(band(id)).count()).toBe(0);
            }
          } finally {
            await page.context().close();
          }
        }
    }, 90_000);

  test(`[${calendarDaysGroups.seriesHeld}] what the page reads while a person holds an entry is not what they saw when they took it`, async () => {
    for (const change of ["move", "resize"] as const)
      for (const other of [others[0]!, others[1]!]) {
        const { items, server } = jourFixe(other.first);
        const page = await open(desktop, { items, series: server, href: hrefOf("2026-10-19", "week") });
        try {
          await takeEntry(page, `JourFx:${at("10-21", "09:00")}`, change, async () => {
            other.act(server);
            await liveUpdate(page);
          });
          const before = server.events();
          await withRefreshedCalendar(page, () => answer(page, "series"));
          await notSaved(page).waitFor();
          expect(server.events()).toEqual(before);
        } finally {
          await page.context().close();
        }
      }
  }, 90_000);

  test(`[${calendarDaysGroups.seriesHeld}] a date that somebody changes on its own while the question is open does not go along unseen`, async () => {
    for (const change of ["move", "resize"] as const)
      for (const scope of ["future", "series"] as const) {
        const { items, server } = jourFixe();
        const page = await open(desktop, { items, series: server, href: hrefOf("2026-10-19", "week") });
        try {
          await takeEntry(page, `JourFx:${at("10-21", "09:00")}`, change);
          await page.getByRole("button", { name: answers[scope] }).waitFor();
          server.change("JourFx", at("10-21", "09:00"), "Mit Jonas", at("10-22", "14:00"), at("10-22", "15:00"));
          const before = server.events();
          await withRefreshedCalendar(page, () => answer(page, scope));
          await notSaved(page).waitFor();
          expect(server.events()).toEqual(before);
        } finally {
          await page.context().close();
        }
      }
  }, 90_000);

  /** Every 60 days, so that a week shows one event of the series at most; here it is one that was changed on its own. */
  const rare = { ...weekly, everyDays: 60, count: 3 };
  for (const [group, first, change] of [
    [calendarDaysGroups.firstEventMoved, true, "move"],
    [calendarDaysGroups.firstEventLonger, true, "resize"],
    [calendarDaysGroups.changedEventMoved, false, "move"],
    [calendarDaysGroups.changedEventLonger, false, "resize"],
  ] as const)
    test(`[${group}] with only a changed ${first ? "first " : ""}event in view the series is read at the drop, and the event has to belong to it still`, async () => {
      const acts: Record<string, { act: (server: SeriesServer) => void; saved?: true }> = {
        nothing: { act: () => {}, saved: true },
        moved: others[0]!,
        "set again": others[2]!,
        removed: { act: (server) => server.removeRepetition() },
      };
      for (const [name, { act, saved }] of Object.entries(acts))
        for (const scope of saved || name === "set again" ? (["future", "series"] as const) : (["series"] as const)) {
          const items: CalendarItem[] = [];
          const start = first ? at("10-07", "09:00") : at("08-08", "09:00");
          const server = seriesServer(items, { ...rare, startsAt: start, endsAt: iso(start, HOUR) }, base);
          const date = first ? start : iso(start, 60 * 24 * HOUR);
          server.change("JourFx", date, "Auftakt", at("10-08", "14:00"), at("10-08", "15:00"));
          const page = await open(desktop, { items, series: server, href: hrefOf("2026-10-05", "week") });
          try {
            const id = items.find((item) => item.title === "Auftakt")!.id;
            await takeEntry(page, id, change);
            await page.getByRole("button", { name: answers[scope] }).waitFor();
            act(server);
            const before = server.events();
            await withRefreshedCalendar(page, () => answer(page, scope));
            const now = { name, change, scope, notice: await notSaved(page).count() };
            expect(now).toEqual({ name, change, scope, notice: saved ? 0 : 1 });
            if (!saved) expect(server.events()).toEqual(before);
            else if (change === "move" && scope === "series")
              expect(server.events()).toContainEqual({ title: "Auftakt", startsAt: at("10-07", "14:00"), endsAt: at("10-07", "15:00") });
            if (saved) expect(doubled(server)).toEqual([]);
          } finally {
            await page.context().close();
          }
        }
    }, 90_000);

  test(`[${calendarDaysGroups.seriesHeld}] nobody is refused because of their own change, also before the calendar has read it`, async () => {
    const { items, server } = jourFixe();
    const page = await open(desktop, { items, series: server, href: hrefOf("2026-10-19", "week") });
    const reads = Promise.withResolvers<void>();
    try {
      hold = () => reads.promise;
      const id = `JourFx:${at("10-21", "09:00")}`;
      const lifts = page.locator(`${band(id)} .k2b-calendar-event[aria-keyshortcuts*="Alt+ArrowDown"]`);
      const change = async (change: "move" | "resize") => {
        await lifts.waitFor();
        await takeEntry(page, id, change);
        const [response] = await Promise.all([
          page.waitForResponse((response) => response.request().method() === "PATCH"),
          answer(page, "series"),
        ]);
        expect(response.status()).toBe(200);
      };
      // The calendar shows the entry where it was dropped, and has not read any of these changes when the next one starts.
      await change("move");
      await change("resize");
      await change("move");
      const event = (day: string) => ({ title: "Jour fixe", startsAt: at(day, "09:00"), endsAt: at(day, "11:00") });
      expect(server.events().filter(({ title, startsAt }) => title === "Jour fixe" && startsAt < at("10-25", "00:00"))).toEqual([
        event("10-05"),
        event("10-19"),
      ]);
      expect(await page.locator(".k2-toast").count()).toBe(0);
      hold = async () => {};
      reads.resolve();
    } finally {
      hold = async () => {};
      reads.resolve();
      await page.context().close();
    }
  }, 60_000);

  test(`[${calendarDaysGroups.undoMore}] Alt+Shift+Down makes the focused entry a slot longer with the same change and Undo`, async () => {
    const page = await open(desktop);
    try {
      writes.splice(0);
      const call = `${band("Call09")} .k2b-calendar-event`;
      const before = await box(page, call);
      const patches = () => writes.filter((write) => write.method === "PATCH" && write.path === "/api/spaces/Space1/items/Call09");

      await page.locator(call).focus();
      await withRefreshedCalendar(page, () => page.keyboard.press("Alt+Shift+ArrowDown"));
      expect(await eventually(() => patches()[0]?.body)).toEqual({
        startsAt: at("10-09", "10:30"),
        endsAt: at("10-09", "11:30"),
        allDay: false,
        expectedRecurrence: null,
      });
      await page.waitForFunction(() =>
        [...document.querySelectorAll("[aria-live]")].some((region) =>
          region.textContent?.includes("„Lieferantencall Spedition Nord“ jetzt 10:30–11:30"),
        ),
      );
      await page.locator(".k2-toast", { hasText: "Dauer von Lieferantencall Spedition Nord geändert" }).waitFor();
      expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.moveEntry)).toBe("Call09");

      await withRefreshedCalendar(page, () => page.keyboard.press("Control+z"));
      expect(patches()[1]!.body).toEqual({
        startsAt: at("10-09", "10:30"),
        endsAt: at("10-09", "11:15"),
        allDay: false,
        expectedRecurrence: null,
      });
      expect(await box(page, call)).toEqual(before);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test(`[${calendarDaysGroups.undoMore}] a moved deadline's Undo gives it its time back and leaves it a deadline`, async () => {
    const page = await open(desktop);
    try {
      writes.splice(0);
      const hour = await hourHeight(page);
      await withRefreshedCalendar(page, () => dragBy(page, '.k2b-calendar-marker[data-calendar-entry="Fracht"] .k2b-calendar-event', hour));
      const deadline = page.locator(".k2-toast", { hasText: "Frachtbriefe prüfen verschoben" });
      await withRefreshedCalendar(page, () => deadline.getByRole("button", { name: "Rückgängig" }).click());
      expect(writes.filter((write) => write.method === "PATCH").at(-1)!.body).toEqual({
        deadline: at("10-09", "16:00"),
        startsAt: null,
        endsAt: null,
        allDay: false,
      });
      await page
        .locator('.k2b-calendar-marker[data-calendar-entry="Fracht"] .k2b-calendar-marker__time')
        .filter({ hasText: "16:00" })
        .waitFor();
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test(`[${calendarDaysGroups.copy}] an entry dragged with Alt is copied with its fields to the drop, and stays where it was`, async () => {
    const page = await open(desktop);
    try {
      writes.splice(0);
      const call = `${band("Call09")} .k2b-calendar-event`;
      const before = await box(page, call);
      const hour = await hourHeight(page);
      await page.keyboard.down("Alt");
      await withRefreshedCalendar(page, () => dragBy(page, call, hour));
      await page.keyboard.up("Alt");
      const created = await eventually(() => writes.find((write) => write.method === "POST" && write.path === "/api/spaces/Space1/items"));
      expect(created.body).toMatchObject({
        title: "Lieferantencall Spedition Nord",
        columnId: "Col001",
        location: "Telefon",
        startsAt: at("10-09", "11:30"),
        endsAt: at("10-09", "12:15"),
        allDay: false,
        tagIds: [einkauf.id],
      });
      expect(writes.filter((write) => write.method === "PATCH")).toEqual([]);
      await page.locator(".k2-toast", { hasText: "Lieferantencall Spedition Nord kopiert" }).waitFor();
      expect(await box(page, call)).toEqual(before);
      // the read after the write shows the copy an hour below the original, beside it in the same day
      const copy = `${band("New001")} .k2b-calendar-event`;
      await page.locator(copy).waitFor();
      expect(await page.locator(copy).textContent()).toContain("Lieferantencall Spedition Nord");
      const placed = await box(page, copy);
      expect(placed.x).toBe(before.x);
      expect(Math.abs(placed.y - before.y - hour)).toBeLessThanOrEqual(1);
      expect(Math.abs(placed.height - before.height)).toBeLessThanOrEqual(1);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test(`[${calendarDaysGroups.copy}] at 390 the ghost of a copied 45-minute entry says "Kopie" in the line it always shows`, async () => {
    const page = await open({ width: 390, height: 844, touch: false });
    try {
      const call = `${band("Call09")} .k2b-calendar-event`;
      const from = await box(page, call);
      const hour = await hourHeight(page);
      const x = from.x + Math.min(from.width / 2, 40);
      const y = from.y + from.height / 2;
      await page.keyboard.down("Alt");
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + hour / 2, { steps: 4 });
      await page.mouse.move(x, y + hour, { steps: 4 });
      const title = page.locator(".k2b-calendar-ghost__title");
      await title.waitFor();
      expect(await title.textContent()).toBe("Kopie · Lieferantencall Spedition Nord");
      // the mark's line lies inside the ghost, and the mark itself is drawn: nothing cuts it
      const seen = await title.evaluate((element) => {
        const line = element.getBoundingClientRect();
        const ghost = element.closest(".k2b-calendar-ghost")!.getBoundingClientRect();
        const range = document.createRange();
        range.setStart(element.firstChild!, 0);
        range.setEnd(element.firstChild!, "Kopie".length);
        const mark = range.getBoundingClientRect();
        return {
          inside: line.top >= ghost.top && line.bottom <= ghost.bottom + 0.5 && line.left >= ghost.left,
          mark: mark.width > 0 && mark.right <= line.right && mark.bottom <= ghost.bottom + 0.5,
        };
      });
      expect(seen).toEqual({ inside: true, mark: true });
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test(`[${calendarDaysGroups.taskPlanning}] a task planned from the row below leaves it, and keeps its deadline when its slot moves`, async () => {
    const page = await open(desktop);
    try {
      writes.splice(0);
      const chip = page.locator("[data-spaces-task-tray] a").filter({ hasText: "Reklamation Hagedorn beantworten" });
      const gap = page.locator(".k2b-calendar-days__day[data-today] .k2b-calendar-gap").filter({ hasText: "1 Std. 15 frei" });
      const from = (await chip.boundingBox())!;
      const to = (await gap.boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + 40, from.y - 60, { steps: 4 });
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
      await page.locator('.k2b-calendar-gap[data-hit="fit"]').waitFor();
      await page.mouse.up();
      expect(await eventually(() => writes.find((write) => write.method === "PATCH")?.body)).not.toHaveProperty("deadline");
      // The planned task is a band with its box, as its deadline stays, and the row below no longer lists it.
      const planned = page.locator(band("Late01"));
      await planned.waitFor();
      await chip.waitFor({ state: "detached" });
      expect(await planned.getAttribute("data-checkbox")).toBe("true");

      writes.splice(0);
      const quarter = (await hourHeight(page)) / 4;
      await withRefreshedCalendar(page, () => dragBy(page, `${band("Late01")} .k2b-calendar-event`, quarter));
      const moved = (await eventually(() => writes.find((write) => write.method === "PATCH")?.body)) as Record<string, unknown>;
      expect(moved).not.toHaveProperty("deadline");
      expect(moved).toMatchObject({ allDay: false });
      expect(await page.locator(band("Late01")).getAttribute("data-checkbox")).toBe("true");
      // The planned task is still open today, so checking off the last deadline does not finish the day.
      await page.evaluate(recordMarks, { selector: ".k2b-calendar-days__note[data-cheer]", name: "data-calendar-keys" });
      await page.getByRole("checkbox", { name: "Erledigt: Frachtbriefe prüfen" }).click();
      await eventually(() => writes.find((write) => write.path === "/api/spaces/Space1/items/Fracht/completed"));
      // Also no celebration that is over by now.
      expect(await page.evaluate(() => window.marks)).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.taskPlanning}] checks a deadline off with Space in the week, and puts the box back when the server refuses`, async () => {
    const page = await open(desktop, { href: hrefOf(TODAY, "week") });
    try {
      await watchDetail(page);
      writes.splice(0);
      await page.locator('.k2b-calendar-marker[data-calendar-entry="Fracht"] .k2b-calendar-event').focus();
      // The celebration ends by itself, so the test holds the time while it shows.
      await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
      await page.keyboard.press("Space");
      expect(await eventually(() => writes.find((write) => write.path === "/api/spaces/Space1/items/Fracht/completed")?.body)).toEqual(
        expect.objectContaining({ completed: true }),
      );
      expect(await page.getByRole("checkbox", { name: "Erledigt: Frachtbriefe prüfen" }).getAttribute("aria-checked")).toBe("true");
      const head = page.locator(`.k2b-calendar-week__head[data-calendar-head="${TODAY}"]`);
      await page.clock.runFor(2_000);
      expect(await head.getAttribute("data-cheer")).toBe("true");
      await page.clock.runFor(200);
      expect(await head.getAttribute("data-cheer")).toBeNull();
      expect(await page.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual([]);
    } finally {
      await page.context().close();
    }

    refused.add("/api/spaces/Space1/items/Fracht/completed");
    const refusing = await open(desktop);
    try {
      writes.splice(0);
      await refusing.getByRole("checkbox", { name: "Erledigt: Frachtbriefe prüfen" }).click();
      await eventually(() => writes.find((write) => write.path === "/api/spaces/Space1/items/Fracht/completed"));
      await refusing.waitForFunction(
        () => document.querySelector('[aria-label="Erledigt: Frachtbriefe prüfen"]')?.getAttribute("aria-checked") === "false",
      );
      // A refused check-off does not leave today celebrated.
      expect(await refusing.locator(".k2b-calendar-days__note[data-cheer]").count()).toBe(0);
    } finally {
      refused.clear();
      await refusing.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.commands}] the arrow keys page like J and K while the keyboard is in the calendar or nowhere; the week grid keeps them`, async () => {
    const page = await open(desktop);
    try {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press("ArrowRight");
      // the head names the month; the day the arrows went to is in the address
      await page.waitForURL(/cd=2026-10-10/);
      await page.keyboard.press("ArrowLeft");
      await page.waitForURL(/cd=2026-10-09/);
    } finally {
      await page.context().close();
    }

    const week = await open(desktop, { href: hrefOf(TODAY, "week") });
    try {
      await week.locator('[data-calendar-head="2026-10-09"]').focus();
      await week.keyboard.press("ArrowRight");
      expect(await week.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.calendarHead)).toBe("2026-10-10");
      await settled(week);
      expect(await title(week)).toBe("5.–11. Okt 2026");
    } finally {
      await week.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.commands}] counts what the days in view show, and N in the year view opens the new entry`, async () => {
    const week = await open(desktop, { href: hrefOf(TODAY, "week") });
    try {
      // Monday to Sunday hold twelve entries; the weeks loaded around them do not count.
      await week.getByText("12 Einträge", { exact: true }).waitFor();
    } finally {
      await week.context().close();
    }

    const year = await open(desktop, { href: hrefOf(TODAY, "year"), ready: ".k2b-calendar-header__today" });
    try {
      const colours = await year.locator('.k2b-calendar-year__day[data-today="true"]:not([data-outside])').evaluate((day) => {
        const month = day.closest(".k2b-calendar-year__month")!;
        const token = (name: string) => {
          const sample = document.createElement("span");
          sample.style.backgroundColor = `var(${name})`;
          month.append(sample);
          const value = getComputedStyle(sample).backgroundColor;
          sample.remove();
          return value;
        };
        return {
          day: getComputedStyle(day).backgroundColor,
          month: getComputedStyle(month).backgroundColor,
          todayTint: token("--k2-blue-tint"),
          surface: token("--sp-cal-n25"),
        };
      });
      expect(colours.day).toBe(colours.todayTint);
      expect(colours.month).toBe(colours.surface);
      expect(colours.day).not.toBe(colours.month);
      await runCommand(year, "spaces.calendar.new-event");
      await year.getByRole("dialog").waitFor();
    } finally {
      await year.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.commands}] Go to a day inside a run of empty days shows that day and names it in the URL`, async () => {
    // Without the move in the night to the 17th, which gives that day a row of its own ("from 06:00").
    const page = await open(desktop, { items: sample().filter((item) => item.id !== "Umzu16") });
    try {
      await page.locator('[data-calendar-keys="2026-10-17,2026-10-18"]').waitFor();
      await runCommand(page, "calendar.goto");
      const dialog = page.getByRole("dialog", { name: "Gehe zu" });
      await dialog.getByRole("textbox").fill("18.10.");
      await dialog.getByRole("textbox").press("Enter");
      await page.waitForURL(/cd=2026-10-18/);
      expect(await title(page)).toBe("Oktober 2026");
      expect(await page.locator('[data-calendar-keys="2026-10-18"]').count()).toBe(1);
    } finally {
      await page.context().close();
    }
  }, 40_000);

  test(`[${calendarDaysGroups.commands}] publishes its shortcuts as commands of the page, and its shortcuts dialog lists the same ones`, async () => {
    const page = await open(desktop);
    const commands = await page.evaluate(() => {
      const detail = { commands: [] as Array<{ id: string; title: string; shortcut?: string }> };
      window.dispatchEvent(new CustomEvent("cloud.command.collect", { detail }));
      return detail.commands.map((command) => [command.id, command.shortcut, command.title]);
    });
    expect(commands).toEqual(
      expect.arrayContaining([
        ["calendar.today", "h", "Heute"],
        ["calendar.next", "j", "Weiter"],
        ["calendar.previous", "k", "Zurück"],
        ["calendar.view.day", "1", "Ansicht Tag"],
        ["calendar.view.week", "2", "Ansicht Woche"],
        ["calendar.view.month", "3", "Ansicht Monat"],
        ["calendar.view.year", "4", "Ansicht Jahr"],
        ["calendar.goto", "g", "Gehe zu"],
        ["spaces.calendar.new-event", "n", "Neuer Termin"],
        ["spaces.calendar.new-task", "shift+n", "Neue Aufgabe mit Fälligkeit"],
      ]),
    );
    await page.getByRole("button", { name: "Space-Menü", exact: true }).click();
    await page.getByRole("menuitem", { name: "Tastenkürzel", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Tastenkürzel" });
    await dialog.waitFor();
    for (const label of ["Heute", "Weiter", "Gehe zu", "Neuer Termin", "Neue Aufgabe mit Fälligkeit"])
      await dialog.getByText(label, { exact: true }).waitFor();
    await page.keyboard.press("Escape");

    // New task opens the quick create as a task where a new entry fits: today at the next full hour.
    await page.evaluate(() => {
      const detail = { commands: [] as Array<{ id: string; action: () => void }> };
      window.dispatchEvent(new CustomEvent("cloud.command.collect", { detail }));
      detail.commands.find((command) => command.id === "spaces.calendar.new-task")?.action();
    });
    const popover = page.locator(".k2b-calendar-popover:popover-open");
    await popover.waitFor();
    expect(await popover.locator("[data-spaces-quick-create-when]").textContent()).toBe("fällig Fr 9. Okt, 11:00");
    await page.context().close();
  }, 40_000);
});

for (const viewport of [desktop, phone]) {
  const group = viewport.touch ? calendarDaysGroups.phoneAccessibility : calendarDaysGroups.desktopAccessibility;
  for (const view of ["month", "week", "day"] as const)
    test(`[${group}] ${view} at ${viewport.width} passes axe`, async () => {
      const page = await open(viewport, {
        href: hrefOf(TODAY, view),
        ready: viewport.touch && view !== "day" ? ".sp-cal-phone .sp-cal-pd[href]" : undefined,
      });
      if (view === "month" && viewport.touch) {
        const names = await page.locator(".sp-cal-pd").evaluateAll((links) => links.map((link) => link.getAttribute("aria-label")));
        expect(names.length).toBeGreaterThan(28);
        expect(new Set(names).size).toBe(names.length);
        expect(names.every((name) => name?.includes("2026"))).toBe(true);
      }
      await page.addScriptTag({ content: axeSource });
      const violations = await page.evaluate(async () => {
        const result = await window.axe!.run(document, {
          resultTypes: ["violations"],
          rules: { "label-content-name-mismatch": { enabled: true } },
        });
        return result.violations.map((violation) => ({
          rule: violation.id,
          nodes: violation.nodes.map((node) => ({ target: node.target, summary: node.failureSummary, html: node.html })),
        }));
      });
      expect(violations).toEqual([]);
    }, 60_000);
}

// axe decides contrast for only some cells of the phone month strip (it skipped most adjacent-month days), so measure
// every day number itself: the adjacent month after today must read like any other date, 4.5:1 on its surface.
for (const theme of ["light", "dark"] as const)
  test(`[${calendarDaysGroups.phoneAccessibility}] phone month strip (${theme}): every day number has 4.5:1`, async () => {
    const page = await open(phone, { href: hrefOf(TODAY, "month"), theme, ready: ".sp-cal-phone .sp-cal-pd[href]" });
    const measured = await page.evaluate(() => {
      const canvas = document.createElement("canvas").getContext("2d")!;
      const rgba = (value: string) => {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = value;
        canvas.fillRect(0, 0, 1, 1);
        return [...canvas.getImageData(0, 0, 1, 1).data];
      };
      const luminance = (rgb: number[]) => {
        const [r, g, b] = rgb.slice(0, 3).map((channel) => {
          const value = channel / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const surface = (element: Element | null): number[] => {
        for (let node = element; node; node = node.parentElement) {
          const color = rgba(getComputedStyle(node).backgroundColor);
          if (color[3] === 255) return color;
        }
        return rgba(getComputedStyle(document.body).backgroundColor);
      };
      const days = [...document.querySelectorAll<HTMLElement>(".sp-cal-phone .sp-cal-pd:not(.sp-cal-today, .sp-cal-cur) > b")];
      return {
        futureOutside: document.querySelectorAll(".sp-cal-phone .sp-cal-pd.sp-cal-out:not(.sp-cal-past)").length,
        low: days.flatMap((day) => {
          const [a, b] = [luminance(rgba(getComputedStyle(day).color)), luminance(surface(day))];
          const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          return ratio < 4.5 ? [`${day.parentElement!.className.trim()} ${day.textContent}: ${ratio.toFixed(2)}`] : [];
        }),
      };
    });
    expect(measured.futureOutside).toBeGreaterThan(0);
    expect(measured.low).toEqual([]);
    await page.context().close();
  }, 60_000);

// Measure the real port's computed styles, rather than a second copy of its mixing formula. Tags and status
// colours also accept custom values; black, white and yellow guard the extremes beyond the offered palettes.
const titlePalette = [
  ...new Set([
    ...SPACE_COLORS.map(([, color]) => color),
    ...PERSON_COLORS,
    ...Object.values(CALENDAR_PRIORITY_COLORS),
    ...tags.map((tag) => tag.color),
    CALENDAR_NEUTRAL_COLOR,
    "#000000",
    "#ffffff",
    "#ffff00",
  ]),
];
// the month runs in its own child: all six together came near the budget of one in WebKit
for (const view of ["month", "week", "day"] as const)
  for (const theme of ["light", "dark"] as const)
    test(`[${view === "month" ? calendarDaysGroups.titleColorsMonth : calendarDaysGroups.titleColors}] ${view} (${theme}): titles keep their colour and 4.7:1 on their tint`, async () => {
      const page = await open(desktop, {
        href: hrefOf(TODAY, view),
        theme,
        items: [
          ...sample(),
          ...Array.from({ length: 8 }, (_, index) =>
            event(`Extra${index}`, `Extra event ${index}`, "10-09", "10:00", "10-09", "11:00", team),
          ),
        ],
      });
      if (view === "month") {
        await page.locator(`.k2b-calendar-month__day[data-calendar-day-key="${TODAY}"] .k2b-calendar-month__more`).click();
        await page.locator("[popover]:popover-open .k2b-calendar-day-list__events").waitFor();
      }
      const measured = await page.evaluate((palette) => {
        const canvas = document.createElement("canvas").getContext("2d")!;
        const rgba = (value: string) => {
          canvas.clearRect(0, 0, 1, 1);
          canvas.fillStyle = value;
          canvas.fillRect(0, 0, 1, 1);
          return [...canvas.getImageData(0, 0, 1, 1).data];
        };
        const linear = (rgb: number[]) =>
          rgb.slice(0, 3).map((channel) => {
            const value = channel / 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
          });
        const luminance = (rgb: number[]) => {
          const [r, g, b] = linear(rgb);
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        const chroma = (rgb: number[]) => {
          const [r, g, b] = linear(rgb);
          const l = Math.cbrt(0.4122214708 * r! + 0.5363325363 * g! + 0.0514459929 * b!);
          const m = Math.cbrt(0.2119034982 * r! + 0.6806995451 * g! + 0.1073969566 * b!);
          const s = Math.cbrt(0.0883024619 * r! + 0.2817188376 * g! + 0.6299787005 * b!);
          return Math.hypot(1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s);
        };
        const hosts = [
          ...document.querySelectorAll<HTMLElement>(
            '.sp-cal .k2b-calendar-band, .sp-cal .k2b-calendar-month__segment > .k2b-calendar-event:not([data-display="marker"]), .sp-cal .k2b-calendar-day-list__events li > .k2b-calendar-event:not([data-display="marker"])',
          ),
        ];
        const kinds = [
          ...new Set(
            hosts.map((host) =>
              host.closest(".k2b-calendar-day-list__events")
                ? "overflow"
                : host.classList.contains("k2b-calendar-band")
                  ? `band-${host.dataset.past === "true" ? "past" : "future"}`
                  : host.dataset.bar === "true"
                    ? "month-bar"
                    : "month-event",
            ),
          ),
        ];
        const rows = palette.map((color) => {
          let ratio = Infinity,
            minimumChroma = Infinity;
          for (const host of hosts) {
            host.style.setProperty("--k2b-calendar-accent", color);
            const background = rgba(getComputedStyle(host).backgroundColor);
            for (const text of host.querySelectorAll<HTMLElement>(".sp-cal-t, .k2b-calendar-event__title, .k2b-calendar-event__hint")) {
              const style = getComputedStyle(text);
              const foreground = rgba(style.color);
              const alpha = (foreground[3]! / 255) * Number(style.opacity);
              const painted = foreground.slice(0, 3).map((channel, index) => channel * alpha + background[index]! * (1 - alpha));
              const [light, dark] = [luminance(painted), luminance(background)].sort((a, b) => b - a);
              ratio = Math.min(ratio, (light! + 0.05) / (dark! + 0.05));
              minimumChroma = Math.min(minimumChroma, chroma(painted));
            }
          }
          // Deliberately neutral choices keep their semantics; every chromatic choice must remain chromatic.
          const chromatic = !["#6b7280", "#475569", "#a1a1aa", "#000000", "#ffffff"].includes(color);
          return { color, ratio, chroma: minimumChroma, pass: ratio >= 4.7 && (!chromatic || minimumChroma >= 0.04) };
        });
        return { kinds, rows, relativeColor: CSS.supports("color", "oklch(from red calc(min(l, 0.465)) c h)") };
      }, titlePalette);
      expect(measured.relativeColor).toBe(true);
      expect(measured.kinds).toEqual(
        expect.arrayContaining(view === "month" ? ["month-event", "month-bar", "overflow"] : ["band-past", "band-future"]),
      );
      console.info(`title-colors ${view} ${theme}: ${JSON.stringify(measured.rows)}`);
      expect(measured.rows.filter((row) => !row.pass)).toEqual([]);
    }, 60_000);
