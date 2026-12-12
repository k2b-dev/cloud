import { describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import "../_harness/ssr-test-plugin";

const { default: RulesScreen } = await import("./RulesScreen.island");
const { TABLE_CONFIGS, WERKSTATT } = await import("../_fixtures/werkstatt");
const { LocaleProvider } = await import("@k2b/ui");

const render = (locale = "de", editable = true, available = true) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(RulesScreen, {
          base: WERKSTATT,
          config: TABLE_CONFIGS.rechnungen!,
          rules: {},
          nextNumber: null,
          editable,
          retention: available ? { tableId: "00000000-0000-4000-8000-000000000001", schemaVersion: 7, policy: null, editable } : null,
        });
      },
    }),
  ).replace(/<!--[^>]*-->/g, "");

describe("table retention on the server", () => {
  test("the first render has the existing policy, the retained-content hint and the phone's computer note", () => {
    const html = render();
    expect(html).toContain(">Aufbewahren</h2>");
    expect(html).toContain("Protokoll und finalisierte Datensätze bleiben erhalten.");
    expect(html).toMatch(/id="([^"]+)" title="Papierkorb"[^>]*>[^]*?role="combobox"[^>]*aria-labelledby="\1"/);
    expect(html).toContain("Keine Frist");
    expect(html).toContain("Tabellen richtest du am Computer ein");
    expect(html).not.toContain('data-k2-part="Loading"');
    expect(html).not.toContain("10 Jahre</b>");
  });
  test("a reader sees the policy without a writable control; unavailable reads offer recovery", () => {
    expect(render("de", false)).toContain("Aufbewahrung ändern braucht Verwalten-Rechte");
    expect(render("de", false)).not.toContain("Regeln ändern braucht Verwalten-Rechte");
    expect(render("en", false)).toContain("Changing retention needs Manage on the base.");
    expect(render("de", true, false)).toContain("Die Frist konnte nicht gelesen werden.");
    expect(render("de", true, false)).toContain("Frist neu laden");
  });
  test("English uses the same contract", () => {
    const html = render("en");
    expect(html).toContain(">Retention</h2>");
    expect(html).toContain("Audit history and finalised records are kept.");
    expect(html).toContain("No period");
  });
});
