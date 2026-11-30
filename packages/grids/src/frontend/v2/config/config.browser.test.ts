import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../ui/test/browser";
import {
  axeViolations,
  buildV2Browser,
  expectClean,
  openV2,
  phone,
  shoot,
  startV2Browser,
  stopV2Browser,
  v2BuildMs,
  wide,
} from "../v2.browser-fixture";

// The tab "Felder" of a table's configuration on Grids v2 (mockup cloud-dev/grids-v2-neu v19, parts 4 A/B/F and 6),
// in a real browser inside the Cloud shell: the open field lives in the address, every change waits in one draft,
// "Vorschau" opens the schema change dialog with its dry run, stepping back keeps the draft, and the v2 rules and axe
// hold at 1440 and 390 px.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

const RECHNUNGEN = "/app/grids/v2/werkstatt/rechnungen/konfiguration";
const KUNDEN = "/app/grids/v2/werkstatt/kunden/konfiguration";

const bar = (tab: Page) => tab.getByRole("region", { name: "Ungespeicherte Änderungen" });
const field = (tab: Page, name: string) => tab.getByRole("link", { name: new RegExp(`^${name}\\b`) });
/** Text as a person reads it: the narrow spaces of numbers and units as plain spaces. */
const words = async (locator: { innerText: () => Promise<string> }) => (await locator.innerText()).replace(/[\u00a0\u202f]/g, " ");

