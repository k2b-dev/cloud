import { describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import "../_harness/ssr-test-plugin";

const { default: FieldsScreen } = await import("./FieldsScreen.island.tsx");
const { default: ConfigPending } = await import("./ConfigPending.island.tsx");
const { default: ConfigHead } = await import("./ConfigHead");
const { TABLE_CONFIGS, WERKSTATT, WERKSTATT_BASES } = await import("../_fixtures/werkstatt");
const { LocaleProvider } = await import("@k2b/ui");

// The configuration as the server renders it: the first HTML already holds the head, the tabs, every field with its
// type in words and the open field's editor, with no loading state; nothing waits for the browser.

/** The server's HTML without the markers between text parts, as a person reads it. */
const text = (html: string) => html.replace(/<!--[^>]*-->/g, "");

const render = (field?: string, locale = "de") =>
  text(
    renderToString(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          return createComponent(FieldsScreen, { base: WERKSTATT, bases: WERKSTATT_BASES, config: TABLE_CONFIGS.rechnungen!, field });
        },
      }),
    ),
  );

describe("Konfiguration › Felder on the server", () => {
  test("renders the head, the tabs and every field with its type in words", () => {
    const html = render();
    expect(html).toContain("Konfiguration Rechnungen");
    expect(html).toContain("Werkstatt · Schema-Version 7 · geändert am 26.11. von Anna Roth");
    for (const tab of ["Felder", "Regeln", "Darstellung"]) expect(html).toContain(`>${tab}`);
    expect(html.match(/class="gv-r"/g)?.length).toBe(14);
    expect(html).toContain("Liste · 5 Spalten · bis 500 Zeilen");
    expect(html).toContain("RE-2026-#####");
    expect(html).not.toContain('data-k2-part="Loading"');
    // no field is open: no editor
    expect(html).not.toContain("gv-editor");
  });

  test("an address that names a field renders its editor in the first HTML", () => {
    const html = render("positionen");
    expect(html).toContain('aria-label="Positionen"');
    expect(html).toContain("Spalte „Netto“");
    expect(html).toContain("Kaufmännisch");
  });

  test("speaks English for an English reader", () => {
    const html = render(undefined, "en");
    expect(html).toContain("Configure Rechnungen");
    expect(html).toContain("List · 5 columns · up to 500 rows");
  });

  test("a tab whose screen has not landed keeps the head and says so", () => {
    const html = renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(ConfigPending, {
            base: WERKSTATT,
            bases: WERKSTATT_BASES,
            config: TABLE_CONFIGS.rechnungen!,
            tab: "regeln",
          });
        },
      }),
    );
    expect(html).toContain("Konfiguration Rechnungen");
    expect(html).toContain('aria-current="page">Regeln');
    expect(html).toContain("Dieser Bereich entsteht noch.");
  });
});

test("a tab gives the head its own facts in place of the table's", () => {
  const config = TABLE_CONFIGS.rechnungen!;
  const html = text(
    renderToString(() =>
      createComponent(ConfigHead, {
        locale: "de",
        base: WERKSTATT,
        table: { ...config, fields: config.fields.length },
        tab: "darstellung",
        facts: [
          { label: "Ansichten", value: "2" },
          { label: "Größe", value: "18,2 MB", icon: "database" },
        ],
      }),
    ),
  );
  expect(html).toContain("<dt>Ansichten</dt><dd>2</dd>");
  expect(html).toContain("18,2 MB");
  expect(html).toContain("ti-database");
  expect(html).not.toContain("<dt>Datensätze</dt>");
});

test("an option named like an inherited property shows as plain words, without a colour it was never given", () => {
  const kunden = TABLE_CONFIGS.kunden!;
  const config = {
    ...kunden,
    fields: kunden.fields.map((field) =>
      field.id === "zahlungsart" ? { ...field, options: ["constructor", "toString", "Karte"], colors: { Karte: "blue" as const } } : field,
    ),
  };
  const html = text(
    renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(FieldsScreen, { base: WERKSTATT, bases: WERKSTATT_BASES, config, field: "zahlungsart" });
        },
      }),
    ),
  );
  // under "Farben" one chip, Karte's; "constructor" and "toString" stand as words, and no colour reads "undefined"
  const colours = html.slice(html.indexOf("gv-ef-colors"), html.indexOf("Pflichtfeld"));
  expect(colours.match(/data-k2-part="Chip"/g)?.length).toBe(1);
  expect(colours).toContain("Karte");
  expect(html).toContain("Farbe von constructor");
  expect(html).not.toContain("undefined");
});
