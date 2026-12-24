import { resolve } from "node:path";
import { sql } from "@k2b/cloud";
import { CodeProjectSourceSchema } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { accounts } from "@k2b/cloud/services";
import { Hono } from "hono";
import { z } from "zod";
import { acceptanceProvider } from "../../../../../scripts/fixtures/code-acceptance-provider";
import { gridsCapabilities } from "./capabilities";
import { app } from "./config";
import { invoicesSchema, sampleLines } from "./engine/engine.test-fixture";
import { applySchema } from "./engine/schema-change";
import { grantBaseAccess, revokeBaseAccess } from "./v2/access";
import { testCaller } from "./v2/access.test-fixture";
import { createBase, openBase, openEngine } from "./v2/bases";
import { deliverChanges } from "./v2/changes";
import { readFile, uploadFile } from "./v2/files";
import { PlatformHost } from "./v2/platform-store";
import { createRecord, getRecord, nextRecordNumber, recordHistory, recordPage, updateRecord } from "./v2/records";
import { receiptsTemplate } from "./v2/templates/belege";
import { installTemplateCode, readTemplateCode } from "./v2/templates/code";
import { TRANSFER_CHUNK_BYTES } from "./v2/transfer-contracts";
import { runTransfer } from "./v2/transfer-jobs";
import { createTransfer, finishTransferUpload, getTransfer, uploadTransferChunk } from "./v2/transfers";

/** App-owned data and real services; the explicit Core acceptance supplies the sandbox and HTTP transport. */
export const provider = acceptanceProvider("grids", gridsCapabilities);
export const meta = app.meta;

