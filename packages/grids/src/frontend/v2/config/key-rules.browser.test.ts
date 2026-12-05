import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../ui/test/browser";
import { applySchema } from "../../../engine/schema-change";
import { serveWerkstatt, werkstattEngine } from "../_fixtures/werkstatt-engine";
import {
  axeViolations,
  buildV2Browser,
  expectClean,
  openV2,
  shoot,
  startV2Browser,
  stopV2Browser,
  v2BuildMs,
  wide,
} from "../v2.browser-fixture";

// The rules that compare records with each other in the tab "Regeln" (Grids v2 slice 11), on a real engine: a
// combination of values once (`unique`) and periods that do not overlap for the same reference (`noOverlap`). Each is
// added from the head's "Regel", runs against the stored records before it is saved, is changed in place, and a
// refusal of the base stands in words at the part of the rule it is about.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

const anna = { id: "account:anna" };
const rulesOf = (table: string) => `/app/grids/v2/werkstatt/${table}/konfiguration/regeln`;
const pick = async (tab: Page, combobox: string, option: string) => {
  await tab.getByRole("combobox", { name: combobox, exact: true }).click();
  await tab.getByRole("option", { name: option, exact: true }).click();
};
/** Opens the head's "Regel" and chooses a kind. */
const add = async (tab: Page, kind: string) => {
  await tab.getByRole("button", { name: "Regel", exact: true }).click();
  await tab.getByRole("menuitem", { name: kind }).click();
};
const tagIn = async (tab: Page, name: string) => {
  const input = tab.getByRole("combobox", { name: "Felder" });
  await input.fill(name);
  await input.press("Enter");
  // the list closes as the focus moves on, as a person goes on to the next part
  await input.press("Tab");
};

