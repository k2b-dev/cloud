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

const RECHNUNGEN = "/app/grids/werkstatt/rechnungen/konfiguration";
const KUNDEN = "/app/grids/werkstatt/kunden/konfiguration";
/** A choice's tint as the chip gets it: the palette colour in light, its light step in dark (`bases/identity.ts`). */
const BLUE = "light-dark(#2563eb, #60a5fa)";
const EMERALD = "light-dark(#047857, #34d399)";

const bar = (tab: Page) => tab.getByRole("region", { name: "Ungespeicherte Änderungen" });
const field = (tab: Page, name: string) => tab.getByRole("link", { name: new RegExp(`^${name}\\b`) });
/** Text as a person reads it: the narrow spaces of numbers and units as plain spaces. */
const words = async (locator: { innerText: () => Promise<string> }) => (await locator.innerText()).replace(/[\u00a0\u202f]/g, " ");

describe("Konfiguration › Felder", () => {
  // the configuration is a desktop task (03.12.): the phone shows one sentence (see the last test)
  test("keeps the v2 rules and axe at 1440 px, with a field open and without", async () => {
    for (const view of [wide])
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

  test("long editor labels stay inside their label column", async () => {
    for (const view of [wide]) {
      const { context, tab, errors } = await openV2(view, `${RECHNUNGEN}?field=positionen`);
      try {
        const label = tab.locator(".gv-ef-l").first();
        await label.evaluate((element) => {
          element.textContent = "W".repeat(60);
        });
        expect(
          await label.evaluate((element) => {
            const box = element.getBoundingClientRect();
            const control = element.nextElementSibling!.getBoundingClientRect();
            const text = document.createRange();
            text.selectNodeContents(element);
            const drawn = text.getBoundingClientRect();
            return drawn.right <= box.right + 0.5 && (box.right <= control.left + 0.5 || box.bottom <= control.top + 0.5);
          }),
        ).toBe(true);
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
      await field(tab, "Datum").click();
      const panel = tab.getByRole("complementary", { name: "Datum" });
      await panel.waitFor();
      // The shell leaves an inset outside the pane. The separator runs to the pane's own lower edge.
      expect(
        await panel.evaluate((el) => el.closest(".k2-scroll")!.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom),
      ).toBeLessThanOrEqual(1);
      await tab.goBack();
      await panel.waitFor({ state: "detached" });
      await field(tab, "Positionen").click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("field") === "positionen");
      const editor = tab.getByRole("complementary", { name: "Positionen" });
      await editor.waitFor();
      expect(await editor.innerText()).toContain("Spalte „Netto“");
      expect(await words(editor)).toContain("2,500 × 84,0336 € = 210,084 € → 210,08 €");
      expect(await words(editor)).toContain("3,000 × 0,3333 € = 0,9999 € → 1,00 €");
      // the stored rows belong to the saved formula: an edited one shows no example, the saved one again
      const formula = editor.getByRole("textbox", { name: "Formel" });
      await formula.fill("Menge + Einzelpreis");
      await editor.locator(".gv-example").waitFor({ state: "detached" });
      await formula.fill("Menge × Einzelpreis");
      await editor.locator(".gv-example").waitFor();
      await tab.goBack();
      await editor.waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a computed money factor keeps its currency in the example", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids/werkstatt/angebote/konfiguration?field=posten");
    try {
      const editor = tab.getByRole("complementary", { name: "Posten" });
      await editor.waitFor();
      await editor.getByRole("button", { name: "Netto", exact: true }).click();
      await editor.getByText("Spalte „Netto“").waitFor();
      expect(await words(editor)).toContain("2,000 × 9,45 € = 18,90 € → 18,90 €");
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
      expect(await dialog.locator(".gv-safe").count()).toBe(0);
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      await dialog.waitFor({ state: "detached" });
      expect(await bar(tab).innerText()).toContain("1 Änderung");
      expect(await bar(tab).getByRole("alert").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("field removal never promises unchanged values", async () => {
    const { context, tab } = await openV2(wide, `${KUNDEN}?field=rabatt`);
    try {
      await tab.getByRole("button", { name: "Aktionen für Rabatt" }).click();
      await tab.getByRole("menuitem", { name: "Feld löschen" }).click();
      await tab
        .getByRole("alertdialog")
        .getByRole("button", { name: /löschen/i })
        .click();
      await bar(tab).getByRole("button", { name: "Vorschau" }).click();
      const confirmation = tab.getByRole("dialog");
      expect(await confirmation.innerText()).toContain("gespeicherten Werte dieses Felds werden gelöscht");
      expect(await confirmation.innerText()).not.toContain("Kein gespeicherter Wert");
    } finally {
      await context.close();
    }
  }, 60000);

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

  test("discard resets the open column's unit without leaving the editor", async () => {
    const { context, tab } = await openV2(wide, `${RECHNUNGEN}?field=positionen`);
    try {
      const editor = tab.getByRole("complementary", { name: "Positionen" });
      await editor.getByRole("button", { name: "Menge", exact: true }).click();
      const unit = editor.getByRole("textbox", { name: "Einheit" });
      await unit.fill("kg");
      await bar(tab).getByRole("button", { name: "Verwerfen" }).click();
      expect(await unit.inputValue()).toBe("");
    } finally {
      await context.close();
    }
  }, 30000);

  test("a new list column takes focus and becomes a selectable source for a sum", async () => {
    const { context, tab } = await openV2(wide, `${RECHNUNGEN}?field=positionen`);
    try {
      const editor = tab.getByRole("complementary", { name: "Positionen" });
      await editor.getByRole("button", { name: "Spalte", exact: true }).click();
      const name = editor.getByRole("textbox", { name: "Spaltenname" });
      expect(await name.evaluate((el) => el === document.activeElement)).toBe(true);
      await name.fill("Tage");
      await editor.getByRole("combobox", { name: "Typ ändern" }).click();
      await tab.getByRole("option", { name: "Dezimal" }).click();
      await tab.getByRole("button", { name: "Feld", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Summe", exact: true }).click();
      await tab.getByRole("combobox").first().click();
      await tab.getByRole("option", { name: "Positionen" }).click();
      await tab.getByRole("combobox", { name: "Spalte" }).click();
      await tab.getByRole("option", { name: "Tage" }).click();
      expect(await tab.getByRole("combobox", { name: "Spalte" }).innerText()).toContain("Tage");
    } finally {
      await context.close();
    }
  }, 60000);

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

  test("a control keeps its focus and its node while the field changes: the editor's rows are made once per field", async () => {
    const { context, tab, errors } = await openV2(wide, `${RECHNUNGEN}?field=positionen`);
    try {
      const editor = tab.getByRole("complementary", { name: "Positionen" });
      for (const label of ["Name", "Formel"]) {
        const input = editor.getByRole("textbox", { name: label, exact: true });
        const typed = `${await input.inputValue()}  `;
        await input.evaluate((element) => element.setAttribute("data-kept", ""));
        await input.focus();
        await tab.keyboard.press("End");
        // two keys: a control made again after the first would lose the second
        await tab.keyboard.type("  ");
        await settled(tab);
        expect(await input.inputValue()).toBe(typed);
        expect(await tab.evaluate(() => document.activeElement?.hasAttribute("data-kept"))).toBe(true);
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an option takes a colour of the palette by keyboard, without a shift; the saved version keeps it", async () => {
    const { context, tab, errors } = await openV2(wide, `${KUNDEN}?field=zahlungsart`);
    try {
      const editor = tab.getByRole("complementary", { name: "Zahlungsart" });
      const button = (choice: string) => editor.getByRole("button", { name: `Farbe von ${choice}` });
      const swatches = (choice: string) => tab.getByRole("listbox", { name: `Farbe von ${choice}` });
      const chip = (choice: string) => editor.locator("[data-k2-part=Chip]", { hasText: choice });
      const line = (choice: string) => editor.locator(".gv-ef-color", { hasText: choice });
      // an option without a colour shows as plain words, as in the table and the record: no chip, no tint
      const tint = async (choice: string) =>
        (await chip(choice).count()) ? chip(choice).evaluate((element) => (element as HTMLElement).style.getPropertyValue("--k2-c")) : "";
      const none = (choice: string) => swatches(choice).getByRole("option", { name: "Keine Farbe" });
      const active = () => tab.evaluate(() => document.activeElement?.getAttribute("aria-label"));
      expect(await tint("Karte")).toBe("");
      expect(await line("Karte").innerText()).toBe("Karte");
      const before = await line("Bar").boundingBox();
      // the label stands on the line of the first option, as a label of a form does
      const [label, first] = await Promise.all([
        editor.locator(".gv-ef-l", { hasText: "Farben" }).boundingBox(),
        editor.locator(".gv-ef-color").first().boundingBox(),
      ]);
      expect(label && first && Math.abs(label.y + label.height / 2 - (first.y + first.height / 2))).toBeLessThanOrEqual(1);
      // by keyboard: Enter opens the panel on the chosen swatch ("Keine Farbe" first, chosen while there is no colour),
      // the arrows move, Enter picks; the panel closes and gives the focus back to its button, and the chip shows it
      await button("Karte").focus();
      await tab.keyboard.press("Enter");
      await swatches("Karte").waitFor();
      // "Keine Farbe" and the platform's nine colours in one row on the panel's text edge, and no own colour to type
      expect(await swatches("Karte").getByRole("option").filter({ visible: true }).count()).toBe(10);
      const rows = await swatches("Karte")
        .getByRole("option")
        .evaluateAll((options) => new Set(options.map((option) => Math.round(option.getBoundingClientRect().top))).size);
      expect(rows).toBe(1);
      expect(await swatches("Karte").getByRole("option").first().getAttribute("aria-label")).toBe("Keine Farbe");
      expect(await none("Karte").getAttribute("aria-selected")).toBe("true");
      expect(await none("Karte").getAttribute("title")).toBe("Keine Farbe");
      expect(await tab.getByRole("textbox", { name: "Farbcode" }).count()).toBe(0);
      const panel = tab.locator("[data-k2-part=Popover]").filter({ visible: true });
      // the row starts where the title's words start and keeps at least that inset at the right
      const edges = await panel.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const words = document.createRange();
        words.selectNodeContents(element.querySelector(".k2-pop-title") ?? element);
        const row = element.querySelector(".k2-color-swatches")?.getBoundingClientRect();
        return row
          ? { start: Math.round(row.left - words.getBoundingClientRect().left), left: row.left - box.left, right: box.right - row.right }
          : undefined;
      });
      expect(edges && [edges.start, edges.right >= edges.left]).toEqual([0, true]);
      // the swatches are one row: nothing stands above them but the title
      expect(await panel.locator(".k2-pop-body > *").filter({ visible: true }).count()).toBe(1);
      expect(await active()).toBe("Keine Farbe");
      await tab.keyboard.press("ArrowRight");
      // the palette's tones are named by their colour
      expect(await active()).toBe("Blau");
      await tab.keyboard.press("Enter");
      await swatches("Karte").waitFor({ state: "hidden" });
      expect(await active()).toBe("Farbe von Karte");
      expect(await tint("Karte")).toBe(BLUE);
      await button("Bar").focus();
      await tab.keyboard.press("Enter");
      await swatches("Bar").waitFor();
      await tab.keyboard.press("ArrowRight");
      await tab.keyboard.press("ArrowRight");
      await settled(tab);
      await shoot(tab, "config-option-colors-light-1440");
      expect(await axeViolations(tab, "[data-k2-part=Popover]")).toEqual([]);
      await tab.keyboard.press("Enter");
      await swatches("Bar").waitFor({ state: "hidden" });
      await settled(tab);
      expect([await tint("Karte"), await tint("Bar"), await tint("Überweisung")]).toEqual([BLUE, EMERALD, ""]);
      // a colour turns the words into a chip, never changing the line's height or the lines under it
      expect((await line("Bar").boundingBox())?.height).toBe(before?.height);
      expect((await line("Bar").boundingBox())?.y).toBe(before?.y);
      expect(await bar(tab).innerText()).toContain("1 Änderung");
      await shoot(tab, "config-option-colors-picked-light-1440");
      await expectClean(tab);
      expect(await axeViolations(tab)).toEqual([]);
      await bar(tab).getByRole("button", { name: "Vorschau" }).click();
      const dialog = tab.getByRole("dialog", { name: "„Zahlungsart“ ändert sich" });
      await dialog.waitFor();
      expect(await dialog.innerText()).toContain("Kein gespeicherter Wert ändert sich.");
      await dialog.getByRole("button", { name: "Ändern" }).click();
      await dialog.waitFor({ state: "detached" });
      await tab.getByText("Version 5 gespeichert").waitFor();
      await bar(tab).waitFor({ state: "detached" });
      expect([await tint("Karte"), await tint("Bar")]).toEqual([BLUE, EMERALD]);
      // "Keine Farbe" takes the colour away again, by keyboard too: the panel opens on the chosen colour, Home goes to
      // "Keine Farbe", Enter picks; the option shows as plain words, and the saved version keeps that
      await button("Karte").focus();
      await tab.keyboard.press("Enter");
      await swatches("Karte").waitFor();
      expect(await active()).toBe("Blau");
      expect(await none("Karte").getAttribute("aria-selected")).toBe("false");
      await tab.keyboard.press("Home");
      expect(await active()).toBe("Keine Farbe");
      await settled(tab);
      await shoot(tab, "config-option-colors-none-light-1440");
      await tab.keyboard.press("Enter");
      await swatches("Karte").waitFor({ state: "hidden" });
      expect([await tint("Karte"), await tint("Bar")]).toEqual(["", EMERALD]);
      expect(await line("Karte").innerText()).toBe("Karte");
      expect(await bar(tab).innerText()).toContain("1 Änderung");
      await bar(tab).getByRole("button", { name: "Vorschau" }).click();
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Ändern" }).click();
      await dialog.waitFor({ state: "detached" });
      await tab.getByText("Version 6 gespeichert").waitFor();
      await bar(tab).waitFor({ state: "detached" });
      expect([await tint("Karte"), await tint("Bar")]).toEqual(["", EMERALD]);
      // the chips in the dark: the colour mixes with the dark surface and stays readable
      await tab.emulateMedia({ colorScheme: "dark" });
      await tab.evaluate(
        () => document.documentElement.classList.replace("light", "dark") || document.documentElement.classList.add("dark"),
      );
      await settled(tab);
      await shoot(tab, "config-option-colors-dark-1440");
      expect(await axeViolations(tab)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone the configuration is one sentence: tables are set up on a computer (03.12.)", async () => {
    const { context, tab, errors } = await openV2(phone, RECHNUNGEN);
    try {
      await tab.getByRole("heading", { name: "Tabellen richtest du am Computer ein" }).waitFor();
      await tab.getByText("Auf dem Telefon arbeitest du mit den Datensätzen.", { exact: false }).waitFor();
      // the way back to the records, as the mockup's "Zur Tabelle"
      expect(await tab.getByRole("link", { name: "Zur Tabelle" }).getAttribute("href")).toMatch(/^\/app\/grids\/[^/]+\/[^/]+$/);
      await tab.getByRole("list", { name: "Felder" }).waitFor({ state: "hidden" });
      await shoot(tab, "config-phone-light-390");
      // a tab still being built says the same sentence and nothing else
      await tab.goto(`${tab.url().split("?")[0]}/regeln`);
      await tab.getByText("Tabellen richtest du am Computer ein").waitFor();
      await settled(tab);
      expect(await tab.getByText("Dieser Bereich entsteht noch.").filter({ visible: true }).count()).toBe(0);
      await shoot(tab, "config-pending-phone-light-390");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
