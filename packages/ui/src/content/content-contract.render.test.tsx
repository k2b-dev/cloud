import { describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { dates } from "@k2b/stdlib";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import type { CalendarEvent, CalendarView } from "./Calendar";
import type { DataTableProps } from "./DataTable";
import { getFileViewPreviewKind } from "./file-view-preview";

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-content-contract-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: Calendar } = await import("./Calendar");
const { checkCalendarMessages } = await import("./calendar-messages");
const { default: Chart } = await import("./Chart");
const { default: CodeDisplay } = await import("./CodeDisplay");
const { default: DataTable } = await import("./DataTable");
const { LocaleProvider } = await import("../intl/locale");
const { SectionLevel } = await import("../v2/section-level");
const { DocCode, DocConceptGrid, DocRows } = await import("./Docs");
const { default: FileTree } = await import("./FileTree");
const { default: LogEntriesTable } = await import("./LogEntriesTable");
const { default: MarkdownView } = await import("./MarkdownView");
const { Pagination } = await import("./Pagination");
const { default: PdfViewer } = await import("./PdfViewer");
const { default: RangePicker } = await import("./RangePicker");
const { default: StructuredDataPreview } = await import("./StructuredDataPreview");
const contentCss = await Bun.file(resolve(import.meta.dir, "../styles/content-parity.css")).text();
const uiCss = await Bun.file(resolve(import.meta.dir, "../styles/index.css")).text();

