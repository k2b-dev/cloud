import { describe, expect, test } from "bun:test";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import "../_harness/ssr-test-plugin";

const { default: SqlConsole } = await import("./SqlConsole.island.tsx");
const { LocaleProvider } = await import("@k2b/ui");
const { WERKSTATT_BASE, SWITCHER } = await import("../_fixtures/bases");
const { sqlConsoleFixture } = await import("../_fixtures/sql");
const render = (children: () => JSX.Element, locale = "de") =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return children();
      },
    }),
  ).replace(/<!--[^>]*-->/g, "");

describe("Grids SQL console initial HTML", () => {
  test("the server renders the open query, the tables and the empty result, with no placeholder", () => {
    const data = sqlConsoleFixture();
    const html = render(() => createComponent(SqlConsole, { base: WERKSTATT_BASE, bases: SWITCHER, data }));
    expect(html).toContain("Offene Rechnungen, älteste zuerst");
    expect(html).toContain("rechnungen");
    expect(html).toContain("Laufende Nummer");
    expect(html).toContain("Noch nichts ausgeführt");
    // the editor is the console's area, without a frame or a foot of its own; the head carries "Ausführen" and its menu
    expect(html).toContain("data-plain");
    expect(html).not.toContain("k2-codefield-foot");
    expect(html).toContain('data-k2-part="SplitButton"');
    expect(html).not.toContain('data-k2-part="Loading"');
    expect(html).not.toContain("k2-skeleton");
  });

  test("a base without tables says so from the first render", () => {
    const html = render(() =>
      createComponent(SqlConsole, { base: WERKSTATT_BASE, bases: SWITCHER, data: sqlConsoleFixture({ noTables: true }) }),
    );
    expect(html).toContain("Diese Base hat noch keine Tabellen.");
    expect(html).not.toContain('type="search"');
    expect(html).not.toContain('data-k2-part="Loading"');
  });

  test("an empty console and the request's locale render on the server too", () => {
    const html = render(
      () => createComponent(SqlConsole, { base: WERKSTATT_BASE, bases: SWITCHER, data: sqlConsoleFixture({ empty: true }) }),
      "en",
    );
    expect(html).toContain("SELECT * FROM rechnungen LIMIT 100");
    expect(html).toContain("SQL console");
    expect(html).not.toContain('data-k2-part="Loading"');
  });
});
