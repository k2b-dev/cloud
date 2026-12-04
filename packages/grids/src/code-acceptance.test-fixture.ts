import { accounts } from "@k2b/cloud/services";
import { acceptanceProvider } from "../../../scripts/fixtures/code-acceptance-provider";
import { gridsCapabilities } from "./capabilities";
import { app } from "./config";
import { invoicesSchema, sampleLines } from "./engine/engine.test-fixture";
import { applySchema } from "./engine/schema-change";
import { grantBaseAccess, revokeBaseAccess } from "./v2/access";
import { createBase, deleteBase, getTrashedBase, openEngine, purgeBase } from "./v2/bases";
import { deliverChanges } from "./v2/changes";
import { createRecord, getRecord, recordHistory, updateRecord } from "./v2/records";

/** App-owned data and real services; the explicit Core acceptance supplies the sandbox and HTTP transport. */
export const provider = acceptanceProvider("grids", gridsCapabilities);
export const meta = app.meta;

export async function createScenario(userId: string) {
  const user = await accounts.users.get({ id: userId });
  if (!user) throw new Error("Missing invoice manager");
  const caller = { actor: { kind: "user" as const, user }, accessSubject: { type: "user" as const, userId } };
  const base = await createBase({ name: "Rechnungen Runtime-Abnahme" }, caller);
  if (!base.ok) throw new Error(base.error.message);
  const baseId = base.data.id;
  const cleanup = async () => {
    const deleted = await deleteBase(baseId, caller);
    if (!deleted.ok) throw new Error(deleted.error.message);
    const trash = await getTrashedBase(baseId, caller);
    if (!trash.ok) throw new Error(trash.error.message);
    const purged = await purgeBase(baseId, { deletionId: trash.data.deletion.deletionId }, caller);
    if (!purged.ok) throw new Error(purged.error.message);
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
export const vatProject = {
  "code.ts": String.raw`import { app, owner } from "@sdk";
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
  const { data: { record } } = await owner.v2.record.read({ table: "invoice", record: recordId });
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
  await owner.v2.record.update({ table: "invoice", record: recordId, revision: integer(record.revision), values: { vat_total: vat, gross_total: gross }, idempotencyKey: "vat:" + recordId + ":" + record.revision });
  return "written";
}
app.on("grids.v2_record.saved", async event => {
  if (event.data.table === "invoice") await compute(String(event.data.record));
});
app.get("/invoices/:record", async c => c.json(await owner.v2.record.read({ table: "invoice", record: c.req.param("record") })));
export default app;
`,
};
