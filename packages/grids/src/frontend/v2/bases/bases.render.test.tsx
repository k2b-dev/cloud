import { describe, expect, test } from "bun:test";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import "../../_components/ssr-test-plugin";

const { default: BaseHome } = await import("./BaseHome.island.tsx");
const { default: BaseSettings } = await import("./BaseSettings.island.tsx");
const { default: FirstStart } = await import("./FirstStart.island.tsx");
const { EMPTY_BASE, SWITCHER, WERKSTATT_ACCESS, WERKSTATT_BASE } = await import("../_fixtures/bases");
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
  test("the home renders the head and every table with its address", () => {
    const html = render(() => createComponent(BaseHome, { base: WERKSTATT_BASE, bases: SWITCHER }));
    expect(html).toContain("<h1>Werkstatt</h1>");
    expect(html).toContain("Base · 6 Tabellen");
    expect(html.match(/class="gp-open"/g)?.length).toBe(6);
    expect(html).toContain(`href="/app/grids/v2/${WERKSTATT_BASE.id}/rechnungen"`);
    expect(html).not.toContain('data-k2-part="Loading"');
  });

  test("an empty base renders its empty state", () => {
    const html = render(() => createComponent(BaseHome, { base: EMPTY_BASE, bases: SWITCHER }));
    expect(html).toContain("Noch keine Tabelle");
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
    expect(render(() => createComponent(FirstStart, {}), "en")).toContain("Create your first base");
  });
});