/** The shipped template, including its portable source, through normal Grids writes. */
async function templateScenario(
  userId: string,
  examples: boolean,
  template: "rechnungen" | "inventar" | "belege" | "termine" | "projekte" | "crm",
) {
  const user = await accounts.users.get({ id: userId });
  if (!user) throw new Error("Missing template manager");
  const caller = {
    ...testCaller({ actor: { kind: "user", user }, accessSubject: { type: "user", userId } }),
    locale: examples ? "de" : "en",
    ...(template === "termine" ? { timeZone: "Europe/Berlin" } : {}),
  };
  const table = template === "belege" ? "belege" : "rechnungen";
  const recordId = template === "belege" && examples ? "3" : "1";
  const name =
    template === "projekte"
      ? examples
        ? "Projektplanung"
        : "Project planning"
      : template === "crm"
        ? "CRM"
        : template === "termine"
          ? examples
            ? "Buchungen"
            : "Bookings"
          : template === "belege"
            ? examples
              ? "Belege"
              : "Receipts"
            : template === "inventar"
              ? examples
                ? "Inventar"
                : "Inventory"
              : examples
                ? "Rechnungen"
                : "Invoices";
  const made = await createBase(
    { name, template, examples },
    caller,
    template === "termine" ? { clock: () => "2026-12-07T10:00:00Z" } : {},
  );
  if (!made.ok) throw new Error(made.error.message);
  const baseId = made.data.id;
  const engine = await openBase(baseId, caller, "admin");
  if (!engine.ok) throw new Error(engine.error.message);
  const [stored] = await engine.data.store.query("SELECT value FROM grids_meta WHERE key='template_code'");
  if (typeof stored?.value !== "string") throw new Error("Missing template source");
  const source = CodeProjectSourceSchema.parse(JSON.parse(stored.value));
  if (!examples && template === "rechnungen") {
    const customer = await createRecord(baseId, "kunden", { name: "Example customer" }, caller);
    if (!customer.ok) throw new Error(customer.error.message);
    const invoice = await createRecord(
      baseId,
      "rechnungen",
      {
        kunde: customer.data.record.id,
        datum: "2026-12-01",
        positionen: [{ bezeichnung: "Example service", menge: 1000, einzelpreis: 1000000, ust_satz: 1900 }],
      },
      caller,
    );
    if (!invoice.ok) throw new Error(invoice.error.message);
  }
  if (!examples && template === "belege") {
    const sample = receiptsTemplate(caller.locale).exampleFiles![0]!;
    const file = await uploadFile(
      baseId,
      { table, field: "datei", name: sample.name, type: sample.type, body: new Response(Uint8Array.from(sample.bytes)).body },
      caller,
    );
    if (!file.ok) throw new Error(file.error.message);
    const receipt = await createRecord(
      baseId,
      table,
      {
        datei: file.data.ref,
        datum: "2026-12-03",
        lieferant: "Example supplier",
        belegnummer: "CREDIT-001",
        brutto: -11900,
        ust_zeilen: [{ netto: -10000, ust: -1900, ust_satz: 1900 }],
      },
      caller,
    );
    if (!receipt.ok) throw new Error(receipt.error.message);
  }
  const importedIds: string[] = [];
  return {
    baseId,
    source,
    name,
    async seedDunning() {
      const make = async (label: string, due: string | null, final = true) => {
        const made = await createRecord(
          baseId,
          "rechnungen",
          {
            kunde: 1,
            datum: "2026-01-01",
            faellig: due,
            bestellnummer: label,
            positionen: [{ bezeichnung: label, menge: 1000, einzelpreis: 1000000, ust_satz: 1900 }],
            ust: 1900,
            brutto: 11900,
          },
          caller,
        );
        if (!made.ok) throw new Error(made.error.message);
        const record = made.data.record;
        if (final) await engine.data.finalise({ id: "account:" + userId }, "rechnungen", Number(record.id), {});
        return String(record.id);
      };
      const partial = await make("Partial payment", "2026-12-01");
      const reminder = await make("Recorded reminder", "2026-11-28");
      const paid = await make("Paid", "2026-11-01");
      const today = await make("Due today", "2026-12-09");
      const draft = await make("Draft", "2026-11-01", false);
      const missing = await make("No due date", null);
      const reversed = await make("Reversed", "2026-11-01");
      const reversal = await engine.data.reverse({ id: "account:" + userId }, "rechnungen", Number(reversed));
      await engine.data.finalise({ id: "account:" + userId }, "rechnungen", reversal, {});
      for (const [invoice, amount] of [
        [partial, 5000],
        [paid, 11900],
      ] as const) {
        const payment = await createRecord(baseId, "zahlungen", { rechnung: Number(invoice), betrag: amount, datum: "2026-12-02" }, caller);
        if (!payment.ok) throw new Error(payment.error.message);
      }
      const status = await createRecord(
        baseId,
        "mahnstatus",
        {
          rechnung: Number(reminder),
          stufe: examples ? "1. Mahnung" : "First dunning notice",
          naechster_schritt: examples ? "Zahlung mit dem Kunden klären." : "Discuss payment with the customer.",
        },
        caller,
      );
      if (!status.ok) throw new Error(status.error.message);
      return { partial, reminder, paid, today, draft, missing, reversed, reversal: String(reversal) };
    },
    async canRead(visitorId: string) {
      const visitor = await accounts.users.get({ id: visitorId });
      if (!visitor) throw new Error("Missing template visitor");
      return (
        await openBase(
          baseId,
          testCaller({ actor: { kind: "user", user: visitor }, accessSubject: { type: "user", userId: visitorId } }),
          "read",
        )
      ).ok;
    },
    async install(cookie: string) {
      const router = new Hono<AuthContext>();
      router.post("/", async (c) => {
        c.set("actor", caller.actor);
        c.set("accessSubject", caller.accessSubject);
        c.set("credentialKind", caller.actor.kind === "user" ? "session" : "api_key");
        c.set("credentialScopes", caller.actor.kind === "service_account" ? caller.actor.scopes : []);
        return c.json({ installed: await installTemplateCode(c, baseId, name) });
      });
      const response = await router.request("http://grids.test/", { method: "POST", headers: { cookie, "x-cloud-locale": caller.locale } });
      return z.object({ installed: z.boolean() }).parse(await response.json()).installed;
    },
    deliver: () => deliverChanges(baseId),
    async read(readTable = table, record = recordId) {
      const read = await getRecord(baseId, readTable, record, caller);
      if (!read.ok) throw new Error(read.error.message);
      return read.data.record;
    },
    async update(values: Record<string, unknown>, table = template === "belege" ? "belege" : "rechnungen", record = recordId) {
      const current = await getRecord(baseId, table, record, caller);
      if (!current.ok) throw new Error(current.error.message);
      const changed = await updateRecord(baseId, table, record, { revision: Number(current.data.record.revision), values }, caller);
      if (!changed.ok) throw new Error(changed.error.message);
    },
    async insert(table: string, values: Record<string, unknown>) {
      const made = await createRecord(baseId, table, values, caller);
      if (!made.ok) throw new Error(made.error.message);
      return String(made.data.record.id);
    },
    async bookings() {
      const result = await recordPage(baseId, "buchungen", {}, caller);
      if (!result.ok) throw new Error(result.error.message);
      return result.data.rows;
    },
    async loans() {
      const result = await recordPage(baseId, "ausleihen", {}, caller);
      if (!result.ok) throw new Error(result.error.message);
      return result.data.rows;
    },
    recordId,
    async finalize() {
      const current = await getRecord(baseId, table, recordId, caller);
      if (!current.ok) throw new Error(current.error.message);
      const number = await nextRecordNumber(baseId, table, caller);
      if (!number.ok) throw new Error(number.error.message);
      const final = await updateRecord(
        baseId,
        table,
        recordId,
        {
          revision: Number(current.data.record.revision),
          values: { genehmigt_von: "account:" + userId },
          options: { finalize: true, expectNumber: number.data.number },
        },
        caller,
      );
      if (!final.ok) throw new Error(final.error.message);
    },
    async grant(serviceAccountId: string) {
      const grant = await grantBaseAccess({
        baseId,
        principal: { type: "service_account", serviceAccountId },
        permission: template === "belege" || template === "projekte" || template === "crm" ? "read" : "write",
        caller,
      });
      if (!grant.ok) throw new Error(grant.error.message);
      return grant.data.id;
    },
    async revoke(id: string) {
      const revoked = await revokeBaseAccess({ baseId, accessId: id, caller });
      if (!revoked.ok) throw new Error(revoked.error.message);
    },
    async roundTrip() {
      const file = await engine.data.store.exportFile();
      const made = await createTransfer(
        { kind: "import", key: crypto.randomUUID(), name: "Imported template", fileName: "template.sqlite", bytes: file.byteLength },
        caller,
      );
      if (!made.ok) throw new Error(made.error.message);
      for (let offset = 0, part = 0; offset < file.byteLength; offset += TRANSFER_CHUNK_BYTES, part++) {
        const uploaded = await uploadTransferChunk(made.data.id, part, file.subarray(offset, offset + TRANSFER_CHUNK_BYTES), caller);
        if (!uploaded.ok) throw new Error(uploaded.error.message);
      }
      const finished = await finishTransferUpload(made.data.id, caller);
      if (!finished.ok) throw new Error(finished.error.message);
      const previousAppDir = process.env.APP_DIR;
      try {
        process.env.APP_DIR = resolve(import.meta.dir, "..");
        await runTransfer(made.data.id, 1, { signal: AbortSignal.timeout(60000), heartbeat: async () => {} });
      } finally {
        if (previousAppDir === undefined) delete process.env.APP_DIR;
        else process.env.APP_DIR = previousAppDir;
      }
      const result = await getTransfer(made.data.id, caller);
      if (!result.ok || result.data.status !== "ready" || !result.data.baseId) throw new Error(JSON.stringify(result));
      importedIds.push(result.data.baseId);
      const source = await readTemplateCode(result.data.baseId, caller);
      if (!source) throw new Error("Missing imported source");
      return { baseId: result.data.baseId, source };
    },
    async cleanup() {
      const host = new PlatformHost(async () => Number(await app.settings.get("grids.base_bytes")));
      for (const id of [baseId, ...importedIds]) {
        const [row] = await sql<{ object: string | null }[]>`SELECT object FROM grids.bases WHERE id=${id}::uuid`;
        if (row) await host.remove(row.object ?? id);
      }
    },
  };
}

