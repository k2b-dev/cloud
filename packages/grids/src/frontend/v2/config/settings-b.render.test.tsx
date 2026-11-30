import { describe, expect, test } from "bun:test";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import "../../_components/ssr-test-plugin";

const { default: DisplayScreen } = await import("./DisplayScreen.island.tsx");
const { default: FormScreen } = await import("./FormScreen.island.tsx");
const { WERKSTATT } = await import("../_fixtures/werkstatt");
const { DISPLAY_CONFIGS, DISPLAY_SETTINGS, FORM_RECEIVED, FORM_SETTINGS, PREVIEW_RECORDS } = await import("../_fixtures/display");
const { LocaleProvider } = await import("@k2b/ui");

// The tabs "Darstellung" and "Formular" as the server renders them: the first HTML holds the head, every setting with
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
      config: DISPLAY_CONFIGS.ersatzteile!,
      settings: DISPLAY_SETTINGS.ersatzteile!,
      preview: PREVIEW_RECORDS.ersatzteile!,
      views: 2,
    }),
  );

const form = (locale = "de") =>
  inLocale(locale, () =>
    createComponent(FormScreen, { base: WERKSTATT, config: DISPLAY_CONFIGS.auftraege!, settings: FORM_SETTINGS, received: FORM_RECEIVED }),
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

  test("speaks English from the same catalog", () => {
    const html = display("en");
    expect(html).toContain("Name of a record");
    expect(html).toContain("Choice on the picture");
  });
});

describe("Konfiguration › Formular on the server", () => {
  test("renders the public link, every field with its visibility and the preview of the visible ones", () => {
    const html = form();
    expect(html).toContain("Konfiguration Aufträge");
    expect(html).toContain("Über das Formular");
    expect(html).toContain("41 in 30 Tagen");
    expect(html).toContain("cloud.example.org/f/werkstatt-auftrag");
    expect(html.match(/class="gs-r"/g)?.length).toBe(7);
    expect(html).toContain("sichtbar, Pflicht");
    expect(html).toContain("nur intern");
    expect(html).toContain("Standard: Offen");
    expect(html.match(/class="gs-fld"/g)?.length).toBe(5);
    expect(html).not.toContain('data-k2-part="Loading"');
  });
});