describe("Konfiguration › Felder", () => {
  test("keeps the v2 rules and axe at 1440 and 390 px, with a field open and without", async () => {
    for (const view of [wide, phone])
      for (const address of [RECHNUNGEN, `${RECHNUNGEN}?field=positionen`]) {
        const { context, tab, errors } = await openV2(view, address);
        try {
          await shoot(tab, `config-${address.includes("field") ? "positionen" : "felder"}-light-${view.name}`);
          await expectClean(tab);
          expect(await axeViolations(tab)).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  }, 120_000);

  test("a field opens in place and in the address; back closes it; the list shows its type in words", async () => {
    const { context, tab, errors } = await openV2(wide, RECHNUNGEN);
    try {
      const list = tab.getByRole("list", { name: "Felder" });
      expect(await list.getByRole("listitem").count()).toBe(14);
      expect(await list.innerText()).toContain("Laufende Nummer · Format RE-2026-#####");
      expect(await list.innerText()).toContain("Liste · 5 Spalten · bis 500 Zeilen");
      await field(tab, "Positionen").click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("field") === "positionen");
      const editor = tab.getByRole("complementary", { name: "Positionen" });
      await editor.waitFor();
      expect(await editor.innerText()).toContain("Spalte „Netto“");
      expect(await words(editor)).toContain("2,500 × 84,0336 € = 210,084 € → 210,08 €");
      expect(await words(editor)).toContain("3,000 × 0,3333 € = 0,9999 € → 1,00 €");
      await tab.goBack();
      await editor.waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a change waits in the draft; Vorschau opens the dialog, Abbrechen keeps the draft", async () => {
    const { context, tab, errors } = await openV2(wide, `${RECHNUNGEN}?field=positionen`);
    try {
      const editor = tab.getByRole("complementary", { name: "Positionen" });
      await editor.getByRole("combobox", { name: "Rundung" }).click();
      await tab.getByRole("option", { name: "Abschneiden" }).click();
      await settled(tab);
      expect(await words(editor)).toContain("3,000 × 0,3333 € = 0,9999 € → 0,99 €");
      expect(await bar(tab).innerText()).toContain("1 Änderung");
      await shoot(tab, "config-positionen-change-light-1440");
      await bar(tab).getByRole("button", { name: "Vorschau" }).click();
      const dialog = tab.getByRole("dialog", { name: "„Positionen“ ändert sich" });
      await dialog.waitFor();
      expect(await dialog.innerText()).toContain("Kein gespeicherter Wert ändert sich.");
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      await dialog.waitFor({ state: "detached" });
      expect(await bar(tab).innerText()).toContain("1 Änderung");
      expect(await bar(tab).getByRole("alert").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a type change runs the dry run; Ändern waits until the failing values are handled, then makes a version", async () => {
    const { context, tab, errors } = await openV2(wide, `${KUNDEN}?field=rabatt`);
    try {
      const editor = tab.getByRole("complementary", { name: "Rabatt" });
      await editor.getByRole("button", { name: "Aktionen für Rabatt" }).click();
      await tab.getByRole("menuitem", { name: "Typ ändern" }).click();
      await tab.getByRole("menuitem", { name: "Dezimal" }).click();
      await editor.getByRole("textbox", { name: "Einheit" }).fill("%");
      await settled(tab);
      await bar(tab).getByRole("button", { name: "Vorschau" }).click();
      const dialog = tab.getByRole("dialog", { name: "„Rabatt“ wird Dezimal" });
      await dialog.waitFor();
      const text = await words(dialog);
      for (const part of ["Kunden · 342 Datensätze", "Umwandelbar", "338", "Keine Zahl", "2,50 %", "10,00 %", "Korrigieren"])
        expect(text).toContain(part);
      expect(text).toContain(
        "Vorher legt Grids die Sicherung „Werkstatt, vor Version 5“ an. Sie bleibt bis zur nächsten Änderung, die Daten entfernt.",
      );
      const change = dialog.getByRole("button", { name: "Ändern" });
      expect(await change.isDisabled()).toBe(true);
      expect(await axeViolations(tab, "[role=dialog]")).toEqual([]);
      await shoot(tab, "schema-change-light-1440");
      await dialog.getByRole("checkbox", { name: /Werte, die keine Zahl sind, leeren/ }).check();
      expect(await change.isDisabled()).toBe(false);
      await change.click();
      await dialog.waitFor({ state: "detached" });
      await tab.getByText("Version 5 gespeichert").waitFor();
      await bar(tab).waitFor({ state: "detached" });
      expect(await tab.locator(".gv-ometa").innerText()).toContain("Schema-Version 5");
      await tab.getByRole("button", { name: "Versionen" }).click();
      const versions = tab.getByRole("dialog", { name: "Versionen von Kunden" });
      await versions.waitFor();
      expect(await versions.innerText()).toContain("Rabatt ist jetzt Dezimal");
      await shoot(tab, "versions-light-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a type change that finalised records forbid is refused, with a new field as the way out", async () => {
    const { context, tab, errors } = await openV2(wide, `${RECHNUNGEN}?field=bestellnummer`);
    try {
      const editor = tab.getByRole("complementary", { name: "Bestellnummer" });
      await editor.getByRole("button", { name: "Aktionen für Bestellnummer" }).click();
      await tab.getByRole("menuitem", { name: "Typ ändern" }).click();
      await tab.getByRole("menuitem", { name: "Ganzzahl" }).click();
      await bar(tab).getByRole("button", { name: "Vorschau" }).click();
      const dialog = tab.getByRole("dialog", { name: "„Bestellnummer“ wird Ganzzahl" });
      await dialog.waitFor();
      expect(await dialog.getByRole("alert").innerText()).toContain("Das geht nicht.");
      await shoot(tab, "schema-change-blocked-light-1440");
      await dialog.getByRole("button", { name: "Neues Feld" }).click();
      await dialog.waitFor({ state: "detached" });
      await tab.getByRole("complementary", { name: "Neues Feld" }).waitFor();
      expect(await tab.getByRole("list", { name: "Felder" }).getByRole("listitem").count()).toBe(15);
      expect(await tab.getByRole("list", { name: "Felder" }).innerText()).toContain("Bestellnummer\nText · bis 100 Zeichen");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("+ Feld offers the field types in three groups and opens the new field", async () => {
    const { context, tab, errors } = await openV2(wide, RECHNUNGEN);
    try {
      await tab.getByRole("button", { name: "Feld", exact: true }).click();
      const menu = tab.getByRole("menu");
      await menu.waitFor();
      const text = await menu.innerText();
      for (const part of ["Text und Auswahl", "Zahlen", "Weitere", "Laufende Nummer", "Personen und Gruppen", "Summe"])
        expect(text).toContain(part);
      await shoot(tab, "field-type-light-1440");
      await tab.getByRole("menuitem", { name: "Datum" }).click();
      await tab.getByRole("complementary", { name: "Neues Feld" }).waitFor();
      expect(await bar(tab).innerText()).toContain("1 Änderung");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone a field is a page of its own, and its way back returns to the list", async () => {
    const { context, tab, errors } = await openV2(phone, RECHNUNGEN);
    try {
      await field(tab, "Positionen").click();
      const editor = tab.getByRole("complementary", { name: "Positionen" });
      await editor.waitFor();
      await tab.getByRole("list", { name: "Felder" }).waitFor({ state: "hidden" });
      await shoot(tab, "config-positionen-page-light-390");
      await editor.getByRole("link", { name: "Felder" }).click();
      await editor.waitFor({ state: "detached" });
      await tab.getByRole("list", { name: "Felder" }).waitFor({ state: "visible" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

describe("Konfiguration › Felder, read only", () => {
  test("a member who may not manage the base sees the same fields with nothing to change, at 1440 and 390 px", async () => {
    for (const view of [wide, phone]) {
      // on the phone an open field is a page of its own without the head: the list shows the sign there
      const { context, tab, errors } = await openV2(view, `${RECHNUNGEN}?as=read${view === wide ? "&field=positionen" : ""}`);
      try {
        await shoot(tab, `config-read-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        // the sign says it, on the phone too
        const sign = tab.locator(".gv-ro-tag");
        expect(await sign.isVisible()).toBe(true);
        expect(await sign.innerText()).toContain("Nur lesen");
        // nothing to change: no new field, no grip, no field menu, no inputs in the editor, no save bar
        expect(await tab.getByRole("button", { name: /Feld verschieben|verschieben/ }).count()).toBe(0);
        expect(await tab.getByRole("button", { name: /^Feld$/ }).count()).toBe(0);
        expect(await tab.getByRole("region", { name: "Ungespeicherte Änderungen" }).count()).toBe(0);
        expect(errors).toEqual([]);
        if (view !== wide) continue;
        const editor = tab.getByRole("complementary", { name: "Positionen" });
        await editor.waitFor();
        expect(await editor.getByRole("textbox").count()).toBe(0);
        expect(await editor.getByRole("combobox").count()).toBe(0);
        expect(await editor.getByRole("button", { name: /Aktionen|Spalte/ }).count()).toBe(0);
        expect(await words(editor)).toContain("Liste · 5 Spalten · bis 500 Zeilen");
        expect(await words(editor)).toContain("Kaufmännisch");
        expect(await words(editor)).toContain("Geld · EUR · 2 Stellen");
        expect(await tab.getByRole("region", { name: "Ungespeicherte Änderungen" }).count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);
});
