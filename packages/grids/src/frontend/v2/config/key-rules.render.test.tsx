import { expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import "../_harness/ssr-test-plugin";

const { default: RulesScreen } = await import("./RulesScreen.island.tsx");
const { TABLE_CONFIGS, WERKSTATT } = await import("../_fixtures/werkstatt");
const { LocaleProvider } = await import("@k2b/ui");

// The tab "Regeln" as the server renders it with a uniqueness and an overlap rule: each kind is a section with its
// rules as sentences, as the checks; a rule whose condition was written elsewhere says so, and the head counts all.

/** The server's HTML without the markers between text parts, as a person reads it. */
const text = (html: string) => html.replace(/<!--[^>]*-->/g, "");

test("uniqueness and overlap rules render as sections of sentences in the first HTML", () => {
  const html = text(
    renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(RulesScreen, {
            base: WERKSTATT,
            config: TABLE_CONFIGS.rechnungen!,
            nextNumber: null,
            retention: {
              tableId: "00000000-0000-4000-8000-000000000001",
              schemaVersion: TABLE_CONFIGS.rechnungen!.schemaVersion,
              policy: null,
              editable: true,
            },
            editable: true,
            rules: {
              unique: [
                {
                  name: "kunde_datum",
                  fields: ["kunde", "datum"],
                  when: { op: "empty", ref: "leistungsdatum" },
                  message: "Pro Kunde und Tag eine Rechnung.",
                },
              ],
              noOverlap: [
                {
                  name: "leistung_frei",
                  reference: "kunde",
                  start: "datum",
                  end: "leistungsdatum",
                  when: {
                    op: "and",
                    args: [
                      { op: "empty", ref: "bestellnummer" },
                      { op: "empty", ref: "ust" },
                    ],
                  },
                  message: "Leistungen eines Kunden überschneiden sich nicht.",
                },
              ],
            },
          });
        },
      }),
    ),
  );
  expect(html).toContain(">Eindeutig <em>1</em>");
  expect(html).toContain(">Keine Überschneidung <em>1</em>");
  expect(html).toContain(">Aufbewahren</h2>");
  expect(html).toMatch(/id="([^"]+)" title="Papierkorb"[^>]*>[^]*?role="combobox"[^>]*aria-labelledby="\1"/);
  expect(html).toContain("Protokoll und finalisierte Datensätze bleiben erhalten.");
  expect(html).toContain("Pro Kunde und Tag eine Rechnung.");
  expect(html).toContain("Wenn Leistungsdatum ist leer, dann nur einmal: Kunde und Datum");
  expect(html).toContain("Wenn Bestellnummer ist leer und USt ist leer, dann überschneiden sich je Kunde Datum bis Leistungsdatum nicht");
  // the overlap rule's condition has no clause's shape: it can be deleted here, not edited
  expect(html.match(/Diese Regel wurde anderswo geschrieben/g)?.length).toBe(1);
  // the head counts the rules of every kind, and offers the kinds behind one button
  expect(html).toMatch(/>Regeln<em>2<\/em>/);
  expect(html).not.toContain('data-k2-part="Loading"');
});