export const createTemplateScenario = (userId: string, examples: boolean, template: "rechnungen" | "belege" = "rechnungen") =>
  templateScenario(userId, examples, template);

export async function createGanttTemplateScenario(userId: string, examples: boolean) {
  const scenario = await templateScenario(userId, examples, "projekte");
  return {
    ...scenario,
    async seed() {
      const project = await scenario.insert("projekte", { name: "A Beispielprojekt" });
      const other = await scenario.insert("projekte", { name: "Z Anderes Projekt" });
      const first = await scenario.insert("aufgaben", {
        name: "Planung abstimmen",
        projekt: Number(project),
        status: examples ? "Erledigt" : "Done",
        start: "2026-12-07",
        faellig: "2026-12-09",
      });
      const second = await scenario.insert("aufgaben", {
        name: "Umsetzung vorbereiten",
        projekt: Number(project),
        status: examples ? "In Arbeit" : "In progress",
        start: "2026-12-10",
        faellig: "2026-12-14",
      });
      await scenario.insert("aufgaben", {
        name: "Abschluss besprechen",
        projekt: Number(project),
        status: examples ? "Geplant" : "Planned",
        start: "2026-12-15",
        faellig: "2026-12-15",
      });
      await scenario.insert("aufgaben", { name: "Noch ohne Termine", projekt: Number(project), status: examples ? "Geplant" : "Planned" });
      await scenario.insert("aufgaben", {
        name: "Aufgabe im anderen Projekt",
        projekt: Number(other),
        status: examples ? "Geplant" : "Planned",
      });
      return { project, first, second };
    },
  };
}

