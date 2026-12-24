import { describe, expect, test } from "bun:test";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import "../_harness/ssr-test-plugin";

const { default: DisplayScreen } = await import("./DisplayScreen.island.tsx");
const { WERKSTATT, WERKSTATT_BASES } = await import("../_fixtures/werkstatt");
const { DISPLAY_CONFIGS, DISPLAY_SETTINGS, PREVIEW_RECORDS } = await import("../_fixtures/display");
const { LocaleProvider } = await import("@k2b/ui");

// The tab "Darstellung" as the server renders it: the first HTML holds the head, every setting with
// its current value and the preview, with no loading state; English and German come from the catalog.

/** The server's HTML without the markers between text parts, as a person reads it. */
const text = (html: string) => html.replace(/<!--[^>]*-->/g, "");

const inLocale = (locale: string, child: () => JSX.Element) =>
  text(
    renderToString(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          return child();
        },
      }),
    ),
  );

const display = (locale = "de") =>
  inLocale(locale, () =>
    createComponent(DisplayScreen, {
      base: WERKSTATT,
      bases: WERKSTATT_BASES,
      config: DISPLAY_CONFIGS.ersatzteile!,
      settings: DISPLAY_SETTINGS.ersatzteile!,
      preview: PREVIEW_RECORDS.ersatzteile!,
      views: 2,
    }),
  );

describe("Konfiguration › Darstellung on the server", () => {
  test("renders the three sections, the chosen fields and the preview", () => {
    const html = display();
    expect(html).toContain("Konfiguration Ersatzteile");
    // the head names base and schema version only, as v19 part 4 D does
    expect(html).toContain("Werkstatt · Schema-Version 4<");
    expect(html).not.toContain("geändert am");
    // the tab's own facts in the head: how many records and views, and the size
    for (const fact of ["Datensätze", "642", "Ansichten", "18,2 MB"]) expect(html).toContain(fact);
    for (const section of ["Datensatz", "Kacheln", "Kalender"]) expect(html).toContain(`>${section}</h2>`);
    for (const label of ["Name eines Datensatzes", "Fakten im Kopf", "Auswahl auf dem Bild", "Farbe nach"]) expect(html).toContain(label);
    // the preview: the first part as a tile and as a calendar entry
    expect(html).toContain("Bremsbelag Shimano B01S");
    expect(html).toContain("Do., 03.12. · Regal B");
    expect(html).not.toContain('data-k2-part="Loading"');
  });

  test("a reference can be the title: the chosen supplier shows as the title in the first HTML", () => {
    const html = inLocale("de", () =>
      createComponent(DisplayScreen, {
        base: WERKSTATT,
        bases: WERKSTATT_BASES,
        config: DISPLAY_CONFIGS.ersatzteile!,
        settings: { ...DISPLAY_SETTINGS.ersatzteile!, title: "lieferant" },
        preview: PREVIEW_RECORDS.ersatzteile!,
        views: 2,
      }),
    );
    const title = html.slice(html.indexOf(">Titel<"), html.indexOf(">Fakten im Kopf<"));
    expect(title).toContain("Lieferant");
  });

  test("speaks English from the same catalog", () => {
    const html = display("en");
    expect(html).toContain("Name of a record");
    expect(html).toContain("Choice on the picture");
  });
});