describe("@k2b/ui Cloud content contract", () => {
  test("calendar day headings inherit the section level and allow an explicit level", () => {
    setSystemTime(new Date("2026-11-05T10:30:00Z"));
    try {
      for (const [context, headingLevel, expected] of [
        [2, undefined, 2],
        [3, undefined, 3],
        [3, 4, 4],
      ] as const) {
        const html = renderToString(() =>
          createComponent(SectionLevel.Provider, {
            value: context,
            get children() {
              return createComponent(Calendar, {
                date: "2026-11-05",
                view: "day",
                dayHours: [6, 22],
                events: [],
                range: { from: "2026-11-05", to: "2026-11-08" },
                timeZone: "UTC",
                headingLevel,
              });
            },
          }),
        );
        const headings = [...html.matchAll(/<h([2-5])\b[^>]*class="k2b-calendar-days__title(?:\s|")/g)];
        expect(headings.length).toBeGreaterThan(0);
        expect([...new Set(headings.map((heading) => heading[1]))]).toEqual([String(expected)]);
      }
    } finally {
      setSystemTime();
    }
  });

  for (const [locale, title, first] of [
    ["en", "October 2026", "Nov 1"],
    ["de", "Oktober 2026", "1. Nov"],
  ] as const) {
    test(`continuous month starts at the first's week in ${locale} on the server`, () => {
      const html = renderToString(() =>
        createComponent(Calendar, {
          view: "month",
          date: "2026-10-09",
          events: [],
          range: { from: "2026-08-31", to: "2026-12-21" },
          dateConfig: { locale, timeZone: "Europe/Berlin", firstDayOfWeek: 1 },
        }),
      );
      expect(html).toContain(title);
      expect(html).toContain('data-continuous="true"');
      expect(html).toContain('role="rowgroup"');
      expect(html.match(/data-week-key="([^"]+)"/)?.[1]).toBe("2026-09-28");
      expect(html).toContain("--k2b-calendar-week-index:0");
      expect(html).toContain('data-month-first="true"');
      expect(html).toContain(`>${first}</span>`);
      expect(html).not.toContain('data-week-key="2026-08-31"');
    });
  }

  test("keeps every shipped locale of the calendar's own strings complete", () => {
    expect(checkCalendarMessages()).toEqual([]);
  });

  test("overflow loaders never run on the server, including days with only omitted entries", () => {
    setSystemTime(new Date("2026-11-05T07:50:00Z"));
    try {
      let loads = 0;
      for (const view of ["month", "week", "day"] as const)
        for (const dayHours of [undefined, [7, 21] as const]) {
          const html = renderToString(() =>
            createComponent(Calendar, {
              view,
              dayHours,
              date: "2026-11-05",
              events: [],
              timeZone: "UTC",
              omittedByDay: { "2026-11-05": 7 },
              loadDay: async () => {
                loads += 1;
                return [];
              },
            }),
          );
          expect(html).toContain("+7");
          expect(html).not.toContain('role="status"');
          expect(html).not.toContain('role="alert"');
        }
      expect(loads).toBe(0);
    } finally {
      setSystemTime();
    }
  });

  test("marks only the calendar's week and day hour scrollers for workspace detail", () => {
    const render = (view: CalendarView, dayHours?: readonly [number, number]) =>
      renderToString(() => createComponent(Calendar, { date: "2026-07-19", events: [], view, timeZone: "UTC", dayHours }));
    for (const view of ["week", "day"] as const) {
      const html = render(view);
      expect(html).toContain(`class="k2b-calendar-time-grid" data-view="${view}"`);
      expect(html).toContain('class="k2b-calendar-time-grid__scroll k2b-detail-trail"');
      expect(html).not.toContain('class="k2b-calendar-time-grid k2b-detail-trail"');
    }
    expect(render("week", [6, 22])).toContain('class="k2b-calendar-week__scroll k2b-detail-trail"');
    expect(render("day", [6, 22])).toContain('class="k2b-calendar-days__scroll k2b-detail-trail"');
    expect(render("month")).not.toContain("k2b-detail-trail");
  });

  test("keeps the complete calendar event and view contract on the server", () => {
    const events: CalendarEvent[] = [
      {
        id: "review",
        title: "Review",
        start: "2026-07-15T09:00:00Z",
        end: "2026-07-15T10:00:00Z",
        color: "emerald",
        location: "Studio",
      },
      {
        id: "planning",
        title: "Planning",
        start: "2026-07-16T09:00:00Z",
        end: "2026-07-16T10:00:00Z",
        colorHex: "#0ea5e9",
      },
    ];
    const html = renderToString(() =>
      createComponent(Calendar, {
        date: "2026-07-15T12:00:00Z",
        events,
        view: "month",
        views: ["day", "week", "month", "year"],
        timeZone: "UTC",
        withWeekNumbers: true,
        navigationPending: true,
        getDateHref: (date, view) => `/calendar?view=${view}&date=${date.toISOString()}`,
        getViewHref: (view) => `/calendar?view=${view}`,
      }),
    );

    expect(html).toContain('aria-label="Calendar view"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toMatch(/class="k2b-button k2b-calendar-header__today[^"]*"[^>]*data-size="sm"[^>]*data-variant="input"/);
    expect(html).toContain('<span class="k2b-button__label">Today</span>');
    // Only the day and week views that scroll through their days point the Today button toward today.
    expect(html).not.toContain("k2b-calendar-header__today-direction");
    expect(html).not.toMatch(/k2b-calendar-header__today[^>]*data-direction/);
    expect(html).toContain("Review");
    expect(html).toContain("Review, 09:00 to 10:00");
    expect(html).toContain("view=day");
    // A month day is a selectable grid cell and links nowhere; its week number opens the week, and a one-day event
    // shows its start time before the title.
    expect(html).toContain('role="grid" aria-label="July 2026" aria-multiselectable="true"');
    expect(html).toMatch(/role="gridcell" tabindex="0" aria-description="Wednesday, July 1, 2026" aria-selected="false"/);
    expect(html).not.toContain('aria-label="Open Wednesday, July 1, 2026"');
    expect(html).toMatch(
      /<a [^>]*class="k2b-calendar-month__week-link[^"]*"[^>]*aria-label="Week 27, open week" href="\/calendar\?view=week&amp;date=2026-06-29/,
    );
    expect(html).toContain('<span class="k2b-calendar-event__time">09:00</span><span class="k2b-calendar-event__title">Review</span>');
    expect(html).not.toContain("k2b-calendar-month__day-target");
    expect(html).toContain("--k2b-calendar-accent:#0ea5e9");
    expect(html).not.toContain("background-color:color-mix");
    expect(contentCss).toContain("--k2b-calendar-accent: #10b981");
    expect(contentCss).not.toContain("--k2b-calendar-event-text");
    // An entry is a light neutral surface with neutral text; a thin edge in its color carries the category.
    expect(contentCss).toMatch(
      /\.k2b-calendar-event \{[^}]*border: 1px solid var\(--k2b-calendar-edge\);[^}]*color: var\(--k2b-text\);[^}]*background: var\(--k2b-calendar-event-surface\);/s,
    );
    // The edge clamps its color's lightness per theme, so any colorHex keeps 3:1 against the surface.
    expect(contentCss).toContain("clamp(var(--k2b-calendar-edge-floor), l, var(--k2b-calendar-edge-ceiling))");
    expect(contentCss).toMatch(/\.k2b-calendar-event__title \{[^}]*font-weight: 500;/s);
    expect(contentCss).toMatch(/\.k2b-calendar-event__title \+ \.k2b-calendar-event__meta \{[^}]*margin-top: 0\.25rem;/s);
    const createInMonthHtml = renderToString(() =>
      createComponent(Calendar, {
        date: "2026-07-15T12:00:00Z",
        events: [],
        view: "month",
        timeZone: "UTC",
        getDateHref: (date, view) => `/calendar?view=${view}&date=${date.toISOString()}`,
        onSlotActivate: () => undefined,
      }),
    );
    // Creating is Enter, N, a double-click, or a drag on the selection: no day becomes a create button or a link.
    expect(createInMonthHtml).not.toContain("Create event on");
    expect(createInMonthHtml).toMatch(/<span class="k2b-calendar-month__day-number"/);
    const shortEventHtml = renderToString(() =>
      createComponent(Calendar, {
        date: "2026-07-15T12:00:00Z",
        events: [{ id: "short", title: "Short event", start: "2026-07-15T09:00:00Z", end: "2026-07-15T09:15:00Z" }],
        view: "day",
        timeZone: "UTC",
      }),
    );
    expect(shortEventHtml).toContain('data-short="true"');
    const markerHtml = renderToString(() =>
      createComponent(Calendar, {
        date: "2026-07-15T12:00:00Z",
        events: [
          { id: "due", title: "Submit report", start: "2026-07-15", allDay: true, display: "marker", colorHex: "#8b5cf6" },
          { id: "band", title: "Offsite", start: "2026-07-15", allDay: true, colorHex: "#8b5cf6" },
        ],
        view: "month",
        timeZone: "UTC",
      }),
    );
    // A deadline draws no dot: its dashed edge in its color sets it apart from the event beside it.
    expect(markerHtml).toMatch(
      /data-display="marker"[^>]*>(?:<!--[^>]*-->)*<span class="k2b-calendar-event__title">(?:<!--[^>]*-->)*Submit report/,
    );
    expect(markerHtml.match(/data-display="marker"/g)).toHaveLength(1);
    expect(markerHtml).not.toContain("k2b-calendar-event__marker");
    expect(contentCss).toMatch(/\.k2b-calendar-event\[data-display="marker"\] \{\s*border-style: dashed;\s*background: transparent;/);
    // Hover and selection come later in the sheet, so a marker still tints like an event.
    expect(contentCss.indexOf('[data-display="marker"]')).toBeLessThan(contentCss.indexOf('.k2b-calendar-event[data-selected="true"] {'));
    // A timed deadline is a moment: the month names its one time, as the day and the week do, not a span of an hour.
    const deadlineHtml = renderToString(() =>
      createComponent(Calendar, {
        date: "2026-08-12T12:00:00Z",
        events: [{ id: "kit", title: "Send the press kit", start: "2026-08-12T16:00:00Z", end: "2026-08-12T16:00:00Z" }],
        view: "month",
        timeZone: "UTC",
      }),
    );
    expect(deadlineHtml).toMatch(/aria-description="Send the press kit, 16:00"/);
    expect(deadlineHtml).not.toMatch(/Send the press kit[^"]*17:00/);
    // An entry that ends at midnight, and a deadline late in a day, stay on their own day: no bar into the next (#1007).
    const midnightHtml = renderToString(() =>
      createComponent(Calendar, {
        date: "2026-10-09T12:00:00+02:00",
        events: [
          { id: "late", title: "Late show", start: "2026-09-30T23:30:00+02:00", end: "2026-10-01T00:00:00+02:00" },
          { id: "due", title: "Hand in", start: "2026-09-30T23:59:00+02:00", end: "2026-09-30T23:59:00+02:00", display: "marker" },
        ],
        view: "month",
        timeZone: "Europe/Berlin",
      }),
    );
    expect(midnightHtml).toContain("Late show");
    expect(midnightHtml).toContain("Hand in");
    expect(midnightHtml).not.toMatch(/--k2b-calendar-span:\s*[2-9]/);
    const describedEventHtml = renderToString(() =>
      createComponent(Calendar, {
        date: "2026-07-15T12:00:00Z",
        events: [
          {
            id: "described",
            title: "Described event",
            description: "A concise plain-text preview.",
            start: "2026-07-15T09:00:00Z",
            end: "2026-07-15T10:30:00Z",
          },
        ],
        view: "day",
        timeZone: "UTC",
      }),
    );
    const smallerDescribedEventHtml = renderToString(() =>
      createComponent(Calendar, {
        date: "2026-07-15T12:00:00Z",
        events: [
          {
            id: "smaller-described",
            title: "Smaller described event",
            description: "This preview needs more room.",
            start: "2026-07-15T09:00:00Z",
            end: "2026-07-15T10:29:00Z",
          },
        ],
        view: "day",
        timeZone: "UTC",
      }),
    );
    expect(describedEventHtml).toContain('<span class="k2b-calendar-event__description">A concise plain-text preview.</span>');
    expect(smallerDescribedEventHtml).not.toContain("k2b-calendar-event__description");
    expect(contentCss).toMatch(/\.k2b-calendar-event__description \{[^}]*display: -webkit-box;[^}]*-webkit-line-clamp: 2;/s);
    expect(contentCss).toMatch(
      /\.k2b-calendar-event\[data-short="true"\] \{[^}]*display: flex;[^}]*align-items: center;[^}]*padding-block: 0;/s,
    );
    expect(contentCss).toMatch(/\.k2b-calendar-event\[data-selected="true"\] \.k2b-calendar-event__title \{[^}]*font-weight: 600;/s);
    // Selection doubles the edge inside, so the entry keeps its size.
    expect(contentCss).toMatch(
      /\.k2b-calendar-event\[data-selected="true"\] \{[^}]*box-shadow: inset 0 0 0 1px var\(--k2b-calendar-edge\);/s,
    );
    expect(contentCss).not.toContain("0 0 0 2px color-mix(in srgb, var(--k2b-calendar-accent");
    // Hover tints an event; it never lifts it with an outer shadow.
    const liftedOnHover = [...contentCss.matchAll(/([^{}]*\.k2b-calendar-event[^{}]*:hover[^{}]*)\{([^}]*)\}/g)]
      .filter(([, , body]) => /box-shadow:(?!\s*(?:none|inset)\b)/.test(body!))
      .map(([, selector]) => selector!.trim());
    expect(liftedOnHover).toEqual([]);
    expect(contentCss).toMatch(/\.k2b-calendar-time-grid__now \{[^}]*border-top: 2px solid var\(--k2b-danger-500\);/s);
    expect(contentCss).toMatch(
      /\.k2b-calendar-time-grid__resize \{[^}]*left: 50%;[^}]*width: 2\.5rem;[^}]*height: 1\.5rem;[^}]*background: transparent;[^}]*transform: translateX\(-50%\);/s,
    );
    expect(contentCss).toMatch(
      /\.k2b-calendar-time-grid__resize-icon \{[^}]*width: 1rem;[^}]*height: 0\.125rem;[^}]*background: currentColor;[^}]*font-size: 0;/s,
    );
    expect(contentCss).toMatch(/\.k2b-calendar-preview--timed \{[^}]*right: 0\.25rem;[^}]*left: 0\.25rem;/s);
    expect(contentCss).toMatch(
      /\.k2b-calendar-month__events > \.k2b-calendar-preview \{[^}]*padding-block: calc\(0\.25rem - 1px\);[^}]*font-size: 0\.6875rem;[^}]*line-height: 1\.15;/s,
    );
    expect(contentCss).toMatch(/\.k2b-calendar-preview__title \{[^}]*font-size: 0\.6875rem;[^}]*font-weight: 600;/s);
    expect(contentCss).toMatch(
      /\.k2b-calendar-preview--timed\[data-short="true"\] \.k2b-calendar-preview__content \{[^}]*bottom: calc\(100% \+ 0\.25rem\);[^}]*display: flex;/s,
    );
    expect(contentCss).toMatch(/\.k2b-calendar-event\[data-fill="true"\] \{[^}]*width: 100%;[^}]*height: 100%;/s);
    expect(contentCss).toMatch(/\.k2b-calendar-year \{[^}]*gap: 0\.5rem;/s);
    expect(contentCss).toMatch(
      /\.k2b-calendar-year__month:nth-child\(-n \+ 3\) \{[^}]*border-start-start-radius: 0;[^}]*border-start-end-radius: 0;/s,
    );
    expect(contentCss).toMatch(
      /\.k2b-calendar-year__month:nth-child\(3n \+ 1\) \{[^}]*border-start-start-radius: 0;[^}]*border-end-start-radius: 0;/s,
    );
    expect(contentCss).toMatch(
      /\.k2b-calendar-year__month:nth-child\(3n\) \{[^}]*border-start-end-radius: 0;[^}]*border-end-end-radius: 0;/s,
    );
  });

  test("adds an application view to the switcher, pages it by day, and renders its body", () => {
    const html = renderToString(() =>
      createComponent(Calendar<"timeline">, {
        date: "2026-07-15T12:00:00Z",
        events: [{ id: "review", title: "Review", start: "2026-07-15T09:00:00Z", end: "2026-07-15T10:00:00Z" }],
        view: "timeline",
        views: ["day", "week", "month"],
        customViews: [{ value: "timeline", label: "Timeline" }],
        timeZone: "UTC",
        getDateHref: (date, view) => `/calendar?view=${view}&date=${date.toISOString().slice(0, 10)}`,
        getViewHref: (view) => `/calendar?view=${view}`,
        children: "Custom body",
      }),
    );

    expect(html).toMatch(/<a [^>]*role="radio" aria-checked="true"[^>]*href="\/calendar\?view=timeline"\s*><span>Timeline<\/span><\/a>/);
    expect(html).toMatch(/<a [^>]*role="radio" aria-checked="false"[^>]*href="\/calendar\?view=month"\s*><span>Month<\/span><\/a>/);
    expect(html).not.toContain("view=year");
    expect(html).toContain("Wednesday, July 15, 2026");
    expect(html).toContain('href="/calendar?view=timeline&amp;date=2026-07-14"');
    expect(html).toContain('href="/calendar?view=timeline&amp;date=2026-07-16"');
    expect(html).toContain('<div class="k2b-calendar-body">Custom body</div>');
    expect(html).not.toContain("k2b-calendar-month");
    expect(html).not.toContain("Review");

    // Never rendered: without custom views, the props keep the built-in view type in the callbacks. Written without
    // JSX: Bun would compile this file's own JSX before registerSsrTestPlugin above runs (test-solid-plugins).
    const builtIn = (view: CalendarView) => view;
    void (() => createComponent(Calendar, { date: "2026-07-15", events: [], onViewChange: (view) => builtIn(view) }));
  });

  test("indexes year-view events once instead of rescanning them for every day", () => {
    const formatDateKey = dates.formatDateKey;
    const mutableDates = dates as { -readonly [Key in keyof typeof dates]: (typeof dates)[Key] };
    let calls = 0;
    mutableDates.formatDateKey = (...args: Parameters<typeof formatDateKey>) => {
      calls += 1;
      return formatDateKey(...args);
    };

    try {
      renderToString(() =>
        createComponent(Calendar, {
          date: "2026-07-15T12:00:00Z",
          view: "year",
          timeZone: "Europe/Berlin",
          events: Array.from({ length: 64 }, (_, index) => ({
            id: String(index),
            title: `Event ${index}`,
            start: "2026-07-15T09:00:00Z",
            end: "2026-07-15T10:00:00Z",
          })),
        }),
      );
    } finally {
      mutableDates.formatDateKey = formatDateKey;
    }

    expect(calls).toBeLessThan(2_000);
  });

  test("keeps code language defaults and custom documentation hooks", () => {
    const code = renderToString(() => createComponent(CodeDisplay, { code: "const answer = 42;", language: "ts" }));
    const docs = renderToString(() => [
      createComponent(DocCode, {
        code: "select 1",
        format: (value) => value.toUpperCase(),
        highlight: (value) => `<mark>${value}</mark>`,
        copy: true,
        copyText: "select 1",
        lineNumbers: true,
      }),
      createComponent(DocConceptGrid, { items: [{ title: "Source", icon: "ti ti-code", text: "Exact contract" }] }),
      createComponent(DocRows, { items: [{ title: "Mode", icon: "ti ti-check", text: "Portable" }] }),
    ]);

    expect(code).toContain("code-display");
    expect(code).toContain("k2b-content-code-display__body");
    expect(code).toContain('role="region"');
    expect(code).toContain('aria-label="ts code"');
    expect(code).toContain('tabindex="0"');
    expect(code).toContain("hl-keyword");
    expect(code).toContain("Copy");
    expect(docs).toContain("<mark>SELECT 1</mark>");
    expect(docs).toContain("Exact contract");
    expect(docs).toContain("Portable");
  });

  test("keeps DataTable callback names, URL sorting, defaults and scroll hooks", () => {
    type PersonRow = { id: string; name: string; count: number };
    const html = renderToString(() =>
      DataTable<PersonRow>({
        rows: [{ id: "one", name: "Ada", count: 3 }],
        columns: [
          { id: "name", header: ({ col }) => `Name (${col.id})`, value: "name", sortable: true },
          { id: "count", header: "Count", value: "count" },
        ],
        sort: { key: "count", direction: "asc" },
        sortHref: (sort) => `?sort=${sort.key}&direction=${sort.direction}`,
        getRowId: (row) => row.id,
        selectedRowId: "one",
        renderCell: ({ col, value, render }) => (col.id === "name" ? String(value).toUpperCase() : render(value)),
        footer: { values: { name: "Total", count: 3 } },
        scrollPreserveKey: "people",
      }),
    );

    expect(html).toContain("Name (name)");
    expect(html).toContain("ADA");
    expect(html).toContain("direction=desc");
    expect(html).toContain('data-scroll-preserve="people"');
    expect(html).toContain('tabindex="0"');
    expect(html).not.toContain('data-scrollbar-enhanced="true"');
    expect(html).toContain('data-selected="true"');
    expect(html).toContain('data-has-footer="true"');
    expect(html).toContain("Total");
  });

  test("names calendar event times in the inherited locale", () => {
    const events: CalendarEvent[] = [
      { id: "shift", title: "Frühschicht", start: "2026-07-15T09:30:00Z", end: "2026-07-15T13:30:00Z" },
      { id: "fest", title: "Sommerfest", start: "2026-07-15T00:00:00Z", end: "2026-07-16T00:00:00Z", allDay: true },
    ];
    const render = (onEventActivate?: (event: CalendarEvent) => void) =>
      renderToString(() =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(Calendar, { date: "2026-07-15T12:00:00Z", events, view: "week", timeZone: "UTC", onEventActivate });
          },
        }),
      );

    for (const html of [render(), render(() => undefined)]) {
      expect(html).toContain('aria-description="Frühschicht, 09:30 bis 13:30"');
      expect(html).toContain('aria-description="Sommerfest"');
      expect(html).not.toContain(" to ");
    }

    // State that custom content shows only visually follows the title and time.
    const detailed = renderToString(() =>
      createComponent(Calendar, {
        date: "2026-07-15T12:00:00Z",
        events: [
          { ...events[0]!, accessibleDetail: "Urgent" },
          { ...events[1]!, accessibleDetail: "Deadline, High" },
        ],
        view: "week",
        timeZone: "UTC",
        renderEvent: (event) => event.title,
      }),
    );
    expect(detailed).toContain('aria-description="Frühschicht, 09:30 to 13:30, Urgent"');
    expect(detailed).toContain('aria-description="Sommerfest, Deadline, High"');
  });

  test("renders the day and week views with dayHours on the server, in English and German", () => {
    // Friday, 9 October 2026, 10:48 in Berlin.
    setSystemTime(new Date("2026-10-09T08:48:00Z"));
    try {
      const events: CalendarEvent[] = [
        { id: "call", title: "Supplier call", start: "2026-10-09T10:30:00+02:00", end: "2026-10-09T11:15:00+02:00" },
        { id: "planning", title: "Route planning", start: "2026-10-09T12:30:00+02:00", end: "2026-10-09T14:00:00+02:00" },
        { id: "invoices", title: "Check invoices", start: "2026-10-09T16:00:00+02:00", display: "marker", checked: false },
        { id: "shift", title: "Night shift", start: "2026-10-12T23:00:00+02:00", end: "2026-10-13T01:30:00+02:00" },
        { id: "fair", title: "Trade fair", start: "2026-10-08", end: "2026-10-14", allDay: true },
      ];
      const render = (locale: "en" | "de", view: "day" | "week", only = events.map((event) => event.id)) =>
        renderToString(() =>
          createComponent(LocaleProvider, {
            locale,
            get children() {
              return createComponent(Calendar, {
                date: "2026-10-09",
                view,
                events: events.filter((event) => only.includes(event.id)),
                timeZone: "Europe/Berlin",
                dayHours: [6, 22],
                range: { from: "2026-10-05", to: "2026-10-19" },
                onEventCheck: () => undefined,
                onSlotActivate: () => undefined,
                onCommandsChange: () => undefined,
              });
            },
          }),
        );

      const dayDe = render("de", "day");
      // The header names the month of the shown day; the day itself stands once, in its own head.
      expect(dayDe).toContain("Oktober 2026");
      expect(dayDe).not.toContain("Fr, 9. Okt 2026");
      expect(dayDe).toContain("Heute");
      expect(dayDe).toContain("Freitag, 9. Oktober");
      // The day starts at six; its night folds.
      expect(dayDe.indexOf(">06:00<")).toBeLessThan(dayDe.indexOf(">07:00<"));
      expect(dayDe).toContain("Nacht · 22–06");
      // The running event says what is left; free time is labelled; the deadline has its box.
      expect(dayDe).toContain("noch 27 Min");
      expect(dayDe).toContain("1 Std. 15 frei");
      expect(dayDe).toContain('aria-label="Erledigt: Check invoices"');
      expect(dayDe).toContain("3 Termine · 1 To-do");
      // The weekend holds nothing and folds into one row; Monday's night with the shift opens.
      expect(dayDe).toContain("Nichts geplant");
      expect(dayDe).toContain("Nacht · Mo 12. → Di 13.");
      // The shift ends on Tuesday at 01:30. Without the fair Tuesday is empty, and its line speaks of its own hours.
      expect(render("de", "day", ["shift"])).toContain("Ab 06:00 nichts geplant");
      expect(render("en", "day", ["shift"])).toContain("Nothing planned from 06:00");
      // The server starts at the shown day, so the page never flashes the days before it.
      expect(dayDe).not.toContain("Donnerstag, 8. Oktober");

      const dayEn = render("en", "day");
      expect(dayEn).toContain("October 2026");
      expect(dayEn).toContain("27 min left");
      expect(dayEn).toContain("1 hr 15 min free");
      expect(dayEn).toContain("Nothing planned");
      expect(dayEn).toContain("Night · 22–06");
      expect(dayEn).toContain('aria-label="Done: Check invoices"');
      expect(dayEn).toContain('aria-label="Keyboard shortcuts"');

      const weekDe = render("de", "week");
      expect(weekDe).toContain("5.–11. Okt 2026");
      expect(weekDe).toContain("KW 41");
      expect(weekDe).toContain("ganztägig");
      // The fair began before the week and goes on after it: one bar with torn ends.
      expect(weekDe).toContain('data-continues-after="true"');
      expect(weekDe).toContain('aria-label="Nächte ausklappen, 22–06 Uhr"');
      expect(weekDe).toContain('aria-label="Tastenkürzel"');
      const weekEn = render("en", "week");
      expect(weekEn).toContain("Oct 5 – 11, 2026");
      expect(weekEn).toContain("W 41");
      expect(weekEn).toContain("all day");
    } finally {
      setSystemTime();
    }
  });

  test("renders default boolean and date cells with the inherited locale", () => {
    const date = new Date("2026-01-02T03:04:05Z");
    const html = renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de-CH",
        get children() {
          return DataTable({
            rows: [{ enabled: true, archived: false, date }],
            columns: [
              { id: "enabled", header: "Enabled", value: "enabled" },
              { id: "archived", header: "Archived", value: "archived" },
              { id: "date", header: "Date", value: "date" },
            ],
          });
        },
      }),
    );

    expect(html).toContain(">Ja<");
    expect(html).toContain(">Nein<");
    expect(html).toContain(date.toLocaleString("de-CH"));
  });

  test("keeps table hover subtle without weakening the selected row", () => {
    expect(uiCss).toMatch(/\.k2b-data-table td\[data-highlighted="true"\] \{[^}]*var\(--k2b-text\) 3%, transparent/s);
    expect(uiCss).toMatch(
      /\.k2b-data-table__head-row > th\[data-highlighted="true"\] \{[^}]*var\(--k2b-text\) 6%, var\(--k2b-surface-muted\)/s,
    );
    expect(uiCss).toMatch(
      /\.k2b-data-table__row\[data-hover="true"\]:not\(\[data-selected="true"\]\):hover \{[^}]*var\(--k2b-hover\) 50%, transparent/s,
    );
    expect(uiCss).toMatch(
      /\.k2b-data-table__row\[data-selected="true"\] \{[^}]*background: color-mix\(in srgb, var\(--k2b-app-workspace-active\) 16%, var\(--k2b-surface-beneath, var\(--k2b-surface\)\)\)/s,
    );
    expect(uiCss).toMatch(/\.k2b-data-table__row\[data-selected="true"\] > td\[data-highlighted="true"\] \{[^}]*background: transparent/s);
  });

  test("draws the DataTable overlay scrollbar like the shared scrollbar", () => {
    expect(uiCss).toMatch(/\.k2b-data-table__scrollbar\[data-axis="y"\] \{[^}]*width: 0\.5rem/s);
    expect(uiCss).toMatch(/\.k2b-data-table__scrollbar\[data-axis="x"\] \{[^}]*height: 0\.5rem/s);
    expect(uiCss).toMatch(
      /\.k2b-data-table__scrollbar > span \{[^}]*border: 0\.125rem solid transparent[^}]*background: var\(--k2b-scrollbar-thumb\);/s,
    );
    expect(uiCss).toMatch(
      /\.k2b-data-table__scrollbar:hover > span \{[^}]*border-width: 0\.0625rem;[^}]*background: var\(--k2b-scrollbar-thumb-hover\)[^}]*background-clip: padding-box/s,
    );
  });

  test("keeps the load-more edge one row of the same height in every state, gone once the list is complete", () => {
    expect(uiCss).toMatch(/\.k2b-load-more \{[^}]*min-height: 2\.75rem/s);
    expect(uiCss).toMatch(/\.k2b-load-more\[data-state="done"\] \{[^}]*min-height: 0;[^}]*padding: 0;/s);
    // The reach strip reaches into the list ahead of the edge without adding scroll space or taking clicks.
    expect(uiCss).toMatch(
      /\.k2b-load-more__reach \{[^}]*position: absolute;[^}]*bottom: 0;[^}]*height: calc\(100% \+ var\(--k2b-load-more-reach\)\);[^}]*pointer-events: none;/s,
    );
  });

  test("keeps the load-more edge in view while a wide table is scrolled sideways", () => {
    // The page-level observer only sees the end of a growing table when the edge is not clipped horizontally.
    expect(uiCss).toMatch(/\.k2b-load-more \{[^}]*position: sticky;[^}]*left: 0;/s);
  });

  test("composes a labelled professional DataTable panel without component-valued props", () => {
    type Row = { id: string; name: string };
    const html = renderToString(() =>
      createComponent(DataTable.Panel, {
        get children() {
          return [
            createComponent(DataTable.Header, { title: "Orders", subtitle: "1 of 1 rows", children: "Settings" }),
            createComponent(DataTable.Controls, { children: "Search orders" }),
            DataTable<Row>({
              rows: [{ id: "one", name: "Ada" }],
              columns: [{ id: "name", header: "Name", value: "name" }],
              getRowId: (row) => row.id,
            }),
            createComponent(DataTable.Footer, { children: "Page 1 of 1" }),
          ];
        },
      }),
    );

    const headingId = html.match(/id="(k2b-data-table-[^"]+-heading)"/)?.[1];
    expect(headingId).toBeTruthy();
    expect(html).toContain(`aria-labelledby="${headingId}"`);
    expect(html).not.toContain('aria-label="Data table"');
    expect(html).toContain('class="k2b-paper k2b-data-panel');
    expect(html).toContain("k2b-data-panel__controls");
    expect(html).toContain("Settings");
    expect(html).toContain("Page 1 of 1");
  });

  test("lets standalone DataTable regions override their accessible name", () => {
    const html = renderToString(() =>
      DataTable({
        ariaLabel: "Project orders",
        rows: [{ id: "one" }],
        columns: [{ id: "id", header: "ID", value: "id" }],
      }),
    );

    expect(html).toContain('aria-label="Project orders"');
  });

  test("lets callers choose table surface independently from geometry classes", () => {
    const paper = renderToString(() =>
      DataTable({
        surface: "paper",
        class: "overflow-x-auto",
        scrollClass: "k2b-detail-trail",
        rows: [{ id: "one" }],
        columns: [{ id: "id", header: "ID", value: "id" }],
      }),
    );
    const plain = renderToString(() =>
      DataTable({
        surface: "plain",
        rows: [{ id: "one" }],
        columns: [{ id: "id", header: "ID", value: "id" }],
      }),
    );

    expect(paper).toContain('data-surface="paper"');
    expect(paper).toContain('class="k2b-paper k2b-table-shell overflow-x-auto');
    expect(paper).toContain('class="k2b-table-wrap k2b-detail-trail"');
    expect(plain).toContain('class="k2b-table-wrap"');
    expect(paper).toContain("overflow-x-auto");
    expect(plain).toContain('data-surface="plain"');
    expect(plain).not.toContain("k2b-paper");
  });

  test("keeps SSR navigation and observability content defaults", () => {
    const pagination = renderToString(() => createComponent(Pagination, { currentPage: 5, totalPages: 10, baseUrl: "/items?page=" }));
    const range = renderToString(() =>
      createComponent(RangePicker, {
        value: "24h",
        options: [
          { value: "1h", href: "?window=1h" },
          { value: "24h", href: "?window=24h" },
        ],
      }),
    );
    const logs = renderToString(() =>
      createComponent(LogEntriesTable, {
        entries: [
          {
            id: 1,
            level: "error",
            source: "worker",
            message: "Failed",
            metadata: null,
            createdAt: "2026-01-01T12:00:00Z",
          },
        ],
      }),
    );

    expect(pagination).toContain('href="/items?page=4"');
    expect(pagination).toContain('rel="next"');
    expect(range).toContain('aria-current="true"');
    expect(logs).toContain("ti-alert-circle");
    expect(logs).toContain("worker");
  });

  test("renders unknown log levels without mislabelling them as debug", () => {
    const html = renderToString(() =>
      createComponent(LogEntriesTable, {
        entries: [{ id: 1, level: "notice", source: "worker", message: "Observed", metadata: null, createdAt: "2026-01-01T12:00:00Z" }],
      }),
    );

    expect(html).toContain('data-level="neutral"');
    expect(html).toContain("notice");
    expect(html).not.toContain("ti-bug");
    expect(html).toContain('aria-hidden="true"');
  });

  test("keeps pagination work bounded for very large result sets", () => {
    const html = renderToString(() =>
      createComponent(Pagination, {
        currentPage: 500_000_000,
        totalPages: 1_000_000_000,
        baseUrl: "/items?page=",
      }),
    );

    expect(html.match(/<a /g)?.length).toBeLessThanOrEqual(6);
    expect(html).toContain("500000000");
    expect(html).toContain("1000000000");
  });

  test("normalizes invalid pagination bounds", () => {
    const html = renderToString(() => createComponent(Pagination, { currentPage: -4, totalPages: 3, baseUrl: "/items?page=" }));

    expect(html).toContain("Page 1 of 3");
    expect(html).not.toContain("page=0");
  });

  test("keeps date-only calendar values in the configured local day and noninteractive events neutral", () => {
    const html = renderToString(() =>
      createComponent(Calendar, {
        date: "2026-07-15",
        selectedDate: "2026-07-15",
        view: "day",
        timeZone: "America/Los_Angeles",
        events: [{ id: "planning", title: "All-day planning", start: "2026-07-15", end: "2026-07-16", allDay: true }],
      }),
    );

    expect(html).toContain("All-day planning");
    const event = html.match(/<div class="k2b-calendar-event"[^>]*>/)?.[0] ?? "";
    expect(event).not.toContain('role="button"');
    expect(event).not.toContain("tabindex");
  });

  test("keeps trusted Markdown, structured data and PDF interaction shells", () => {
    const compactMarkdown = renderToString(() =>
      createComponent(MarkdownView, { trustedHtml: "<h2>Result</h2>", headingScale: "compact" }),
    );
    const normalMarkdown = renderToString(() => createComponent(MarkdownView, { trustedHtml: "<h2>Result</h2>", headingScale: "normal" }));
    const largeMarkdown = renderToString(() => createComponent(MarkdownView, { trustedHtml: "<h2>Result</h2>", headingScale: "large" }));
    const data = renderToString(() => createComponent(StructuredDataPreview, { data: { ok: true }, defaultMode: "raw", copy: true }));
    const pdf = renderToString(() =>
      createComponent(PdfViewer, { request: async () => new Blob([], { type: "application/pdf" }), title: "Report" }),
    );

    expect(compactMarkdown).toContain("k2b-content-markdown");
    expect(compactMarkdown).toContain('data-heading-scale="compact"');
    expect(normalMarkdown).not.toContain("data-heading-scale");
    expect(largeMarkdown).toContain('data-heading-scale="large"');
    expect(compactMarkdown).toContain("<h2>Result</h2>");
    expect(contentCss).toMatch(/\.k2b-content-markdown \{[^}]*white-space: normal/s);
    expect(contentCss).toContain('.k2b-content-markdown[data-heading-scale="compact"] h1');
    expect(contentCss).toContain('.k2b-content-markdown[data-heading-scale="large"] h1');
    expect(contentCss).toMatch(/\.k2b-content-markdown :is\(h1, h2, h3, h4, h5, h6\) \{[^}]*margin: 1rem 0 0\.5em/s);
    expect(contentCss).toMatch(/data-heading-scale="compact"[^}]*margin: 0\.75rem 0 0\.4em/s);
    expect(contentCss).toMatch(/> :first-child \{[^}]*margin-block-start: 0/s);
    expect(contentCss).toMatch(/> :last-child \{[^}]*margin-block-end: 0/s);
    expect(contentCss.indexOf("margin-block-start: 0")).toBeGreaterThan(contentCss.indexOf("margin-block: 1.1428571em"));
    expect(contentCss).not.toMatch(/data-heading-scale="compact"[^}]*text-decoration:\s*underline/s);
    expect(data).toContain("View formatted");
    expect(data).toContain("k2b-content-structured-data__action");
    // An on-demand viewer waits for the person: one action in its empty state, no frame or toolbar of its own.
    expect(pdf).toMatch(/class="k2b-pdf-viewer [^"]*"[^>]*data-state="idle"/);
    expect(pdf).toContain("Preview PDF");
    expect(pdf).not.toContain("Open in new tab");
  });

  test("renders an automatic PDF viewer as loading before hydration, and a disabled one as waiting", () => {
    const request = async () => new Blob([], { type: "application/pdf" });
    const auto = renderToString(() => createComponent(PdfViewer, { request, autoLoad: true, open: "/files/report.pdf", title: "Report" }));
    const address = renderToString(() => createComponent(PdfViewer, { data: "/files/report.pdf", title: "Report" }));
    const disabled = renderToString(() => createComponent(PdfViewer, { request, autoLoad: true, disabled: true, title: "Report" }));

    // Nothing has failed before hydration: no retry action and no invitation to render, only the loading placeholder.
    for (const html of [auto, address]) {
      expect(html).toMatch(
        /<div [^>]*class="k2b-placeholder k2b-pdf-viewer__placeholder[^"]*"[^>]*data-state="loading"[^>]*role="status"[^>]*>.*Loading\.\.\.<\/p><\/div>/,
      );
      expect(html).not.toContain("Retry");
      expect(html).not.toContain("Render a PDF preview");
    }
    // A disabled automatic viewer never starts, so it keeps its idle state in the same placeholder, without an action.
    expect(disabled).not.toContain("Loading...");
    expect(disabled).toMatch(/class="k2b-placeholder k2b-pdf-viewer__placeholder[^"]*"[^>]*data-state="empty"/);
    expect(disabled).toContain("Render a PDF preview");
    expect(disabled).not.toContain("<button");
  });

  test("keeps DataTable density, alignment, sticky and footer geometry hooks", () => {
    type Row = { id: string; label: string; total: number };
    const html = renderToString(() =>
      DataTable<Row>({
        rows: [{ id: "one", label: "Ada", total: 3 }],
        columns: [
          { id: "label", header: "Label", subtitle: "who", value: "label" },
          { id: "total", header: "Total", value: "total" },
          { id: "mid", header: "Mid", value: "label", align: "center" },
        ],
        density: "compact",
        verticalAlign: "top",
        fillHeight: true,
        footer: { values: { total: 3 } },
        onLoadMore: () => {},
      }),
    );

    expect(html).toContain('data-density="compact"');
    expect(html).toContain('class="k2b-data-table" data-fill="true"');
    expect(html).toContain('data-sticky="true"');
    expect(html).toContain("k2b-data-table__head-row");
    expect(html).toContain("k2b-data-table__foot-row");
    expect(html).toContain("k2b-data-table__footer-cell");
    expect(html).toContain("k2b-data-table__header-subtitle");
    expect(html).toContain('data-align="right"');
    expect(html).toContain('data-align="center"');
    expect(html).toContain('data-valign="top"');
    expect(html).toContain("k2b-data-table__fill");
    expect(html).toContain('class="k2b-load-more"');
    expect(html).toContain("k2b-data-table__cell-text");
    expect(html).toContain('scope="col"');
    expect(html.indexOf("<tbody")).toBeLessThan(html.indexOf("<tfoot"));
  });

  test("keeps numeric and date values intact with explicit wrapping overrides, including footers", () => {
    const html = renderToString(() =>
      DataTable({
        rows: [
          { amount: null, date: null, code: null, count: null },
          { amount: 12400, date: new Date("2026-11-14T12:00:00Z"), code: "ABC-123", count: 3n },
        ],
        columns: [
          { id: "amount", header: "Amount", value: "amount" },
          { id: "date", header: "Date", value: "date", align: "center" },
          { id: "text", header: "Text", value: "code" },
          { id: "code", header: "Code", value: "code", nowrap: true },
          { id: "wrapped", header: "Wrapped", value: "amount", nowrap: false },
          { id: "count", header: "Count", value: "count" },
        ],
        footer: { values: { amount: 12400, code: "ABC-123" } },
      }),
    );
    const cells = (section: string) => [
      ...html
        .split(`<${section}`)[1]!
        .split(`</${section}>`)[0]!
        .matchAll(/<td\b[^>]*>/g),
    ];
    const expected = [true, true, false, true, false, true];
    cells("tbody").forEach((cell, index) => expect(cell[0].includes('data-nowrap="true"')).toBe(expected[index % expected.length]!));
    cells("tfoot").forEach((cell, index) => expect(cell[0].includes('data-nowrap="true"')).toBe(expected[index]!));
    expect(cells("tbody")).toHaveLength(12);
    expect(cells("tfoot")).toHaveLength(6);
    expect(html.match(/<th\b[^>]*data-nowrap/g)).toBeNull();
  });

  test("infers each DataTable column alignment once per row set", () => {
    const rows = Array.from({ length: 100 }, (_, index) => ({ value: index + 1 }));
    let reads = 0;
    const tableProps: DataTableProps<(typeof rows)[number]> = {
      rows,
      get columns() {
        return [
          {
            id: "value",
            header: "Value",
            value: (row: (typeof rows)[number]) => {
              reads += 1;
              return row.value;
            },
          },
        ];
      },
    };
    const html = renderToString(() => DataTable(tableProps));

    // One read determines the alignment; one read per row renders the cells.
    expect(reads).toBe(rows.length + 1);
    expect(html).toContain('data-align="right"');
  });

  test("keeps the DataTable base geometry when callers add table classes", () => {
    const html = renderToString(() =>
      DataTable({
        rows: [{ id: "one" }],
        columns: [{ id: "id", header: "ID", value: "id" }],
        tableClass: "min-w-[72rem] text-sm",
      }),
    );

    expect(html).toContain('class="k2b-data-table min-w-[72rem] text-sm"');
  });

  test("keeps observability presentation hooks off Cloud-era utility names", () => {
    const pagination = renderToString(() => createComponent(Pagination, { currentPage: 5, totalPages: 20, baseUrl: "/items?page=" }));
    const range = renderToString(() =>
      createComponent(RangePicker, {
        value: "24h",
        label: "Window",
        options: [
          { value: "1h", href: "?window=1h" },
          { value: "24h", href: "?window=24h" },
        ],
      }),
    );
    const logs = renderToString(() =>
      createComponent(LogEntriesTable, {
        entries: [{ id: 1, level: "warn", source: "worker", message: "Slow", metadata: null, createdAt: "2026-01-01T12:00:00Z" }],
      }),
    );

    // Screen-reader summary must stay visually hidden, and the far pages must
    // stay collapsible below the `sm` breakpoint like Cloud.
    expect(pagination).toContain("k2b-sr-only");
    expect(pagination).toContain("k2b-pagination__pages");
    expect(pagination).toContain("k2b-pagination__ellipsis");
    expect(pagination).toContain("k2b-pagination__page--wide-only");
    expect(pagination).toContain("k2b-pagination__page is-current");
    expect(pagination).not.toContain('class="sr-only"');
    expect(pagination).not.toContain("pagination-item");

    expect(range).toContain("k2b-range-picker__caption");
    expect(range).toContain('data-selected="true"');
    expect(range).not.toContain("btn-input");

    expect(logs).toContain('data-level="warn"');
    expect(logs).toContain("k2b-log-table__source");
    expect(logs).toContain("k2b-log-table__time");
    expect(logs).not.toContain("text-amber-500");
  });

  test("styles every class the content group renders", async () => {
    const owned = [
      "Calendar.tsx",
      "CalendarDayView.tsx",
      "CalendarWeekView.tsx",
      "calendar-dialogs.tsx",
      "calendar-shared.tsx",
      "calendar-time-view.tsx",
      "Chart.tsx",
      "DataTable.tsx",
      "LogEntriesTable.tsx",
      "Pagination.tsx",
      "RangePicker.tsx",
    ];
    const packageRoot = resolve(import.meta.dir, "../..");
    const css = await Bun.file(resolve(packageRoot, "dist/styles.css")).text();
    const defined = new Set<string>();
    for (const match of css.matchAll(/\.((?:[A-Za-z0-9_-]|\\.)+)/g)) defined.add(match[1]!.replace(/\\/g, ""));

    const unstyled: string[] = [];
    for (const file of owned) {
      // Comments carry documentation examples, not rendered markup.
      const source = (await Bun.file(resolve(import.meta.dir, file)).text()).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      for (const match of source.matchAll(/class(?:Name)?\s*[:=]\s*\{?\s*[`"']([^`"']*)[`"']/g)) {
        // A template fragment is not a rendered class. Check complete dynamic
        // Chart classes below instead of treating their prefix as a CSS token.
        const literal = match[1]!.replace(/\S*\$\{[^}]*\}\S*/g, " ");
        for (const token of literal.split(/\s+/)) {
          // `ti*` icon classes ship in the optional Tabler preset, not here.
          if (!token || token.startsWith("ti-") || token === "ti") continue;
          if (!/^[A-Za-z][\w-]*$/.test(token)) continue;
          if (!defined.has(token)) unstyled.push(`${file}: ${token}`);
        }
      }
    }

    // Nine series exercise all eight palette classes and wrap back to zero.
    // This checks real SSR output; no dynamic-class prefix is allowlisted.
    const chart = renderToString(() =>
      createComponent(Chart, {
        kind: "line",
        legend: true,
        legendPlacement: "top-start",
        series: Array.from({ length: 9 }, (_, index) => ({ label: `Series ${index + 1}`, data: [{ x: 1, y: index }] })),
      }),
    );
    const markers = [...chart.matchAll(/<rect[^>]*class="(stdlib-chart-series-\d+)"/g)].map((match) => match[1]!);
    expect(markers).toEqual(Array.from({ length: 9 }, (_, index) => `stdlib-chart-series-${index % 8}`));
    for (const token of markers) if (!defined.has(token)) unstyled.push(`Chart rendered: ${token}`);
    // DataTable appends a caller class through a nested template; source scanning
    // cannot infer the complete token, so retain its real viewport contract too.
    for (const scrollClass of [undefined, "caller-scroll"]) {
      const table = renderToString(() =>
        DataTable<{ id: string }>({
          rows: [{ id: "one" }],
          columns: [{ id: "id", header: "ID", value: "id" }],
          scrollClass,
        }),
      );
      const viewportClass = table.match(/class="(k2b-table-wrap[^"]*)"/)?.[1];
      expect(viewportClass).toBe(`k2b-table-wrap${scrollClass ? ` ${scrollClass}` : ""}`);
      for (const token of viewportClass!.split(/\s+/)) {
        if (token !== scrollClass && !defined.has(token)) unstyled.push(`DataTable rendered: ${token}`);
      }
    }
    expect(unstyled).toEqual([]);
  });

  test("keeps path-first files and preview helpers", () => {
    const tree = renderToString(() =>
      createComponent(FileTree, {
        entries: [
          { path: "/src/app.ts", size: 4 },
          { path: "/README.md", size: 10 },
        ],
        selectedPath: "/README.md",
        actions: { download: () => {} },
      }),
    );
    expect(tree).toContain('role="tree"');
    expect(tree).toContain("README.md");
    expect(tree).toContain("k2b-content-file-tree__row");
    expect(tree).toContain("k2b-content-file-tree__select");
    expect(tree).toContain("<button");
    expect(tree).toContain("Actions for README.md");
    expect(getFileViewPreviewKind({ path: "report.json" })).toBe("json");
  });
});