describe("Regeln › Eindeutig", () => {
  test("a uniqueness rule: the dry run counts repeated values, the base's refusal stands at the fields, then it is added and changed", async () => {
    const own = await werkstattEngine();
    const { context, tab, errors } = await openV2(wide, rulesOf("rechnungen"), (tab) => serveWerkstatt(tab, own.engine));
    const stored = () => own.engine.schema.tables.find((t) => t.name === "rechnungen")!.rules.unique;
    try {
      await tab.getByText("Brutto ist Netto plus USt.").waitFor();
      // the invoices have one date: no period, so the head says why it does not offer an overlap rule
      await tab.getByRole("button", { name: "Regel", exact: true }).click();
      const overlap = tab.getByRole("menuitem", { name: /Keine Überschneidung/ });
      expect(await overlap.getAttribute("aria-disabled")).toBe("true");
      await overlap.getByText("Braucht ein Verweisfeld und zwei Datumsfelder mit derselben Zeiteinstellung.").waitFor();
      await tab.keyboard.press("Escape");

      await add(tab, "Eindeutig");
      const editor = tab.getByRole("group", { name: "Eindeutigkeit anlegen" });
      await editor.waitFor();
      // a customer has many invoices: the dry run counts the repeats, and the rule cannot be added
      await tagIn(tab, "Kunde");
      await editor.getByText(/\d+ Rechnungen wiederholen diese Werte\./).waitFor();
      await editor.getByRole("textbox", { name: "Meldung" }).fill("Ein Kunde hat eine Rechnung.");
      expect(await editor.getByRole("button", { name: "Eindeutigkeit anlegen" }).isDisabled()).toBe(true);

      // "Offen" is worked out on read: the base refuses the key, in words at the fields
      await editor.getByRole("button", { name: "Kunde entfernen" }).click();
      await tagIn(tab, "Offen");
      await editor.getByText("Offen kann nicht Teil eines Schlüssels sein", { exact: false }).filter({ visible: true }).waitFor();
      expect(await editor.getByRole("combobox", { name: "Felder" }).getAttribute("aria-invalid")).toBe("true");

      // the order number is empty everywhere: empty values never repeat, every invoice meets the rule
      await editor.getByRole("button", { name: "Offen entfernen" }).click();
      await tagIn(tab, "Bestellnummer");
      await editor.getByText("Alle 214 Rechnungen erfüllen die Regel.").waitFor();
      // a name another rule of the table has (here the check's) is refused before the base is asked
      const name = editor.getByRole("textbox", { name: "Name" });
      await name.fill("brutto");
      await editor.getByText("Eine andere Regel dieser Tabelle heißt schon so.").waitFor();
      expect(await name.getAttribute("aria-invalid")).toBe("true");
      expect(await editor.getByRole("button", { name: "Eindeutigkeit anlegen" }).isDisabled()).toBe(true);
      await name.fill("bestellnummer_einmal");
      await editor.getByRole("textbox", { name: "Meldung" }).fill("Eine Bestellnummer gilt für eine Rechnung.");
      await editor.getByText("Alle 214 Rechnungen erfüllen die Regel.").waitFor();
      await settled(tab);
      await shoot(tab, "rules-unique-edit-light-1440");
      await editor.getByRole("button", { name: "Eindeutigkeit anlegen" }).click();
      await tab.getByText("Nur einmal: Bestellnummer", { exact: true }).waitFor();
      expect(stored()).toEqual([
        { name: "bestellnummer_einmal", fields: ["bestellnummer"], message: "Eine Bestellnummer gilt für eine Rechnung." },
      ]);

      // changed in place: only invoices that cancel nothing take part
      await tab.getByRole("button", { name: "Aktionen für „Eine Bestellnummer gilt für eine Rechnung.“" }).click();
      await tab.getByRole("menuitem", { name: "Bearbeiten" }).click();
      const change = tab.getByRole("group", { name: "Regel speichern" });
      await change.getByRole("button", { name: "Nur wenn …" }).click();
      await pick(tab, "Wenn: Feld", "Storno zu");
      await pick(tab, "Wenn: Vergleich", "ist leer");
      await change.getByText("Alle 214 Rechnungen erfüllen die Regel.").waitFor();
      await change.getByRole("button", { name: "Regel speichern" }).click();
      await tab.getByText("Wenn Storno zu ist leer, dann nur einmal: Bestellnummer", { exact: true }).waitFor();
      expect(stored()).toEqual([
        {
          name: "bestellnummer_einmal",
          fields: ["bestellnummer"],
          when: { op: "empty", ref: "reverses_id" },
          message: "Eine Bestellnummer gilt für eine Rechnung.",
        },
      ]);
      await settled(tab);
      await shoot(tab, "rules-unique-light-1440");
      await expectClean(tab);
      expect(await axeViolations(tab)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);
});

describe("Regeln › Keine Überschneidung", () => {
  test("an overlap rule: the dry run finds overlapping bookings, a condition releases the cancelled one, and a refused save stands at its fields", async () => {
    const own = await werkstattEngine();
    // appointments of the customers: two of the same customer overlap, the later one is cancelled
    const schema = own.engine.schema;
    await applySchema(
      own.engine,
      anna,
      {
        ...schema,
        tables: [
          ...schema.tables,
          {
            name: "termine",
            label: "Termine",
            record: "Termin",
            fields: [
              { name: "kunde", label: "Kunde", type: "reference", table: "kunden" },
              { name: "beginn", label: "Beginn", type: "date", time: true },
              { name: "ende", label: "Ende", type: "date", time: true },
              { name: "abgesagt_am", label: "Abgesagt am", type: "date" },
            ],
            rules: {},
          },
        ],
      },
      { expectVersion: schema.version, backupName: "vor Terminen" },
    );
    const [first, second] = (await own.engine.store.query("SELECT id FROM kunden ORDER BY id LIMIT 2")).map((row) => Number(row.id));
    await own.engine.insert(anna, "termine", { kunde: first, beginn: "2026-12-08T10:00:00Z", ende: "2026-12-08T11:00:00Z" });
    await own.engine.insert(anna, "termine", {
      kunde: first,
      beginn: "2026-12-08T10:30:00Z",
      ende: "2026-12-08T11:30:00Z",
      abgesagt_am: "2026-12-07",
    });
    await own.engine.insert(anna, "termine", { kunde: second, beginn: "2026-12-08T10:00:00Z", ende: "2026-12-08T11:00:00Z" });
    const stored = () => own.engine.schema.tables.find((t) => t.name === "termine")!.rules.noOverlap;
    const { context, tab, errors } = await openV2(wide, rulesOf("termine"), (tab) => serveWerkstatt(tab, own.engine));
    try {
      await tab.getByText("Noch keine Prüfregeln.", { exact: false }).waitFor();
      await add(tab, "Keine Überschneidung");
      const editor = tab.getByRole("group", { name: "Überschneidungsregel anlegen" });
      await editor.waitFor();
      // the period is chosen already: the customer, and the two dates with a time
      expect(await editor.getByRole("combobox", { name: "Je", exact: true }).textContent()).toContain("Kunde");
      expect(await editor.getByRole("combobox", { name: "Beginn", exact: true }).textContent()).toContain("Beginn");
      expect(await editor.getByRole("combobox", { name: "Ende", exact: true }).textContent()).toContain("Ende");
      await editor.getByText("Ein Zeitraum darf genau dann beginnen, wenn ein anderer endet.").waitFor();
      await editor.getByRole("textbox", { name: "Meldung" }).fill("Ein Kunde hat einen Termin zur Zeit.");
      // the two appointments of the first customer overlap: named before anything is saved
      await editor.getByText("2 Termine erfüllen die Regel noch nicht.").waitFor();
      await editor.getByRole("link", { name: "Zeigen" }).waitFor();
      expect(await editor.getByRole("button", { name: "Überschneidungsregel anlegen" }).isDisabled()).toBe(true);

      // only appointments not cancelled take part: every appointment meets the rule
      await editor.getByRole("button", { name: "Nur wenn …" }).click();
      await pick(tab, "Wenn: Feld", "Abgesagt am");
      await pick(tab, "Wenn: Vergleich", "ist leer");
      await editor.getByText("Alle 3 Termine erfüllen die Regel.").waitFor();
      await editor.getByRole("textbox", { name: "Name" }).fill("termin_frei");
      await settled(tab);
      await shoot(tab, "rules-overlap-edit-light-1440");
      await editor.getByRole("button", { name: "Überschneidungsregel anlegen" }).click();
      await tab.getByText("Wenn Abgesagt am ist leer, dann überschneiden sich je Kunde Beginn bis Ende nicht", { exact: true }).waitFor();
      expect(stored()).toEqual([
        {
          name: "termin_frei",
          reference: "kunde",
          start: "beginn",
          end: "ende",
          when: { op: "empty", ref: "abgesagt_am" },
          message: "Ein Kunde hat einen Termin zur Zeit.",
        },
      ]);

      // changed in place; an appointment booked after the dry run makes the base refuse the save: in words at the
      // fields, and the rule stays as it was
      await tab.getByRole("button", { name: "Aktionen für „Ein Kunde hat einen Termin zur Zeit.“" }).click();
      await tab.getByRole("menuitem", { name: "Bearbeiten" }).click();
      const change = tab.getByRole("group", { name: "Regel speichern" });
      await change.getByRole("textbox", { name: "Meldung" }).fill("Dieser Kunde hat zu der Zeit schon einen Termin.");
      await change.getByText("Alle 3 Termine erfüllen die Regel.").waitFor();
      await tab.route("**/tables/termine/rules", (route) =>
        route.request().method() === "PUT"
          ? route.fulfill({ status: 409, json: { code: "SCHEMA_SCHEMA_ROWS", message: "records would break the new rules" } })
          : route.fallback(),
      );
      await change.getByRole("button", { name: "Regel speichern" }).click();
      await change.getByRole("alert").getByText("Gespeicherte Datensätze überschneiden sich. Korrigiere sie zuerst.").waitFor();
      expect(stored()![0]!.message).toBe("Ein Kunde hat einen Termin zur Zeit.");
      await settled(tab);
      await shoot(tab, "rules-overlap-refused-light-1440");

      // once the base takes it, the rule is saved with its new message
      await tab.unroute("**/tables/termine/rules");
      await change.getByRole("button", { name: "Regel speichern" }).click();
      await tab.getByText("Dieser Kunde hat zu der Zeit schon einen Termin.").waitFor();
      expect(stored()![0]!.message).toBe("Dieser Kunde hat zu der Zeit schon einen Termin.");
      await settled(tab);
      await shoot(tab, "rules-overlap-light-1440");

      // both kinds side by side: a customer books one appointment per start
      await add(tab, "Eindeutig");
      const unique = tab.getByRole("group", { name: "Eindeutigkeit anlegen" });
      await tagIn(tab, "Kunde");
      await tagIn(tab, "Beginn");
      await unique.getByRole("textbox", { name: "Meldung" }).fill("Ein Kunde bucht einen Beginn nur einmal.");
      await unique.getByText("Alle 3 Termine erfüllen die Regel.").waitFor();
      await unique.getByRole("button", { name: "Eindeutigkeit anlegen" }).click();
      await tab.getByText("Nur einmal: Kunde und Beginn", { exact: true }).waitFor();
      await settled(tab);
      await shoot(tab, "rules-both-light-1440");
      await expectClean(tab);
      expect(await axeViolations(tab)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);
});
