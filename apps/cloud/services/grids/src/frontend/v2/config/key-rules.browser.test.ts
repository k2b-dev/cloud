import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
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
// refusal of the base stands in words at the control it is about. One rule is in the making at a time, and the focus
// goes where a keyboard user expects it.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

const anna = { id: "account:anna" };
const rulesOf = (table: string) => `/app/grids/werkstatt/${table}/konfiguration/regeln`;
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
/** Whether the control has the focus. */
const focused = (control: Locator) => control.evaluate((element) => element === document.activeElement);
/** What assistive technology reads with a control: whether it is invalid, and the words it is described by. */
const said = (control: Locator) =>
  control.evaluate((element) => ({
    invalid: element.getAttribute("aria-invalid"),
    described: (element.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent?.trim())
      .join(" "),
  }));
/** A dry run as the base answers it, with the records that would break the rule. */
const previewOf = (table: string, ids: number[]) => ({
  version: 0,
  steps: [],
  destructive: false,
  blocked: [],
  trashed: [],
  conversions: [],
  violations: ids.length ? [{ table, rows: ids.length, ids }] : [],
  duplicates: [],
});

describe("Regeln › Eindeutig", () => {
  test("a uniqueness rule: the dry run counts repeats, the base's refusals stand at their controls, then it is added and changed", async () => {
    const own = await werkstattEngine();
    const { context, tab, errors } = await openV2(wide, rulesOf("rechnungen"), (tab) => serveWerkstatt(tab, own.engine));
    const stored = () => own.engine.schema.tables.find((t) => t.name === "rechnungen")!.rules.unique;
    const head = tab.getByRole("button", { name: "Regel", exact: true });
    try {
      await tab.getByText("Brutto ist Netto plus USt.").waitFor();
      // the invoices have one date: no period, so the head says why it does not offer an overlap rule
      await head.click();
      const overlap = tab.getByRole("menuitem", { name: /Keine Überschneidung/ });
      expect(await overlap.getAttribute("aria-disabled")).toBe("true");
      await overlap.getByText("Braucht ein Verweisfeld und zwei Datumsfelder mit derselben Zeiteinstellung.").waitFor();
      await tab.keyboard.press("Escape");

      await add(tab, "Eindeutig");
      const editor = tab.getByRole("group", { name: "Eindeutigkeit anlegen" });
      await editor.waitFor();
      // the editor takes the focus on its first control
      const keys = editor.getByRole("combobox", { name: "Felder" });
      expect(await focused(keys)).toBe(true);
      // one rule is in the making at a time: the head cannot start another meanwhile
      expect(await head.isDisabled()).toBe(true);

      // a message longer than the engine keeps, typed before the key: the base is not asked with it (the request's
      // schema would refuse it); the dry run starts once the message is within the limit
      const previews: string[] = [];
      tab.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/tables/rechnungen/rules/preview")) previews.push(request.url());
      });
      const message = editor.getByRole("textbox", { name: "Meldung" });
      await message.fill("a".repeat(501));
      await tagIn(tab, "Kunde");
      await editor.getByText("Höchstens 500 Zeichen.").waitFor();
      await tab.waitForTimeout(600);
      expect(previews).toEqual([]);
      // a customer has many invoices: the dry run counts the repeats, and the rule cannot be added
      await message.fill("Ein Kunde hat eine Rechnung.");
      await editor.getByText(/\d+ Rechnungen wiederholen diese Werte\./).waitFor();
      expect(previews).toHaveLength(1);
      const create = editor.getByRole("button", { name: "Eindeutigkeit anlegen" });
      expect(await create.isDisabled()).toBe(true);

      // "Offen" is worked out on read: the base refuses the key, in words at the fields, which carry them
      await editor.getByRole("button", { name: "Kunde entfernen" }).click();
      await tagIn(tab, "Offen");
      const refusal = "Offen kann nicht Teil eines Schlüssels sein";
      await editor.getByText(refusal, { exact: false }).filter({ visible: true }).waitFor();
      expect(await said(keys)).toMatchObject({ invalid: "true", described: expect.stringContaining(refusal) });
      // a message changes nothing the base refused: typed with pauses, the refusal stays and the base is not asked again
      const asked = previews.length;
      await message.fill("Ein Kunde hat");
      await tab.waitForTimeout(400);
      await message.fill("Ein Kunde hat eine Rechnung pro Tag.");
      await tab.waitForTimeout(400);
      expect(previews).toHaveLength(asked);
      expect(await said(keys)).toMatchObject({ invalid: "true", described: expect.stringContaining(refusal) });

      // the order number is empty everywhere: empty values never repeat, every invoice meets the rule
      await editor.getByRole("button", { name: "Offen entfernen" }).click();
      await tagIn(tab, "Bestellnummer");
      await editor.getByText("Alle 214 Rechnungen erfüllen die Regel.").waitFor();
      // a name another rule of the table has (here the check's) is refused before the base is asked
      const name = editor.getByRole("textbox", { name: "Name" });
      await name.fill("brutto");
      await editor.getByText("Eine andere Regel dieser Tabelle heißt schon so.").waitFor();
      expect(await said(name)).toMatchObject({ invalid: "true" });
      expect(await create.isDisabled()).toBe(true);

      // a name the base refuses (its generated objects collide): corrected, the base is asked again and takes it
      await tab.route("**/tables/rechnungen/rules/preview", (route) =>
        route.fulfill({
          status: 400,
          json: { code: "BAD_INPUT", message: "generated schema object rechnungen_einmal collides; rename the table, field or rule" },
        }),
      );
      await name.fill("einmal");
      await editor.getByText("Dieser Name stößt mit einem anderen Namen der Base zusammen.", { exact: false }).waitFor();
      expect(await said(name)).toMatchObject({ invalid: "true" });
      expect(await create.isDisabled()).toBe(true);
      await tab.unroute("**/tables/rechnungen/rules/preview");
      await name.fill("bestellnummer_einmal");
      await editor.getByText("Alle 214 Rechnungen erfüllen die Regel.").waitFor();
      expect(await said(name)).toMatchObject({ invalid: null });

      // a message longer than the engine keeps is said at the message, and nothing is saved
      await message.fill("a".repeat(501));
      await editor.getByText("Höchstens 500 Zeichen.").waitFor();
      expect(await said(message)).toMatchObject({ invalid: "true", described: "Höchstens 500 Zeichen." });
      expect(await create.isDisabled()).toBe(true);
      // the base was not asked with the long message: the message within the limit asks it again, then the save opens
      await message.fill("Eine Bestellnummer gilt für eine Rechnung.");
      await editor.getByText("Alle 214 Rechnungen erfüllen die Regel.").waitFor();
      await editor.getByRole("button", { name: "Eindeutigkeit anlegen", disabled: false }).waitFor();
      await settled(tab);
      await shoot(tab, "rules-unique-edit-light-1440");
      await create.click();
      await tab.getByText("Nur einmal: Bestellnummer", { exact: true }).waitFor();
      expect(stored()).toEqual([
        { name: "bestellnummer_einmal", fields: ["bestellnummer"], message: "Eine Bestellnummer gilt für eine Rechnung." },
      ]);
      // a new rule saved: the focus is back on the head's "Regel", where it was started
      expect(await focused(head)).toBe(true);

      // changed in place: only invoices that cancel nothing take part
      const actions = tab.getByRole("button", { name: "Aktionen für „Eine Bestellnummer gilt für eine Rechnung.“" });
      await actions.click();
      await tab.getByRole("menuitem", { name: "Bearbeiten" }).click();
      const change = tab.getByRole("group", { name: "Regel speichern" });
      await change.getByRole("button", { name: "Nur wenn …" }).click();
      // a typed value longer than the engine keeps is said at the value
      await pick(tab, "Wenn: Feld", "Bestellnummer");
      await pick(tab, "Wenn: Vergleich", "ist");
      const value = change.getByRole("textbox", { name: "Wenn: Ein Wert" });
      await value.fill("a".repeat(501));
      await change.getByText("Höchstens 500 Zeichen.").waitFor();
      expect(await said(value)).toMatchObject({ invalid: "true", described: "Höchstens 500 Zeichen." });
      expect(await change.getByRole("button", { name: "Regel speichern" }).isDisabled()).toBe(true);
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
      // a rule changed and saved: the focus is back on its row's actions
      expect(await focused(actions)).toBe(true);
      // opened and cancelled by keyboard: the focus comes back to the row's actions too
      await actions.press("Enter");
      await tab.getByRole("menuitem", { name: "Bearbeiten" }).press("Enter");
      await tab.getByRole("group", { name: "Regel speichern" }).getByRole("button", { name: "Abbrechen" }).press("Enter");
      expect(await focused(actions)).toBe(true);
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
  test("an overlap rule: the dry run finds overlapping bookings, a condition releases the cancelled one, refusals stand at the period", async () => {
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
    const third = await own.engine.insert(anna, "termine", {
      kunde: second,
      beginn: "2026-12-08T10:00:00Z",
      ende: "2026-12-08T11:00:00Z",
    });
    const stored = () => own.engine.schema.tables.find((t) => t.name === "termine")!.rules.noOverlap;
    const { context, tab, errors } = await openV2(wide, rulesOf("termine"), (tab) => serveWerkstatt(tab, own.engine));
    const head = tab.getByRole("button", { name: "Regel", exact: true });
    try {
      await tab.getByText("Noch keine Prüfregeln.", { exact: false }).waitFor();
      await add(tab, "Keine Überschneidung");
      const editor = tab.getByRole("group", { name: "Überschneidungsregel anlegen" });
      await editor.waitFor();
      // the period is chosen already: the customer, and the two dates with a time; the focus is on its first control
      const reference = editor.getByRole("combobox", { name: "Je", exact: true });
      const start = editor.getByRole("combobox", { name: "Beginn", exact: true });
      expect(await focused(reference)).toBe(true);
      expect(await reference.textContent()).toContain("Kunde");
      expect(await start.textContent()).toContain("Beginn");
      expect(await editor.getByRole("combobox", { name: "Ende", exact: true }).textContent()).toContain("Ende");
      await editor.getByText("Ein Zeitraum darf genau dann beginnen, wenn ein anderer endet.").waitFor();
      await editor.getByRole("textbox", { name: "Meldung" }).fill("Ein Kunde hat einen Termin zur Zeit.");
      // the two appointments of the first customer overlap: named before anything is saved
      await editor.getByText("2 Termine erfüllen die Regel noch nicht.").waitFor();
      await editor.getByRole("link", { name: "Zeigen" }).waitFor();
      const create = editor.getByRole("button", { name: "Überschneidungsregel anlegen" });
      expect(await create.isDisabled()).toBe(true);

      // a period the base refuses stands at its start, which carries the words; the next change asks again
      await tab.route("**/tables/termine/rules/preview", (route) =>
        route.fulfill({
          status: 400,
          json: { code: "BAD_INPUT", message: "termine rule regel_1 needs two distinct dates with the same time setting" },
        }),
      );
      await editor.getByRole("button", { name: "Nur wenn …" }).click();
      const dates = "Beginn und Ende sind zwei verschiedene Datumsfelder mit derselben Zeiteinstellung.";
      await editor.getByText(dates).waitFor();
      expect(await said(start)).toMatchObject({ invalid: "true", described: dates });
      await tab.unroute("**/tables/termine/rules/preview");

      // only appointments not cancelled take part: every appointment meets the rule
      await pick(tab, "Wenn: Feld", "Abgesagt am");
      await pick(tab, "Wenn: Vergleich", "ist leer");
      await editor.getByText("Alle 3 Termine erfüllen die Regel.").waitFor();
      expect(await said(start)).toMatchObject({ invalid: null });
      await editor.getByRole("textbox", { name: "Name" }).fill("termin_frei");
      await settled(tab);
      await shoot(tab, "rules-overlap-edit-light-1440");
      await create.click();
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
      expect(await focused(head)).toBe(true);

      // changed in place; an appointment booked after the dry run makes the base refuse the save. The green dry run
      // is past: the base is asked again at once and names the appointment, and the rule stays as it was
      const actions = tab.getByRole("button", { name: "Aktionen für „Ein Kunde hat einen Termin zur Zeit.“" });
      await actions.click();
      await tab.getByRole("menuitem", { name: "Bearbeiten" }).click();
      const change = tab.getByRole("group", { name: "Regel speichern" });
      await change.getByRole("textbox", { name: "Meldung" }).fill("Dieser Kunde hat zu der Zeit schon einen Termin.");
      await change.getByText("Alle 3 Termine erfüllen die Regel.").waitFor();
      await tab.route("**/tables/termine/rules", (route) =>
        route.request().method() === "PUT"
          ? route.fulfill({ status: 409, json: { code: "SCHEMA_SCHEMA_ROWS", message: "records would break the new rules" } })
          : route.fallback(),
      );
      await tab.route("**/tables/termine/rules/preview", (route) => route.fulfill({ json: previewOf("termine", [third]) }));
      const save = change.getByRole("button", { name: "Regel speichern" });
      await save.click();
      await change.getByText("1 Termin erfüllt die Regel noch nicht.").waitFor();
      expect(await change.getByText("Alle 3 Termine erfüllen die Regel.").count()).toBe(0);
      expect(await save.isDisabled()).toBe(true);
      expect(stored()![0]!.message).toBe("Ein Kunde hat einen Termin zur Zeit.");
      await settled(tab);
      await shoot(tab, "rules-overlap-refused-light-1440");

      // cancelled: the focus is back on the row's actions; opened again, the base takes the change
      await tab.unroute("**/tables/termine/rules");
      await tab.unroute("**/tables/termine/rules/preview");
      await change.getByRole("button", { name: "Abbrechen" }).click();
      expect(await focused(actions)).toBe(true);
      // a dry run that does not answer says so, and can be asked again at once
      await tab.route("**/tables/termine/rules/preview", (route) => route.fulfill({ status: 503, json: { code: "UNAVAILABLE" } }));
      await actions.click();
      await tab.getByRole("menuitem", { name: "Bearbeiten" }).click();
      await change.getByText("Die gespeicherten Datensätze konnten nicht geprüft werden.").waitFor();
      await change.getByRole("textbox", { name: "Meldung" }).fill("Dieser Kunde hat zu der Zeit schon einen Termin.");
      expect(await save.isDisabled()).toBe(true);
      await tab.unroute("**/tables/termine/rules/preview");
      await change.getByRole("button", { name: "Erneut prüfen" }).click();
      await change.getByText("Alle 3 Termine erfüllen die Regel.").waitFor();
      // while it saves (its answer held back here), the editor holds still: what is typed then cannot get lost
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await tab.route("**/tables/termine/rules", async (route) => {
        if (route.request().method() === "PUT") await held;
        return route.fallback();
      });
      await save.click();
      await change.locator("button:disabled", { hasText: "Abbrechen" }).waitFor();
      expect(await change.getByRole("textbox", { name: "Meldung" }).isDisabled()).toBe(true);
      expect(await change.getByRole("textbox", { name: "Name" }).isDisabled()).toBe(true);
      expect(await change.getByRole("combobox", { name: "Beginn", exact: true }).isDisabled()).toBe(true);
      expect(await change.getByRole("combobox", { name: "Wenn: Feld", exact: true }).isDisabled()).toBe(true);
      release();
      await tab.getByText("Dieser Kunde hat zu der Zeit schon einen Termin.").waitFor();
      await tab.unroute("**/tables/termine/rules");
      expect(stored()![0]!.message).toBe("Dieser Kunde hat zu der Zeit schon einen Termin.");
      expect(await focused(tab.getByRole("button", { name: "Aktionen für „Dieser Kunde hat zu der Zeit schon einen Termin.“" }))).toBe(
        true,
      );
      await settled(tab);
      await shoot(tab, "rules-overlap-light-1440");

      // both kinds side by side: a customer books one appointment per start
      await add(tab, "Eindeutig");
      const unique = tab.getByRole("group", { name: "Eindeutigkeit anlegen" });
      // while it is in the making, the overlap rule cannot be opened for a change, only deleted
      await tab.getByRole("button", { name: "Aktionen für „Dieser Kunde hat zu der Zeit schon einen Termin.“" }).click();
      expect(await tab.getByRole("menuitem", { name: "Bearbeiten" }).getAttribute("aria-disabled")).toBe("true");
      await tab.keyboard.press("Escape");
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
