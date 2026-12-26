import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocaleProvider } from "@k2b/ui";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { CalendarItem, SpaceColumn, SpaceItem } from "@/contracts";
import { registerSsrTestPlugin } from "../../../../../../../../../packages/ui/test/ssr-test-plugin";
import { spaceMessages } from "../../messages";
import { CALENDAR_NEUTRAL_COLOR, CALENDAR_PRIORITY_COLORS, calendarMarkColor, calendarPersonColor } from "./colors";
import { type CalendarColorBy, defaultCalendarFilter } from "./filter";
import { spaceCalendarQuery } from "./query";
import type { DrawnCalendarView } from "./types";

/** A text as a regular expression matches it, `light-dark(...)` of a mark color included. */
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

beforeEach(() => setSystemTime(new Date("2026-10-24T12:00:00Z")));
afterEach(() => setSystemTime());

const root = mkdtempSync(join(tmpdir(), "spaces-calendar-render-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: Calendar, countOfRoute } = await import("./Calendar.port");

describe("Spaces calendar toolbar", () => {
  for (const [locale, title, first] of [
    ["en", "October 2026", "Nov 1"],
    ["de", "Oktober 2026", "1. Nov"],
  ] as const) {
    test(`month renders the continuous first week and month boundaries in ${locale}`, () => {
      const html = renderToString(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(Calendar, {
              space: { id: "Space1", name: "Website relaunch", color: "#2563eb" },
              view: "month",
              date: new Date("2026-10-09T12:00:00Z"),
              range: { from: "2026-08-30T22:00:00Z", to: "2026-12-20T23:00:00Z" },
              items: [],
              columns: [],
              tags: [],
              filter: defaultCalendarFilter,
              baseUrl: "/app/spaces/Space1",
              dateConfig: { locale, timeZone: "Europe/Berlin", firstDayOfWeek: 1 },
              canWrite: true,
            });
          },
        }),
      );
      expect(html).toContain(title);
      expect(html).toContain('data-continuous="true"');
      expect(html.match(/data-week-key="([^"]+)"/)?.[1]).toBe("2026-09-28");
      expect(html).toContain(`>${first}</span>`);
    });
  }

  test("leaves creating and the filters to the page's head and status row, and selects a day by a click", () => {
    const html = renderToString(() =>
      createComponent(Calendar, {
        space: { id: "Space1", name: "Website relaunch", color: "#2563eb" },
        items: [],
        columns: [],
        tags: [],
        filter: defaultCalendarFilter,
        view: "month",
        date: new Date("2026-08-16T00:00:00.000Z"),
        baseUrl: "/app/spaces/Space1",
        dateConfig: { locale: "en", timeZone: "UTC", weekStartsOn: 1 },
        canWrite: true,
      }),
    );

    // The v2 page's head holds New event, its status row the filters and the count; the calendar keeps none of them.
    expect(html).not.toContain("New event");
    expect(html).not.toContain('aria-label="Scope"');
    expect(html).not.toContain("0 shown");
    // A day is selected, not opened, by a click: it links nowhere, and its week number opens the week.
    expect(html).toContain('role="gridcell"');
    expect(html).not.toMatch(/<a[^>]*class="k2b-calendar-month__day-number/);
    expect(html).toMatch(/<a [^>]*class="k2b-calendar-month__week-link[^"]*"[^>]*href="[^"]*view=calendar&amp;cv=week/);
    expect(html).not.toContain("Create event on");
  });

  test("keeps precise empty-slot creation in the day view", () => {
    const html = renderToString(() =>
      createComponent(Calendar, {
        space: { id: "Space1", name: "Website relaunch", color: "#2563eb" },
        items: [],
        columns: [],
        tags: [],
        filter: defaultCalendarFilter,
        view: "day",
        date: new Date("2026-08-16T00:00:00.000Z"),
        baseUrl: "/app/spaces/Space1",
        dateConfig: { locale: "en", timeZone: "UTC", weekStartsOn: 1 },
        canWrite: true,
      }),
    );

    // The day the reader opened shows its hours even when nothing is planned, with free time to create in.
    expect(html).toContain('data-calendar-body="2026-08-16"');
    expect(html).toMatch(/class="k2b-calendar-gap__button"[^>]*aria-label="16 hrs free, 06:00 to 22:00\. Create event 09:00–10:00"/);
  });

  test("shows a band's title and time in the day view, and leaves the description to the detail", () => {
    const item: CalendarItem = {
      id: "Event1",
      spaceId: "Space1",
      spaceName: "Planning",
      spaceColor: "#3b82f6",
      title: "Customer demo",
      descriptionPreview: "Walk through the new workspace flow.",
      location: null,
      url: null,
      startsAt: "2026-08-16T09:00:00.000Z",
      endsAt: "2026-08-16T10:30:00.000Z",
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
    };
    const html = renderToString(() =>
      createComponent(Calendar, {
        space: { id: "Space1", name: "Website relaunch", color: "#2563eb" },
        items: [item],
        columns: [],
        tags: [],
        filter: defaultCalendarFilter,
        view: "day",
        date: new Date("2026-08-16T00:00:00.000Z"),
        baseUrl: "/app/spaces/Space1",
        dateConfig: { locale: "en", timeZone: "UTC", weekStartsOn: 1 },
        canWrite: false,
      }),
    );

    // The day view's band shows its title and time; the description waits in the detail.
    expect(html).toContain("Customer demo");
    expect(html).toContain("09:00–10:30");
    expect(html).not.toContain("Walk through the new workspace flow.");
  });
});

const columns: SpaceColumn[] = [
  { id: "Col001", spaceId: "Space1", name: "To do", color: "#6b7280", rank: "1", isDone: false },
  { id: "Col002", spaceId: "Space1", name: "In progress", color: null, rank: "2", isDone: false },
];
const fair = { id: "Tag001", spaceId: "Space1", name: "Fair", color: "#8b5cf6" };
const press = { id: "Tag002", spaceId: "Space1", name: "Press", color: "#ec4899" };
const robin = { id: "11111111-1111-4111-8111-111111111111", kind: "user" as const, displayName: "Robin Example", avatarHash: null };
const base = (patch: Partial<CalendarItem>): CalendarItem => ({
  id: "Item01",
  spaceId: "Space1",
  spaceName: "Spring fair",
  spaceColor: "#3b82f6",
  title: "Item",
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
const items: CalendarItem[] = [
  base({
    id: "Event1",
    title: "Stand meeting",
    startsAt: "2026-08-12T09:00:00.000Z",
    endsAt: "2026-08-12T10:00:00.000Z",
    tags: [fair, press],
    assignees: [robin],
  }),
  base({ id: "Task01", title: "Send the press kit", deadline: "2026-08-12T16:00:00.000Z", priority: "urgent", tags: [press] }),
  base({ id: "Task02", title: "Count the chairs", deadline: "2026-08-12T17:00:00.000Z", priority: "low", columnId: "Col002" }),
];
const renderView = (view: DrawnCalendarView, locale: "en" | "de", colorBy: CalendarColorBy = "tag") =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return calendarFor(view, locale, colorBy);
      },
    }),
  );