export async function createCrmTemplateScenario(userId: string, examples: boolean) {
  const scenario = await templateScenario(userId, examples, "crm");
  return {
    ...scenario,
    async seed() {
      const company = await scenario.insert("firmen", { name: "Berichtsfirma" });
      for (let i = 0; i < 51; i++)
        await scenario.insert("deals", {
          name: "Berichtsdeal " + String(i).padStart(2, "0"),
          firma: Number(company),
          phase: examples ? "Angebot" : "Proposal",
          wert: 10001,
          wahrscheinlichkeit: 5000,
          abschluss: "2027-01-11",
        });
    },
  };
}

export async function createBookingTemplateScenario(userId: string, otherUserId: string, examples: boolean) {
  const scenario = await templateScenario(userId, examples, "termine");
  const resource = await scenario.insert("ressourcen", { name: examples ? "Planungsraum" : "Planning room" });
  const kind = examples ? "Besprechung" : "Meeting";
  const ownBooking = await scenario.insert("buchungen", {
    ressource: Number(resource),
    person: "account:" + userId,
    zweck: "Own planning",
    beginn: "2027-01-11T09:00:00Z",
    ende: "2027-01-11T10:00:00Z",
    art: kind,
  });
  await scenario.insert("buchungen", {
    ressource: Number(resource),
    person: "account:" + otherUserId,
    zweck: "Private other booking",
    beginn: "2027-01-11T11:00:00Z",
    ende: "2027-01-11T12:00:00Z",
    art: kind,
  });
  return { ...scenario, ownBooking, resource };
}

export async function createInventoryTemplateScenario(userId: string, otherUserId: string, examples: boolean) {
  const scenario = await templateScenario(userId, examples, "inventar");
  let ownLoan: string, otherLoan: string;
  if (examples) {
    otherLoan = "2";
    ownLoan = "3";
    await scenario.update({ person: "account:" + otherUserId }, "ausleihen", otherLoan);
    await scenario.update({ person: "account:" + userId }, "ausleihen", ownLoan);
  } else {
    await scenario.insert("gegenstaende", { name: "Example projector", standort: "Office" });
    await scenario.insert("gegenstaende", { name: "Example drill", standort: "Workshop" });
    await scenario.insert("gegenstaende", { name: "Example folding table", standort: "Storage" });
    otherLoan = await scenario.insert("ausleihen", {
      gegenstand: 1,
      person: "account:" + otherUserId,
      von: "2026-12-07",
      bis: "2026-12-09",
    });
    ownLoan = await scenario.insert("ausleihen", { gegenstand: 2, person: "account:" + userId, von: "2026-12-08", bis: "2026-12-10" });
  }
  return { ...scenario, ownLoan, otherLoan, readLoan: (id: string) => scenario.read("ausleihen", id) };
}

