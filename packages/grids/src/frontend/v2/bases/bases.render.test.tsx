import { describe, expect, test } from "bun:test";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import "../../_components/ssr-test-plugin";

const { default: BaseHome } = await import("./BaseHome.island.tsx");
const { default: BaseSettings } = await import("./BaseSettings.island.tsx");
const { default: FirstStart } = await import("./FirstStart.island.tsx");
const { EMPTY_BASE, FIXTURE_NOW, FIXTURE_TIME_ZONE, SWITCHER, WERKSTATT_ACCESS, WERKSTATT_BASE } = await import("../_fixtures/bases");
const { templatesFixture } = await import("../_fixtures/templates");
const home = { bases: SWITCHER, members: 4, now: FIXTURE_NOW, timeZone: FIXTURE_TIME_ZONE };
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
    expect(html.match(/class="gp-open"/g)?.length).toBe(6);
    expect(html).toContain(`href="/app/grids/v2/${WERKSTATT_BASE.id}/rechnungen"`);
    for (const group of ["Annahme", "Abrechnung", "Lager und Planung"]) expect(html).toContain(`<b>${group}</b>2`);
    expect(html).toContain("Jonas · vor 12 Min.");
    expect(html).toContain("Code von Werkstatt");
    expect(html).toContain("Zuletzt geändert");
    expect(html).toMatch(/Anna<\/b> hat <a[^>]*>A-0423 Kinderrad, Klingel<\/a> angelegt/);
    // a deleted record is named, not linked
    expect(html).toContain("Datensatz 77 gelöscht");
    expect(html).not.toContain('data-k2-part="Loading"');
  });

  test("an empty base renders its empty state", () => {
    const html = render(() => createComponent(BaseHome, { base: EMPTY_BASE, ...home }));
    expect(html).toContain("Noch keine Tabelle");
    expect(html).toMatch(/<button[^>]*>(?:(?!<\/button>)[\s\S])*>Tabelle<(?:(?!<\/button>)[\s\S])*<\/button>/);
    expect(html).not.toContain("gp-tbl");
  });

  test("the settings render the head of v20 with the grants counted, and the name for who manages", () => {
    const html = render(() =>
      createComponent(BaseSettings, { base: WERKSTATT_BASE, bases: SWITCHER, tab: "allgemein", entries: WERKSTATT_ACCESS }),
    );
    expect(html).toContain("<h1>Werkstatt</h1>");
    expect(html).toContain('aria-current="page">Allgemein');
    expect(html).toMatch(/Zugriff<em>5<\/em>/);
    expect(html).toContain('value="Werkstatt"');
    expect(html).toContain("Base löschen");
  });

  test("a reader gets no danger zone", () => {
    const html = render(() =>
      createComponent(BaseSettings, {
        base: { ...WERKSTATT_BASE, permission: "read" },
        bases: SWITCHER,
        tab: "allgemein",
        entries: WERKSTATT_ACCESS,
      }),
    );
    expect(html).toContain("Nur wer die Base verwaltet, kann sie umbenennen.");
    expect(html).not.toContain("Base löschen");
  });

  test("the first start speaks English for an English reader", () => {
    expect(render(() => createComponent(FirstStart, { templates: templatesFixture }), "en")).toContain("Create your first base");
  });
});