const calendarFor = (view: DrawnCalendarView, locale: "en" | "de", colorBy: CalendarColorBy) =>
  createComponent(Calendar, {
    space: { id: "Space1", name: "Website relaunch", color: "#2563eb" },
    items,
    columns,
    tags: [fair, press],
    filter: { ...defaultCalendarFilter, colorBy },
    view,
    date: new Date("2026-08-12T00:00:00.000Z"),
    baseUrl: "/app/spaces/Space1",
    dateConfig: { locale, timeZone: "UTC", weekStartsOn: 1 },
    canWrite: true,
  });
/** Each rendered item by its title: its link markup up to the closing tag. */
const chip = (html: string, title: string) => {
  const match = new RegExp(`<a [^>]*data-calendar-event[^>]*>(?:(?!</a>).)*${title}(?:(?!</a>).)*</a>`, "s").exec(html);
  if (!match) throw new Error(`No calendar item "${title}"`);
  return match[0];
};

describe("Spaces calendar month count", () => {
  test("counts only the entries of the month it names, not those on the padding days, on the server as in the browser", () => {
    const monthItems = [
      base({ id: "Event1", startsAt: "2026-09-29T10:00:00+02:00", endsAt: "2026-09-29T11:00:00+02:00" }),
      base({ id: "Event2", startsAt: "2026-09-30T23:30:00+02:00", endsAt: "2026-09-30T23:59:00+02:00" }),
      base({ id: "Event3", startsAt: "2026-10-31T23:30:00+01:00", endsAt: "2026-11-01T00:30:00+01:00" }),
      base({ id: "Event4", allDay: true, startsAt: "2026-09-29T22:00:00.000Z", endsAt: "2026-10-02T22:00:00.000Z" }),
      base({ id: "Event5", allDay: true, startsAt: "2026-10-31T23:00:00.000Z", endsAt: "2026-11-01T23:00:00.000Z" }),
      base({ id: "Task01", deadline: "2026-10-14T22:00:00.000Z" }),
    ];
    // The page's status row starts from this count before the calendar lays out its weeks.
    const count = countOfRoute({
      items: monthItems,
      columns,
      filter: defaultCalendarFilter,
      view: "month",
      date: new Date("2026-10-14T22:00:00.000Z"),
      baseUrl: "/app/spaces/Space1",
      dateConfig: { locale: "en", timeZone: "Europe/Berlin", weekStartsOn: 1 },
    });
    expect(count).toBe(3);
  });
});

