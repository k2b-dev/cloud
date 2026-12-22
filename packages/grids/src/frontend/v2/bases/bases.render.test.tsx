import { describe, expect, test } from "bun:test";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import "../_harness/ssr-test-plugin";

const { default: BaseHome } = await import("./BaseHome.island.tsx");
const { default: BaseSettings } = await import("./BaseSettings.island.tsx");
const { default: FirstStart } = await import("./FirstStart.island.tsx");
const { EMPTY_BASE, FIXTURE_NOW, FIXTURE_TIME_ZONE, SWITCHER, WERKSTATT_ACCESS, WERKSTATT_BASE, WERKSTATT_RETENTION, WERKSTATT_STORAGE } =
  await import("../_fixtures/bases");
const { templatesFixture } = await import("../_fixtures/templates");
const home = { bases: SWITCHER, members: 4, now: FIXTURE_NOW, timeZone: FIXTURE_TIME_ZONE };
const settings = {
  storage: WERKSTATT_STORAGE,
  retention: WERKSTATT_RETENTION,
  expired: { records: 10, held: 2 },
  now: FIXTURE_NOW,
  timeZone: FIXTURE_TIME_ZONE,
};
const { LocaleProvider } = await import("@k2b/ui");

// The base pages as the server renders them: the first HTML holds the head, the tables or the settings' fields, with
// no loading state and nothing that waits for the browser.

/** The server's HTML without the markers between text parts, as a person reads it. */
const text = (html: string) => html.replace(/<!--[^>]*-->/g, "");
const render = (children: () => JSX.Element, locale = "de") =>
  text(
    renderToString(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          return children();
        },
      }),
    ),
  );

