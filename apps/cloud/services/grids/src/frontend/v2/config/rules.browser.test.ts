import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
import { rulesAnswer, serveWerkstatt, werkstattEngine } from "../_fixtures/werkstatt-engine";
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

// The tab "Regeln" of a table's configuration (mockup cloud-dev/grids-v2-neu v20, part 4 C) on a real engine: the
// table's checks as sentences, a new check with its dry run against the stored records, deleting a check, and the
// finalising settings saved as a new schema version.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

type Calls = { method: string; path: string; body: unknown }[];
const RULES = "/app/grids/werkstatt/rechnungen/konfiguration/regeln";
const pick = async (tab: Page, combobox: string, option: string) => {
  await tab.getByRole("combobox", { name: combobox, exact: true }).click();
  await tab.getByRole("option", { name: option, exact: true }).click();
};
const REQUIRES = "Pflicht beim Finalisieren";
/** Turns one field of a multiple select on or off: its list stays open while one picks, so Escape closes it. */
const toggle = async (tab: Page, combobox: string, option: string) => {
  await pick(tab, combobox, option);
  await tab.keyboard.press("Escape");
  await tab.getByRole("listbox").waitFor({ state: "hidden" });
};

describe("Regeln", () => {
  test("a table's checks read as sentences; a new check runs against the stored records before it is added", async () => {
    const own = await werkstattEngine();
    const calls: Calls = [];
    const { context, tab, errors } = await openV2(wide, RULES, (tab) => serveWerkstatt(tab, own.engine, calls));
    try {
      // the invoices' check: drafts pass, a finalised invoice's Brutto is Netto plus USt
      await tab.getByText("Brutto ist Netto plus USt.").waitFor();
      await tab.getByText("nicht finalisiert oder Brutto = Netto + USt", { exact: true }).waitFor();
      await tab.getByText("Alle 214 Rechnungen erfüllen die Regel.").first().waitFor();
      await settled(tab);
      await shoot(tab, "rules-light-1440");
      await expectClean(tab);
      expect(await axeViolations(tab)).toEqual([]);

      // a check every invoice breaks: the dry run counts them and the check cannot be added
      // opening the editor moves nothing in the head: the button stays in its place, only no longer pressable
      const add = tab.getByRole("button", { name: "Regel", exact: true });
      // the page's main action, as "+ Feld" is on the fields page (mockup cloud/grids-v2-gesamt v3)
      expect(await add.getAttribute("data-variant")).toBe("primary");
      const heading = tab.getByRole("heading", { level: 1 });
      const before = [await heading.boundingBox(), await add.boundingBox()];
      await add.click();
      await tab.getByRole("menuitem", { name: "Prüfregel" }).click();
      await tab.getByRole("group", { name: "Regel anlegen" }).waitFor();
      await settled(tab);
      expect([await heading.boundingBox(), await add.boundingBox()]).toEqual(before);
      expect(await add.isDisabled()).toBe(true);
      await pick(tab, "Regel: Feld", "Bestellnummer");
      await pick(tab, "Regel: Vergleich", "ist nicht leer");
      await tab.getByRole("textbox", { name: "Meldung" }).fill("Jede Rechnung braucht eine Bestellnummer.");
      await tab.getByText("214 Rechnungen erfüllen die Regel noch nicht.").waitFor();
      expect(await tab.getByRole("button", { name: "Regel anlegen" }).isDisabled()).toBe(true);
      await settled(tab);
      await shoot(tab, "rules-edit-failing-light-1440");

      // only if a Bestellnummer is given, it is not "?": every invoice meets it, and it is added
      await tab.getByRole("button", { name: "Nur wenn …" }).click();
      await pick(tab, "Wenn: Feld", "Bestellnummer");
      await pick(tab, "Wenn: Vergleich", "ist nicht leer");
      await pick(tab, "dann: Feld", "Bestellnummer");
      await pick(tab, "dann: Vergleich", "ist nicht");
      await tab.getByRole("textbox", { name: "dann: Ein Wert" }).fill("?");
      await tab.getByRole("textbox", { name: "Meldung" }).fill("Eine Bestellnummer ist mehr als ein Fragezeichen.");
      await tab.getByText("Alle 214 Rechnungen erfüllen die Regel.").nth(1).waitFor();
      // while the check saves (its answer held back here), the editor holds still: its controls and "Abbrechen" are
      // disabled and no other rule opens; the answer then closes this editor
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await tab.route("**/tables/rechnungen/rules", async (route) => {
        if (route.request().method() === "PUT") await held;
        return route.fallback();
      });
      const editing = tab.getByRole("group", { name: "Regel anlegen" });
      await tab.getByRole("button", { name: "Regel anlegen" }).click();
      await editing.locator("button:disabled", { hasText: "Abbrechen" }).waitFor();
      expect(await editing.getByRole("textbox", { name: "Meldung" }).isDisabled()).toBe(true);
      expect(await editing.getByRole("combobox", { name: "dann: Feld", exact: true }).isDisabled()).toBe(true);
      expect(await editing.getByRole("button", { name: "Ohne Bedingung" }).isDisabled()).toBe(true);
      expect(await add.isDisabled()).toBe(true);
      release();
      await tab.getByText("Wenn Bestellnummer ist nicht leer, dann Bestellnummer ist nicht „?“", { exact: true }).waitFor();
      await tab.unroute("**/tables/rechnungen/rules");
      expect(await add.isDisabled()).toBe(false);
      const checks = own.engine.schema.tables.find((t) => t.name === "rechnungen")!.rules.checks!;
      expect(checks.at(-1)).toEqual({
        name: "regel_1",
        message: "Eine Bestellnummer ist mehr als ein Fragezeichen.",
        when: {
          op: "or",
          args: [
            { op: "not", arg: { op: "not", arg: { op: "empty", ref: "bestellnummer" } } },
            { op: "ne", args: [{ ref: "bestellnummer" }, { text: "?" }] },
          ],
        },
      });
      // the engine holds the invoices to it now
      expect(calls.filter((call) => call.method === "PUT")).toHaveLength(1);

      // deleting it asks first, then saves the rules without it
      await tab.getByRole("button", { name: "Aktionen für „Eine Bestellnummer ist mehr als ein Fragezeichen.“" }).click();
      await tab.getByRole("menuitem", { name: "Löschen" }).click();
      await tab
        .getByRole("alertdialog", { name: "Regel „Eine Bestellnummer ist mehr als ein Fragezeichen.“ löschen?" })
        .getByRole("button", { name: "Löschen" })
        .click();
      await tab.getByText("Eine Bestellnummer ist mehr als ein Fragezeichen.").waitFor({ state: "detached" });
      expect(own.engine.schema.tables.find((t) => t.name === "rechnungen")!.rules.checks).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("finalising: its number and what it requires are saved together as a new schema version", async () => {
    const own = await werkstattEngine();
    const next = await own.engine.nextNumber("rechnungen");
    const { context, tab, errors } = await openV2(wide, RULES, (tab) => serveWerkstatt(tab, own.engine));
    try {
      await tab.getByText(`Als Nächstes kommt ${next}.`, { exact: false }).waitFor();
      expect(await tab.getByRole("checkbox", { name: "Finalisieren erlauben" }).isChecked()).toBe(true);
      // what the engine always refuses is not offered: finalising stays on, its number field stays, and the tab says why
      expect(await tab.getByRole("checkbox", { name: "Finalisieren erlauben" }).isDisabled()).toBe(true);
      await tab.getByText("Eine Tabelle, deren Datensätze finalisiert werden, bleibt das.").waitFor();
      expect(await tab.getByRole("combobox", { name: "Nummer", exact: true }).isDisabled()).toBe(true);
      await tab.getByText("Der Nummernkreis finalisierter Datensätze bleibt derselbe.").waitFor();
      // the number names its sequence with its format, as in the mockup
      expect(await tab.getByRole("combobox", { name: "Nummer", exact: true }).textContent()).toContain("Nr. · Format RE-2026-#####");

      // what is required is one line of words in the order of the fields, as in the mockup
      const requires = tab.getByRole("combobox", { name: REQUIRES, exact: true });
      expect(await requires.textContent()).toContain("USt, Brutto");
      // a field the finalised invoices lack: the dry run names them before anything is saved
      const bar = tab.getByRole("region", { name: "Ungespeicherte Änderungen" });
      await toggle(tab, REQUIRES, "Bestellnummer");
      await bar.getByRole("button", { name: "Speichern" }).click();
      await tab.getByText("211 Rechnungen erfüllen diese Einstellungen nicht.").waitFor();
      expect(own.engine.schema.tables.find((t) => t.name === "rechnungen")!.rules.finalise?.requires).toEqual(["ust", "brutto"]);
      await toggle(tab, REQUIRES, "Bestellnummer");

      // Brutto is no longer required to finalise
      await toggle(tab, REQUIRES, "Brutto");
      expect(await requires.textContent()).toContain("USt");
      await bar.waitFor();
      await settled(tab);
      await shoot(tab, "rules-finalise-light-1440");
      await bar.getByRole("button", { name: "Speichern" }).click();
      await bar.waitFor({ state: "hidden" });
      expect(own.engine.schema.tables.find((t) => t.name === "rechnungen")!.rules.finalise).toEqual({
        sequenceField: "nr",
        requires: ["ust"],
      });

      // a refusal of the base is worded by its code: stored records that break the rules are no "changed meanwhile"
      await tab.route("**/tables/rechnungen/rules", (route) =>
        route.request().method() === "PUT"
          ? route.fulfill({ status: 409, json: { code: "SCHEMA_SCHEMA_ROWS", message: "records would break the new rules" } })
          : route.fallback(),
      );
      await toggle(tab, REQUIRES, "USt");
      await bar.getByRole("button", { name: "Speichern" }).click();
      await tab.getByText("Gespeicherte Datensätze erfüllen diese Regeln nicht. Korrigiere sie zuerst.").waitFor();
      expect(await tab.getByText("inzwischen geändert", { exact: false }).filter({ visible: true }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a check deleted while the finalising settings run their dry run does not come back with their save", async () => {
    const own = await werkstattEngine();
    const { context, tab, errors } = await openV2(wide, RULES, (tab) => serveWerkstatt(tab, own.engine));
    try {
      // the base runs the dry run of the finalising settings at once (their version is current then); its answer
      // reaches the page only when the test lets it
      let answer = () => {};
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      await tab.route("**/rules/preview", async (route) => {
        const run = await rulesAnswer(own.engine, "POST", "rechnungen", true, JSON.parse(route.request().postData()!));
        await answered;
        await route.fulfill({ status: run.status, json: run.json });
      });
      await toggle(tab, REQUIRES, "Brutto");
      const bar = tab.getByRole("region", { name: "Ungespeicherte Änderungen" });
      await bar.getByRole("button", { name: "Speichern" }).click();
      // meanwhile the table's check is deleted and saved
      await tab.getByRole("button", { name: "Aktionen für „Brutto ist Netto plus USt.“" }).click();
      await tab.getByRole("menuitem", { name: "Löschen" }).click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
      await tab.getByText("Brutto ist Netto plus USt.").waitFor({ state: "detached" });
      // the settings' save was made against the version before: the base refuses it, the check stays deleted
      answer();
      await tab.getByText("Die Tabelle hat sich inzwischen geändert.", { exact: false }).waitFor();
      const rules = own.engine.schema.tables.find((t) => t.name === "rechnungen")!.rules;
      expect([rules.checks ?? [], rules.finalise?.requires]).toEqual([[], ["ust", "brutto"]]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a check in the making is unsaved: leaving the tab asks first, and staying keeps it", async () => {
    const own = await werkstattEngine();
    const { context, tab, errors } = await openV2(wide, RULES, (tab) => serveWerkstatt(tab, own.engine));
    try {
      await tab.getByRole("button", { name: "Regel", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Prüfregel" }).click();
      await tab.getByRole("textbox", { name: "Meldung" }).fill("Noch nicht fertig.");
      // here the tab's link loads the next page as a document: the browser asks first, and staying keeps the check
      // (inside Cloud a page swap asks with the dialog of protectUnsavedInput, which @k2b/ssr tests)
      const asked = new Promise<string>((resolve) =>
        tab.once("dialog", (dialog) => {
          resolve(dialog.type());
          void dialog.dismiss();
        }),
      );
      await tab.getByRole("link", { name: "Felder", exact: false }).first().click({ noWaitAfter: true });
      expect(await asked).toBe("beforeunload");
      expect(await tab.getByRole("textbox", { name: "Meldung" }).inputValue()).toBe("Noch nicht fertig.");
      expect(new URL(tab.url()).pathname).toBe(RULES);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone the tab is one sentence: tables are set up on a computer", async () => {
    const own = await werkstattEngine();
    const { context, tab, errors } = await openV2(phone, RULES, (tab) => serveWerkstatt(tab, own.engine));
    try {
      await tab.getByText("Tabellen richtest du am Computer ein").waitFor();
      await settled(tab);
      await shoot(tab, "rules-phone-light-390");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