describe("Spaces calendar colors", () => {
  // Before the items' day, so the open tasks are not overdue yet; one test reads them past it.
  beforeEach(() => setSystemTime(new Date("2026-08-01T12:00:00Z")));

  // The month frame (mockup v7) keeps what was done on its day: the ring filled with a check, the title struck through.
  test("a task done on its day stays in the month and the week, struck through, and never turns red", () => {
    setSystemTime(new Date("2026-10-24T12:00:00Z"));
    const done = base({
      id: "Task03",
      title: "Order the welcome packs",
      deadline: "2026-08-12T16:00:00.000Z",
      completedAt: "2026-08-12T15:00:00.000Z",
    });
    const render = (view: DrawnCalendarView) =>
      renderToString(() =>
        createComponent(LocaleProvider, {
          locale: "en",
          get children() {
            return createComponent(Calendar, {
              space: { id: "Space1", name: "Website relaunch", color: "#2563eb" },
              items: [done],
              columns,
              tags: [fair, press],
              filter: defaultCalendarFilter,
              view,
              date: new Date("2026-08-12T00:00:00.000Z"),
              baseUrl: "/app/spaces/Space1",
              dateConfig: { locale: "en", timeZone: "UTC", weekStartsOn: 1 },
              canWrite: true,
            });
          },
        }),
      );
    const month = chip(render("month"), "Order the welcome packs");
    expect(month).toMatch(/class="sp-cal-rg" data-on=""[^>]*><i class="ti ti-check"/);
    expect(month).toMatch(/class="sp-cal-t" data-done=""/);
    expect(month).not.toContain('data-overdue="true"');
    const week = render("week");
    expect(week).toMatch(/data-checked="true"[^>]*>(?:(?!<\/a>).)*Order the welcome packs/s);
    expect(week).not.toMatch(/data-overdue="true"[^>]*>(?:(?!<\/a>).)*Order the welcome packs/s);
  });

  test("an open task past its deadline turns red and says so", () => {
    setSystemTime(new Date("2026-10-24T12:00:00Z"));
    const urgent = chip(renderView("month", "en"), "Send the press kit");
    expect(urgent).toContain('data-overdue="true"');
    expect(urgent).toContain('aria-description="Send the press kit, 16:00, overdue, Deadline, Priority: Urgent"');
  });

  for (const locale of ["en", "de"] as const) {
    for (const view of ["day", "week", "month"] as const) {
      test(`${view} view in ${locale}: tag colors for events and tasks, tasks as markers, a flag for urgent work`, () => {
        const html = renderView(view, locale);
        const event = chip(html, "Stand meeting");
        const urgent = chip(html, "Send the press kit");
        const calm = chip(html, "Count the chairs");

        // The event's first tag fills its band; its second tag is a dot where there is room, in the tag's mark color.
        expect(event).toContain("--k2b-calendar-accent:#8b5cf6");
        expect(event).not.toContain('data-display="marker"');
        expect(event).toMatch(
          new RegExp(
            `data-spaces-calendar-dots[^>]*>(?:<!--[^>]*-->)*<span class="size-1\\.5 rounded-full" style="background-color:${escaped(calendarMarkColor("#ec4899")!)}"`,
          ),
        );
        expect(event).not.toContain("ti-checkbox");
        // A task takes its tag's color too, as a marker instead of a band: in the month with the mockup's ring in its
        // content, in the day and week views as a marker whose real checkbox the calendar draws.
        expect(urgent).toContain('data-display="marker"');
        expect(urgent).toContain("--k2b-calendar-accent:#ec4899");
        if (view === "month") expect(urgent).toContain('class="sp-cal-rg"');
        else expect(html).toContain(`aria-label="${locale === "de" ? "Erledigt" : "Done"}: Send the press kit"`);
        expect(urgent).toContain(`title="${locale === "de" ? "Dringend" : "Urgent"}"`);
        // The visible content names the entry; its description also says what the marker and flag show.
        // A deadline is a moment and names its one time in every view; the month shows it before the title (mockup v7).
        const at = (time: string) => `, ${time}`;
        if (view === "month") expect(urgent).toContain('<span class="sp-cal-tm">16:00</span>');
        expect(urgent).toContain(
          locale === "de"
            ? `aria-description="Send the press kit${at("16:00")}, Fälligkeitsdatum, Priorität: Dringend"`
            : `aria-description="Send the press kit${at("16:00")}, Deadline, Priority: Urgent"`,
        );
        expect(calm).toContain(`aria-description="Count the chairs${at("17:00")}, ${locale === "de" ? "Fälligkeitsdatum" : "Deadline"}"`);
        expect(event).toContain(
          locale === "de" ? 'aria-description="Stand meeting, 09:00 bis 10:00"' : 'aria-description="Stand meeting, 09:00 to 10:00"',
        );
        // Without a tag, the status color; without one either, the calm neutral. Low priority shows no flag.
        expect(calm).toContain(`--k2b-calendar-accent:${CALENDAR_NEUTRAL_COLOR}`);
        expect(calm).not.toContain("data-spaces-calendar-flag");
        expect(html).not.toMatch(/data-color="(amber|red)"/);
      });
    }

    test(`year view in ${locale}: day indicators show the same item colors, as marks`, () => {
      const byTag = renderView("year", locale);
      expect(byTag).toContain(locale === "de" ? "Oktober" : "October");
      const indicator = (color: string) =>
        new RegExp(`class="k2b-calendar-year__indicator"[^>]*style="background-color:${escaped(calendarMarkColor(color)!)}"`);
      expect(byTag).toMatch(indicator("#8b5cf6"));
      expect(renderView("year", locale, "status")).toMatch(indicator("#6b7280"));
    });
  }

  test("status, priority, and person modes re-color the same items", () => {
    const status = renderView("month", "en", "status");
    expect(chip(status, "Stand meeting")).toContain("--k2b-calendar-accent:#6b7280");
    expect(chip(status, "Count the chairs")).toContain(`--k2b-calendar-accent:${CALENDAR_NEUTRAL_COLOR}`);
    expect(chip(status, "Stand meeting")).not.toContain("data-spaces-calendar-dots");

    const priority = renderView("month", "en", "priority");
    expect(chip(priority, "Send the press kit")).toContain(`--k2b-calendar-accent:${CALENDAR_PRIORITY_COLORS.urgent}`);
    expect(chip(priority, "Count the chairs")).toContain(`--k2b-calendar-accent:${CALENDAR_PRIORITY_COLORS.low}`);
    expect(chip(priority, "Stand meeting")).toContain(`--k2b-calendar-accent:${CALENDAR_NEUTRAL_COLOR}`);

    const person = renderView("month", "en", "person");
    expect(chip(person, "Stand meeting")).toContain(`--k2b-calendar-accent:${calendarPersonColor("Robin Example")}`);
    expect(chip(person, "Send the press kit")).toContain(`--k2b-calendar-accent:${CALENDAR_NEUTRAL_COLOR}`);
  });

  test("a reset of the filters keeps the color choice, which is no filter", () => {
    const query = spaceCalendarQuery("en", { columns, tags: [fair, press] });
    const address = "view=calendar&ctype=task&ccolor=person&cv=month";
    const reset = query.serialize(query.reset(), address);
    expect(reset.get("ccolor")).toBe("person");
    expect(reset.get("cv")).toBe("month");
    expect(reset.has("ctype")).toBe(false);
  });

  test("keeps the color choice in every calendar link", () => {
    const html = renderView("month", "de", "person");
    // the week numbers link the week; the views are the page's menu ("Month ▾", mockup v7)
    expect(html).toContain("view=calendar&amp;cv=week");
    expect([...html.matchAll(/href="([^"]*view=calendar[^"]*)"/g)].every(([, href]) => href!.includes("ccolor=person"))).toBe(true);
    expect(renderView("month", "en")).not.toContain("ccolor=");
  });

  test("leaves the views to the page's menu (mockup v7: Monat ▾), and offers no timeline", () => {
    const html = renderView("month", "de");
    expect(html).toContain('data-view-switcher="false"');
    expect(html).not.toContain('role="radio"');
    expect(html).not.toContain("cv=timeline");
    expect(html).not.toContain("Zeitleiste");
  });
});