export async function createScenario(userId: string) {
  const user = await accounts.users.get({ id: userId });
  if (!user) throw new Error("Missing invoice manager");
  const caller = testCaller({ actor: { kind: "user" as const, user }, accessSubject: { type: "user" as const, userId } });
  const base = await createBase({ name: "Rechnungen Runtime-Abnahme" }, caller);
  if (!base.ok) throw new Error(base.error.message);
  const baseId = base.data.id;
  const cleanup = async () => {
    // The disposable test database owns directory rows; remove its rsql objects directly.
    // Production purge correctly requires live hold/retention providers absent from this probe.
    await new PlatformHost(async () => Number(await app.settings.get("grids.base_bytes"))).remove(baseId);
  };
  try {
    const opened = await openEngine(baseId);
    if (!opened.ok) throw new Error(opened.error.message);
    await applySchema(opened.data, { id: `account:${userId}` }, invoicesSchema, {
      expectVersion: base.data.schemaVersion,
      backupName: "before-invoices",
    });
    const customer = await createRecord(
      baseId,
      "customer",
      {
        name: "Mia Lindqvist",
        street: "Am Markt 2",
        postal_code: "10115",
        city: "Berlin",
        country: "DE",
      },
      caller,
    );
    if (!customer.ok) throw new Error(customer.error.message);
    const createInvoice = async () => {
      const made = await createRecord(
        baseId,
        "invoice",
        {
          customer_id: customer.data.record.id,
          issue_date: "2026-11-30",
          kind: "invoice",
          lines: sampleLines,
        },
        caller,
      );
      if (!made.ok) throw new Error(made.error.message);
      return String(made.data.record.id);
    };
    return {
      baseId,
      recordId: await createInvoice(),
      createInvoice,
      async read(record: string) {
        const found = await getRecord(baseId, "invoice", record, caller);
        if (!found.ok) throw new Error(found.error.message);
        return found.data.record;
      },
      async history(record: string) {
        const found = await recordHistory(baseId, "invoice", record, { order: "oldest" }, caller);
        if (!found.ok) throw new Error(found.error.message);
        return found.data;
      },
      async file(record: string, field: string) {
        const found = await readFile(baseId, { table: "invoice", record, field }, caller);
        if (!found.ok) throw new Error(found.error.message);
        return { type: found.data.type, text: await new Response(found.data.stream()).text() };
      },
      async nextNumber() {
        const found = await nextRecordNumber(baseId, "invoice", caller);
        if (!found.ok) throw new Error(found.error.message);
        return found.data.number;
      },
      async finalize(record: string, revision: number, expectNumber: string) {
        const result = await updateRecord(
          baseId,
          "invoice",
          record,
          { revision, values: {}, options: { finalize: true, expectNumber } },
          caller,
        );
        return result.ok ? { code: "OK", record: result.data.record } : { code: result.error.code, record: null };
      },
      async update(record: string, revision: number, values: Record<string, unknown>) {
        const changed = await updateRecord(baseId, "invoice", record, { revision, values }, caller);
        if (!changed.ok) throw new Error(changed.error.message);
        return changed.data.record;
      },
      async grant(serviceAccountId: string) {
        const granted = await grantBaseAccess({
          baseId,
          principal: { type: "service_account", serviceAccountId },
          permission: "write",
          caller,
        });
        if (!granted.ok) throw new Error(granted.error.message);
        return granted.data.id;
      },
      async revoke(accessId: string) {
        const revoked = await revokeBaseAccess({ baseId, accessId, caller });
        if (!revoked.ok) throw new Error(revoked.error.message);
      },
      deliver: () => deliverChanges(baseId),
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** These sources are checked, bundled and executed by the production runner, never imported by the host. */
const calculations = String.raw`import { app, owner, core, pdf, CodeError } from "@sdk";
import { money } from "@k2b/stdlib";
import { einvoice } from "@k2b/stdlib/finance";

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error("Expected a scaled integer");
  return value;
}
function decimal(value: unknown, scale: number): string {
  const n = integer(value);
  const digits = String(Math.abs(n)).padStart(scale + 1, "0");
  return (n < 0 ? "-" : "") + digits.slice(0, -scale) + "." + digits.slice(-scale);
}
async function compute(recordId: string) {
  const { data: { record } } = await owner.record.read({ table: "invoice", record: recordId });
  if (record.state === "final") return "final";
  const lines = record.lines;
  if (!Array.isArray(lines)) throw new Error("Expected invoice lines");
  const calculated = einvoice.calculate(lines.map((line, i) => {
    if (!line || typeof line !== "object" || typeof line.description !== "string") throw new Error("Invalid invoice line");
    return { id: String(i + 1), name: line.description, quantity: decimal(line.qty, 3), unitPrice: decimal(line.unit_price, 4), taxRate: decimal(line.vat_rate, 2), unitCode: "C62" as const };
  }));
  if (!calculated.ok) throw new Error(calculated.error.message);
  const vat = money.fromDecimal(calculated.data.taxAmount, { currency: "EUR" }).amount;
  const gross = money.fromDecimal(calculated.data.grossAmount, { currency: "EUR" }).amount;
  if (record.vat_total === vat && record.gross_total === gross) return "unchanged";
  await owner.record.update({ table: "invoice", record: recordId, revision: integer(record.revision), values: { vat_total: vat, gross_total: gross }, idempotencyKey: "vat:" + recordId + ":" + record.revision });
  return "written";
}
`;
export const vatProject = {
  "code.ts":
    calculations +
    String.raw`
app.on("grids.record.saved", async event => {
  if (event.data.table === "invoice") await compute(String(event.data.record));
});
app.get("/invoices/:record", async c => c.json(await owner.record.read({ table: "invoice", record: c.req.param("record") })));
export default app;
`,
};

export const invoiceProject = {
  "code.ts":
    calculations +
    String.raw`
app.post("/invoices/:record", async c => {
  const recordId = c.req.param("record");
  try {
    await compute(recordId);
    const { data: { record } } = await owner.record.read({ table: "invoice", record: recordId });
    const { data: { number } } = await owner.record.nextNumber({ table: "invoice" });
    const lines = record.lines;
    if (!Array.isArray(lines)) throw new Error("Expected invoice lines");
    const xml = einvoice.serialize({
      kind: "invoice", number, invoiceDate: "2026-11-30", dueDate: "2026-12-14", currency: "EUR",
      seller: { name: "Example Seller GmbH", vatId: "DE123456789", address: { line1: "Hauptstrasse 1", city: "Ulm", postalCode: "89073", countryCode: "DE" } },
      buyer: { name: "Mia Lindqvist", vatId: "DE987654321", address: { line1: "Am Markt 2", city: "Berlin", postalCode: "10115", countryCode: "DE" } },
      buyerReference: "ACCEPTANCE", payment: { iban: "DE89370400440532013000", accountName: "Example Seller GmbH" },
      lines: lines.map((line, i) => {
        if (!line || typeof line !== "object" || typeof line.description !== "string") throw new Error("Invalid invoice line");
        return { id: String(i + 1), name: line.description, quantity: decimal(line.qty, 3), unitPrice: decimal(line.unit_price, 4), taxRate: decimal(line.vat_rate, 2), unitCode: "C62" as const };
      }),
    }, { format: "zugferd-2.5-en16931" });
    if (!xml.ok) throw new Error(xml.error.message);
    const pdfFile = await pdf.render({ name: "invoice.pdf", html: "<!doctype html><html><body><h1>" + number + "</h1><p>257.87 EUR</p></body></html>" });
    const xmlFile = await core.file.text.fromText.v1({ name: "invoice.xml", mediaType: "application/xml", text: xml.data.xml });
    const pdfReceipt = await owner.file.upload({ table: "invoice", field: "pdf", file: pdfFile, idempotencyKey: "pdf:" + recordId });
    const xmlReceipt = await owner.file.upload({ table: "invoice", field: "einvoice", file: xmlFile, idempotencyKey: "xml:" + recordId });
    if (!pdfReceipt.file || !xmlReceipt.file) throw new Error("Missing uploaded file");
    const result = await owner.record.update({ table: "invoice", record: recordId, revision: integer(record.revision),
      values: { pdf: pdfReceipt.file.ref, einvoice: xmlReceipt.file.ref }, idempotencyKey: "files:" + recordId + ":" + record.revision });
    return c.json(result);
  } catch (error) {
    if (error instanceof CodeError) return c.json({ code: error.code }, error.status === 409 ? 409 : 403);
    throw error;
  }
});
export default app;
`,
};
