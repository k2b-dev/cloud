import { describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { defaultSelection, parseCloudCalendarRoute, viewWindow } from "./calendar-model";
import { snapshotItem } from "./calendar-snapshot";
import { answerFor, NOW, SOURCES, TIME_ZONE, TODAY } from "./cloud-calendar.browser-data";

const root = mkdtempSync(join(tmpdir(), "spaces-cloud-calendar-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: CloudCalendarFixture } = await import("./cloud-calendar.browser-fixture");

const sidebar = {
  spaces: [{ id: "TeamLg", name: "Planning", color: "#6366f1", openItemCount: 9 }],
  pinnedSpaceIds: [],
  recentSpaceIds: [],
  unlistedSpaceCount: 0,
  myWorkCount: 5,
};
const render = (href: string, options: { locale?: "en" | "de"; catalog?: boolean; pending?: string[] } = {}) => {
  setSystemTime(NOW);
  try {
    const locale = options.locale ?? "de";
    const dateConfig = { locale, timeZone: TIME_ZONE, weekStartsOn: 1 as const };
    const route = parseCloudCalendarRoute(new URL(href, "http://spaces.local"), dateConfig);
    const range = viewWindow(route, TODAY, dateConfig);
    const sources = options.catalog === false ? null : SOURCES;
    const answer = answerFor(range, route.selection ?? defaultSelection(SOURCES));
    const pending = new Set(options.pending ?? []);
    return renderToString(() =>
      createComponent(CloudCalendarFixture, {
        locale,
        sidebar,
        route,
        sources,
        range,
        snapshot: answer.items.filter((item) => !pending.has(item.appId)).map(snapshotItem),
        reads: answer.sources.map((read) => (pending.has(read.appId) ? { ...read, state: "pending" as const } : read)),
        now: NOW.toISOString(),
        canCreateSpace: true,
        dateConfig,
      }),
    );
  } finally {
    setSystemTime();
  }
};

describe("calendar of all Spaces on the server", () => {
  test("the first picture names the view, the calendars, and Calendar in the sidebar", () => {
    const html = render("/app/spaces/calendar?view=week&date=2026-10-27");
    expect(html).toContain('aria-label="Kalender wählen: 9 Kalender gewählt"');
    // Neither a row above the calendar nor a sentence of its own.
    expect(html).not.toMatch(/StatusRow|Nächster um|Heute nichts mehr/);
    expect(html).toContain("Forklift inspection");
    expect(html).toMatch(/<h2[^>]*>[\s\S]*?26\. Oktober/);
    expect(html).toMatch(/aria-current="page"[^>]*>[\s\S]*?Kalender/);
    expect(html).not.toContain("Early shift");
  });

  test("the filter carries its mark only for another choice than the default", () => {
    const marked = (href: string) => render(href).includes("k2-fbar-active");
    expect(marked("/app/spaces/calendar?view=week&date=2026-10-27")).toBe(false);
    expect(marked("/app/spaces/calendar?view=week&date=2026-10-27&cal=spaces:Werks1")).toBe(true);
    // The default calendars in another order are the default.
    const same = defaultSelection(SOURCES)
      .toReversed()
      .map((key) => `cal=${encodeURIComponent(key)}`);
    expect(marked(`/app/spaces/calendar?view=week&date=2026-10-27&${same.join("&")}`)).toBe(false);
  });

  test("the choice says how many calendars it holds, also one and none", () => {
    const name = (locale: "en" | "de", choice: string) =>
      render(`/app/spaces/calendar?view=week&date=2026-10-27&${choice}`, { locale }).match(
        /aria-label="((?:Choose|Kalender w)[^"]*)"/,
      )?.[1];
    expect([name("en", "cal="), name("en", "cal=spaces:Werks1"), name("en", "")]).toEqual([
      "Choose calendars: no calendar chosen",
      "Choose calendars: 1 calendar chosen",
      "Choose calendars: 9 calendars chosen",
    ]);
    expect([name("de", "cal="), name("de", "cal=spaces:Werks1")]).toEqual([
      "Kalender wählen: kein Kalender gewählt",
      "Kalender wählen: 1 Kalender gewählt",
    ]);
  });

  test("no catalog is an error with a way to try again, never an empty calendar", () => {
    const html = render("/app/spaces/calendar?view=week&date=2026-10-27", { catalog: false, locale: "en" });
    // The picture of the error stands above its one sentence, in the place of the days.
    expect(html).toMatch(/data-name="error"[\s\S]*class="k2-state-text"[^>]*>[\s\S]*Calendars could not be loaded\./);
    expect(html).toContain("Retry");
    // The filter keeps its place, but there is nothing to choose and nothing to count.
    const button = html.match(/<button [^>]*aria-label="Choose calendars"[^>]*>/)?.[0];
    expect(button).toMatch(/ disabled[ >=]/);
  });

  test("an empty choice says so in place of the days and offers the default", () => {
    const html = render("/app/spaces/calendar?view=week&date=2026-10-27&cal=");
    // Nothing could stand in the days: the picture of a choice not made and one sentence take their place.
    expect(html).toMatch(/data-name="preview"[\s\S]*class="k2-state-text"[^>]*>[\s\S]*Kein Kalender gewählt\./);
    expect(html).toMatch(/<button [^>]*class="k2-state-inline[^>]*>Standard-Kalender laden<\/button>/);
    // The head and its filter stay above it.
    expect(html).toContain('aria-label="Kalender wählen: kein Kalender gewählt"');
  });
});