describe("Spaces task tray below the day view", () => {
  const task = (id: string, title: string, extra: Partial<SpaceItem> = {}): SpaceItem => ({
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
    deadline: null,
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
  const overdue = [
    task("Late01", "Countersign the contract", { deadline: "2026-10-06T15:00:00.000Z" }),
    task("Late02", "Send wireframe feedback", { deadline: "2026-10-05T15:00:00.000Z", activeBlockerCount: 1 }),
  ];
  const undated = [task("Open01", "Clean up the customer list"), task("Open02", "Order trade fair giveaways")];
  const render = (options: {
    canWrite?: boolean;
    locale?: string;
    filter?: typeof defaultCalendarFilter;
    view?: DrawnCalendarView;
    tray: { overdue: { items: SpaceItem[]; total: number }; undated: { items: SpaceItem[]; total: number } } | null;
  }) => {
    const locale = options.locale ?? "en";
    const filter = options.filter ?? defaultCalendarFilter;
    return renderToString(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          return createComponent(Calendar, {
            space: { id: "Space1", name: "Website relaunch", color: "#2563eb" },
            items: [],
            columns: [],
            tags: [],
            filter,
            view: options.view ?? "day",
            date: new Date("2026-10-08T00:00:00.000Z"),
            baseUrl: "/app/spaces/Space1?view=calendar&cv=day",
            dateConfig: { locale, timeZone: "UTC", weekStartsOn: 1 },
            canWrite: options.canWrite ?? true,
            tray: options.tray,
          });
        },
      }),
    );
  };

  test("reads overdue tasks and the reader's undated tasks after the day, where they show", () => {
    const html = render({ tray: { overdue: { items: overdue, total: 7 }, undated: { items: undated, total: 2 } } });
    const tray = html.indexOf('aria-label="Overdue tasks and your tasks without a date"');
    expect(tray).toBeGreaterThan(-1);
    // The document follows the screen, so Tab and a screen reader reach the row below the day after it.
    expect(tray).toBeGreaterThan(html.lastIndexOf("k2b-calendar-time-grid__slot"));
    expect(html).not.toContain("order-last");
    expect(html.indexOf(">Overdue</h3>")).toBeLessThan(html.indexOf(">Yours, no date</h3>"));
    expect(html.indexOf("Countersign the contract")).toBeLessThan(html.indexOf("Clean up the customer list"));
    // Items open their detail on the day shown.
    expect(html).toContain('href="/app/spaces/Space1?view=calendar&amp;cv=day&amp;cd=2026-10-08&amp;item=Late01"');
    // A blocked task has no checkbox and says why; every other task can be checked off.
    expect(html).toContain('data-k2-part="Check" data-label-hidden=""');
    expect(html).toContain("Mark complete: Countersign the contract");
    expect(html).not.toContain("Mark complete: Send wireframe feedback");
    expect(html).toContain("1 open dependency");
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    // Only a part with more tasks than it shows links to the list with all of them, under the same query.
    expect(html).toContain('aria-label="Show all 7 overdue tasks"');
    expect(html).toContain('href="/app/spaces/Space1?view=list&amp;type=task&amp;deadline=overdue&amp;sort=deadline.desc"');
    expect(html).not.toContain("Show all 2");
  });

  test("keeps the list link on the calendar's filter, and the reader's undated tasks on them", () => {
    const filter = { ...defaultCalendarFilter, assignedTo: "assigned" as const, priorities: ["urgent" as const], tagIds: ["Tag001"] };
    const html = render({ filter, tray: { overdue: { items: [], total: 0 }, undated: { items: undated, total: 9 } } });
    expect(html).not.toContain(">Overdue</h3>");
    expect(html).toContain(
      'href="/app/spaces/Space1?view=list&amp;type=task&amp;priority=urgent&amp;tags=Tag001&amp;assignedTo=me&amp;deadline=none&amp;sort=priority.asc"',
    );
  });

  test("offers no checkbox to a reader who may not change tasks", () => {
    const html = render({ canWrite: false, tray: { overdue: { items: overdue, total: 2 }, undated: { items: undated, total: 2 } } });
    expect(html).toContain("Countersign the contract");
    expect(html).not.toContain('type="checkbox"');
  });

  test("keeps its row with a quiet note when nothing waits, in German too", () => {
    const empty = { overdue: { items: [], total: 0 }, undated: { items: [], total: 0 } };
    expect(render({ tray: empty })).toContain("Nothing overdue, and no tasks of yours without a date");
    const german = render({ locale: "de", tray: { overdue: { items: overdue, total: 2 }, undated: empty.undated } });
    expect(german).toContain(">Überfällig</h3>");
    expect(german).toContain('aria-label="Überfällige Aufgaben und deine Aufgaben ohne Datum"');
    expect(render({ locale: "de", tray: empty })).toContain("Nichts überfällig und nichts ohne Datum für dich");
  });

  test("says that the filter leaves nothing, rather than that nothing waits, when the calendar is filtered", () => {
    const empty = { overdue: { items: [], total: 0 }, undated: { items: [], total: 0 } };
    for (const filter of [
      { ...defaultCalendarFilter, assignedTo: "unassigned" as const },
      { ...defaultCalendarFilter, priorities: ["urgent" as const] },
      { ...defaultCalendarFilter, tagIds: ["Tag001"] },
    ]) {
      const html = render({ filter, tray: empty });
      expect(html).toContain("Nothing overdue or undated under this filter");
      expect(html).not.toContain("no tasks of yours without a date");
    }
    // Showing tasks only, or another color, leaves the tray as it is.
    expect(render({ filter: { ...defaultCalendarFilter, type: "task", colorBy: "priority" }, tray: empty })).toContain(
      "Nothing overdue, and no tasks of yours without a date",
    );
    expect(render({ locale: "de", filter: { ...defaultCalendarFilter, assignedTo: "me" }, tray: empty })).toContain(
      "Mit diesem Filter nichts überfällig oder ohne Datum",
    );
  });

  test("names each Show all link starting with the words it shows, in every language", () => {
    const html = render({ locale: "de", tray: { overdue: { items: overdue, total: 7 }, undated: { items: undated, total: 3 } } });
    expect(html).toContain('aria-label="Alle anzeigen: 7 überfällige Aufgaben"');
    expect(html).toContain('aria-label="Alle anzeigen: 3 deiner Aufgaben ohne Datum"');
    // Voice control finds a link by what it shows only where its name contains those words.
    for (const locale of ["en", "de"]) {
      const { t } = spaceMessages.resolve([locale]);
      expect(t.taskTrayAllOverdue({ count: 7 }).startsWith(t.taskTrayShowAll)).toBe(true);
      expect(t.taskTrayAllUndated({ count: 3 }).startsWith(t.taskTrayShowAll)).toBe(true);
    }
  });

  test("keeps the row free while the day loads, and shows none for events only or in the other views", () => {
    const loading = render({ tray: null });
    expect(loading).toMatch(/aria-busy="true"[^>]*data-spaces-task-tray/);
    expect(loading).not.toContain("Nothing overdue");
    expect(render({ filter: { ...defaultCalendarFilter, type: "event" }, tray: null })).not.toContain("data-spaces-task-tray");
    const full = { overdue: { items: overdue, total: 2 }, undated: { items: undated, total: 2 } };
    for (const view of ["week", "month", "year"] as const) expect(render({ view, tray: full })).not.toContain("data-spaces-task-tray");
  });
});

for (const timeZone of ["America/Los_Angeles", "Europe/Berlin", "Pacific/Kiritimati"]) {
  test(`all-day deadlines appear in the day and week all-day row in ${timeZone}`, () => {
    for (const view of ["day", "week"] as const) {
      const html = renderToString(() =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(Calendar, {
              space: { id: "Space1", name: "Website relaunch", color: "#2563eb" },
              items: [base({ title: "Ganztägig fällig", deadline: "2026-10-24", deadlineAllDay: true })],
              columns,
              tags: [],
              filter: defaultCalendarFilter,
              view,
              date: new Date("2026-10-24T09:00:00Z"),
              baseUrl: "/app/spaces/Space1",
              dateConfig: { locale: "de", timeZone },
              canWrite: false,
            });
          },
        }),
      );
      expect(html).toMatch(
        new RegExp(`class="k2b-calendar-${view === "day" ? "days" : "week"}__all-day"[^>]*>(?:(?!<header).)*Ganztägig fällig`, "s"),
      );
      expect(html).not.toContain("Ganztägig fällig, 00:00");
    }
  });
}
