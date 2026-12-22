import { describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { dates } from "@k2b/stdlib";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-date-locale-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Calendar, DatePicker, DateRangePicker, DateTimePicker, LocaleProvider } = await import("../index");
// The month panel loads apart from the field and the server never asks for it; these tests read its weekdays.
await (await import("../inputs/DatePicker")).preloadDatePickerPanel();

const provided = (locale: string, child: () => JSX.Element): JSX.Element =>
  createComponent(LocaleProvider, {
    locale,
    get children() {
      return child();
    },
  });

describe("date surfaces inherit the render locale", () => {
  test("DatePicker uses the provider locale for its text, status line and weekdays", () => {
    const typed = renderToString(() => provided("de", () => createComponent(DatePicker, { label: "Datum", value: "2026-07-27" })));
    // A typed field shows the numeric date, the pattern and the weekday in the inherited locale.
    expect(typed).toContain('value="27.07.2026"');
    expect(typed).toContain('placeholder="TT.MM.JJJJ"');
    expect(typed).toMatch(/class="k2b-date-status"[^>]*>Montag, /);
    expect(typed).toContain('aria-label="Kalender öffnen"');

    const html = renderToString(() =>
      provided("de", () => createComponent(DatePicker, { label: "Datum", value: "2026-07-27", appearance: "plain" })),
    );
    const expected = dates.formatDate("2026-07-27T12:00", { locale: "de", weekStartsOn: 1 });
    const english = dates.formatDate("2026-07-27T12:00", { locale: "en", weekStartsOn: 1 });
    expect(expected).not.toBe(english);
    expect(html).toContain(expected);
    expect(html).not.toContain(english);
    // Weekday header row follows the same inherited locale and week start, and so do its weekend columns.
    const weekdays = dates.weekdays({ locale: "de", weekStartsOn: 1 });
    for (const [index, day] of weekdays.entries()) {
      expect(html).toContain(index >= 5 ? `<span data-weekend="true">${day}</span>` : `<span>${day}</span>`);
    }
  });

  test("an explicit dateConfig.locale wins over the provider", () => {
    const typed = renderToString(() =>
      provided("de", () => createComponent(DatePicker, { label: "Datum", value: "2026-07-27", dateConfig: { locale: "en" } })),
    );
    expect(typed).toContain('value="07/27/2026"');
    expect(typed).toMatch(/class="k2b-date-status"[^>]*>Monday, /);
    const html = renderToString(() =>
      provided("de", () =>
        createComponent(DatePicker, { label: "Datum", value: "2026-07-27", dateConfig: { locale: "en" }, appearance: "plain" }),
      ),
    );
    expect(html).toContain(dates.formatDate("2026-07-27T12:00", { locale: "en", weekStartsOn: 1 }));
  });

  test("keeps the fallback locale without a provider", () => {
    const typed = renderToString(() => createComponent(DatePicker, { label: "Date", value: "2026-07-27" }));
    expect(typed).toContain('value="07/27/2026"');
    expect(typed).toContain('placeholder="MM/DD/YYYY"');
    const html = renderToString(() => createComponent(DatePicker, { label: "Date", value: "2026-07-27", appearance: "plain" }));
    expect(html).toContain(dates.formatDate("2026-07-27T12:00", { locale: "en", weekStartsOn: 1 }));
  });

  test("DateTimePicker combines inherited locale with an explicit timezone", () => {
    const value = "2026-07-27T12:30:00.000Z";
    const dateConfig = { timeZone: "America/New_York" };
    const html = renderToString(() => provided("de", () => createComponent(DateTimePicker, { label: "Zeitpunkt", value, dateConfig })));
    const expected = dates.formatDateTime(value, { locale: "de", timeZone: "America/New_York", weekStartsOn: 1 });
    expect(html).toContain(expected);
    expect(html).toContain("America/New_York");
  });

  test("DateRangePicker formats its timed duration in the inherited locale", () => {
    const start = "2026-07-27T09:00:00.000Z";
    const end = "2026-07-27T10:00:00.000Z";
    const html = renderToString(() =>
      provided("de", () =>
        createComponent(DateRangePicker, {
          label: "Zeitraum",
          value: { start, end },
          withTime: true,
          dateConfig: { timeZone: "UTC" },
        }),
      ),
    );
    expect(html).toContain(dates.formatDuration(start, end, { locale: "de", timeZone: "UTC" }));
    expect(html).not.toContain(dates.formatDuration(start, end, { locale: "en", timeZone: "UTC" }));
  });

  test("Calendar inherits the provider locale and preserves explicit overrides", () => {
    const date = new Date("2026-07-28T12:00:00Z");
    const inherited = renderToString(() =>
      provided("de", () => createComponent(Calendar, { date, events: [], view: "month" as const, timeZone: "UTC" })),
    );
    const german = dates.formatMonthYear(date, { locale: "de", timeZone: "UTC" });
    const english = dates.formatMonthYear(date, { locale: "en", timeZone: "UTC" });
    expect(german).not.toBe(english);
    expect(inherited).toContain(german);

    const overridden = renderToString(() =>
      provided("de", () =>
        createComponent(Calendar, {
          date,
          events: [],
          view: "month" as const,
          timeZone: "UTC",
          dateConfig: { locale: "en" },
        }),
      ),
    );
    expect(overridden).toContain(english);
  });

  test("Calendar assigns days, numbers and labels to the local month across midnight", () => {
    const date = new Date("2026-03-31T23:30:00Z");
    setSystemTime(new Date("2026-03-15T12:00:00Z"));
    try {
      const html = renderToString(() =>
        provided("de", () => createComponent(Calendar, { date, events: [], view: "month" as const, timeZone: "Europe/Berlin" })),
      );
      expect(html).toMatch(/aria-description="Dienstag, 31\. März 2026"[^>]*data-calendar-day-key="2026-03-31"[^>]*data-outside="true"/);
      expect(html).toMatch(/aria-description="Mittwoch, 1\. April 2026"[^>]*data-calendar-day-key="2026-04-01">/);
      expect(html).toContain('<span class="k2b-calendar-month__day-number">1</span>');
    } finally {
      setSystemTime();
    }
  });
});