describe("Grids v2 › bases on the server", () => {
  test("the home renders the head, the tables in their groups with their figures, and the last changes", () => {
    const html = render(() => createComponent(BaseHome, { base: WERKSTATT_BASE, ...home }));
    expect(html).toContain("<h1>Werkstatt</h1>");
    expect(html).toContain("6 Tabellen · 4 Mitglieder");
    expect(html.match(/class="bh-open"/g)?.length).toBe(6);
    expect(html).toContain(`href="/app/grids/${WERKSTATT_BASE.id}/rechnungen"`);
    for (const group of ["Annahme", "Abrechnung", "Lager und Planung"]) expect(html).toContain(`${group}<em>2</em>`);
    // what waits in the base, in the first HTML, with the way to the drafts
    expect(html).toContain("3 Rechnungen sind noch nicht finalisiert, die älteste seit Fr., 27.11.<");
    expect(html).toContain(`href="/app/grids/${WERKSTATT_BASE.id}/rechnungen?state=draft&amp;art=tabelle"`);
    expect(html).toContain("Jonas · vor 12 Min.");
    expect(html).toContain("Code von Werkstatt");
    expect(html).toContain("Zuletzt geändert");
    expect(html).toContain(`href="/app/grids/${WERKSTATT_BASE.id}/auftraege/423"`);
    expect(html).toContain("<strong>A-0423 Kinderrad, Klingel</strong> angelegt");
    const activity = html.slice(html.indexOf('class="bh-feed"')).replace(/<[^>]*>/g, " ");
    expect(activity).toMatch(/Klingel\s+angelegt\s+Anna\s+·\s+.+?\s+·\s+Aufträge/);
    expect(activity).toMatch(/RE-2026-0182\s+geändert\s+Automatisch\s+·\s+.+?\s+·\s+Rechnungen/);
    // A deleted record keeps its name and actor without linking to a missing page.
    expect(activity).toMatch(/Datensatz 77\s+gelöscht\s+Sami/);
    expect(html).not.toContain(`href="/app/grids/${WERKSTATT_BASE.id}/ersatzteile/77"`);
    expect(html).not.toContain('data-k2-part="Loading"');
  });

  test("a feed about one table names it once above all changes, in both languages", () => {
    const base = { ...WERKSTATT_BASE, activity: WERKSTATT_BASE.activity.slice(0, 2) };
    for (const locale of ["de", "en"]) {
      const html = render(() => createComponent(BaseHome, { base, ...home }), locale);
      const feed = html.slice(html.indexOf('class="bh-feed"')).replace(/<[^>]*>/g, " ");
      expect(feed.match(/Aufträge/g)).toHaveLength(1);
      expect(feed.indexOf("Aufträge")).toBeLessThan(feed.indexOf("A-0418"));
      expect(feed).toMatch(locale === "de" ? /Licht hinten\s+geändert/ : /Changed\s+A-0418/);
      expect(feed).toContain("Jonas");
      expect(feed).toContain("Anna");
    }
  });

  test("what waits names one record by its noun, and a table without one by its records, also in English", () => {
    const one = (recordName?: string) => ({
      ...WERKSTATT_BASE,
      tables: WERKSTATT_BASE.tables.map((table) =>
        table.name === "rechnungen" ? { ...table, recordName, unfinalised: { records: 1, since: "2026-11-27T13:05:00.000Z" } } : table,
      ),
    });
    expect(render(() => createComponent(BaseHome, { base: one("Rechnung"), ...home }))).toContain(
      "1 Rechnung ist seit Fr., 27.11. noch nicht finalisiert.",
    );
    expect(render(() => createComponent(BaseHome, { base: one(undefined), ...home }))).toContain(
      "In Rechnungen ist 1 Eintrag seit Fr., 27.11. noch nicht finalisiert.",
    );
    expect(render(() => createComponent(BaseHome, { base: WERKSTATT_BASE, ...home }), "en")).toContain(
      "3 Rechnungen are not finalised yet, the oldest since",
    );
  });

  test("an empty base renders its empty state", () => {
    const html = render(() => createComponent(BaseHome, { base: EMPTY_BASE, ...home }));
    expect(html).toContain("Noch keine Tabelle");
    expect(html).toMatch(/<button[^>]*>(?:(?!<\/button>)[\s\S])*>Tabelle<(?:(?!<\/button>)[\s\S])*<\/button>/);
    expect(html).not.toContain("<table");
  });

  test("the settings render the head of v20 with the grants counted, and the name for who manages", () => {
    const html = render(() =>
      createComponent(BaseSettings, { base: WERKSTATT_BASE, bases: SWITCHER, tab: "allgemein", entries: WERKSTATT_ACCESS, ...settings }),
    );
    expect(html).toContain("<h1>Werkstatt</h1>");
    expect(html).toContain('aria-current="page">Allgemein');
    expect(html).toMatch(/Zugriff<em>5<\/em>/);
    expect(html).toContain('value="Werkstatt"');
    expect(html).toContain("Base löschen");
    // what the server read stands in the first HTML, in the viewer's time zone
    expect(html).toContain("334 MB von 1 GB · Dateien 310 MB");
    expect(html).toContain("Die ganze Base als SQLite-Datei.");
    expect(html).toContain(">Exportieren<");
    expect(html).toContain("seit 27.11. von Anna Roth");
    expect(html).toMatch(/aria-pressed="true"[^>]*aria-label="Orange"/);
  });

  test("storage and export use the request language for a reader too", () => {
    const html = render(
      () =>
        createComponent(BaseSettings, {
          base: { ...WERKSTATT_BASE, permission: "read" },
          bases: SWITCHER,
          tab: "allgemein",
          entries: WERKSTATT_ACCESS,
          ...settings,
        }),
      "en",
    );
    expect(html).toContain("334 MB of 1 GB · Files 310 MB");
    expect(html).toContain("The whole base as a SQLite file.");
    expect(html).toContain(">Export<");
  });

  test("a hold of another year says its year; the year is the viewer's, also at its turn", () => {
    const at = (now: string, since: string) =>
      render(() =>
        createComponent(BaseSettings, {
          base: WERKSTATT_BASE,
          bases: SWITCHER,
          tab: "allgemein",
          entries: WERKSTATT_ACCESS,
          ...settings,
          now,
          retention: { ...WERKSTATT_RETENTION, holds: WERKSTATT_RETENTION.holds.map((hold) => ({ ...hold, since })) },
        }),
      );
    expect(at("2027-01-04T09:00:00.000Z", "2026-11-27T08:15:00.000Z")).toContain("seit 27.11.2026 von Anna Roth");
    // 23:30 UTC on New Year's Eve is already the new year in Berlin: the same year as a January now, so no year
    expect(at("2027-01-04T09:00:00.000Z", "2026-12-31T23:30:00.000Z")).toContain("seit 01.01. von Anna Roth");
  });

  test("a reader gets no danger zone", () => {
    const html = render(() =>
      createComponent(BaseSettings, {
        base: { ...WERKSTATT_BASE, permission: "read" },
        bases: SWITCHER,
        tab: "allgemein",
        entries: WERKSTATT_ACCESS,
        ...settings,
      }),
    );
    expect(html).toContain("Nur wer die Base verwaltet, kann sie umbenennen.");
    expect(html).not.toContain("Base löschen");
  });

  test("a review past its cap names more than 1,000 drafts and held ones in the settings", () => {
    const html = render(() =>
      createComponent(BaseSettings, {
        base: WERKSTATT_BASE,
        bases: SWITCHER,
        tab: "allgemein",
        entries: WERKSTATT_ACCESS,
        ...settings,
        expired: { records: 1001, held: 1001 },
      }),
    );
    expect(html).toContain("Mehr als 1.000 Entwürfe · mehr als 1.000 davon gesperrt");
  });

  test("the first start speaks English for an English reader", () => {
    expect(render(() => createComponent(FirstStart, { templates: templatesFixture }), "en")).toContain("Create your first base");
  });
});
