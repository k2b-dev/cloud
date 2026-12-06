/** Checked as Code, never executed by Grids. `owner` binds again when a base is imported. */
export const INVOICE_SOURCE = `import { app, owner, html, CodeError } from "@sdk";
import { money } from "@k2b/stdlib";
import { einvoice } from "@k2b/stdlib/finance";

// Set the groups allowed to prepare invoices before switching this page on.
// Empty denies every visitor. The automation separately needs this Code's explicit Edit grant on the base.
const allowedGroupIds: string[] = [];
app.use(async (c, next) => {
  if (!c.user?.groupIds.some(id => allowedGroupIds.includes(id)))
    return c.json({ error: "Ask the base manager to configure access to this page." }, 403);
  return next();
});

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error("Expected a scaled integer");
  return value;
}
function decimal(value: unknown, scale: number): string {
  const n = integer(value);
  const digits = String(Math.abs(n)).padStart(scale + 1, "0");
  return (n < 0 ? "-" : "") + digits.slice(0, -scale) + "." + digits.slice(-scale);
}
function totals(record: Record<string, unknown>) {
  if (!Array.isArray(record.positionen)) throw new Error("Expected invoice lines");
  if (!record.positionen.length) return { ust: null, brutto: null };
  const calculated = einvoice.calculate(record.positionen.map((line, i) => {
    if (!line || typeof line !== "object" || typeof line.bezeichnung !== "string") throw new Error("Invalid invoice line");
    return { id: String(i + 1), name: line.bezeichnung, quantity: decimal(line.menge, 3),
      unitPrice: decimal(line.einzelpreis, 4), taxRate: decimal(line.ust_satz, 2), unitCode: "C62" as const };
  }));
  if (!calculated.ok) throw new Error(calculated.error.message);
  if (calculated.data.netAmount !== decimal(record.netto, 2)) throw new Error("Invoice net differs from line totals");
  return { ust: money.fromDecimal(calculated.data.taxAmount, { currency: "EUR" }).amount,
    brutto: money.fromDecimal(calculated.data.grossAmount, { currency: "EUR" }).amount };
}
async function prepare(recordId: string) {
  const { data: { record } } = await owner.v2.record.read({ table: "rechnungen", record: recordId });
  if (record.state === "final") return "Already issued";
  const wanted = totals(record);
  if (record.ust === wanted.ust && record.brutto === wanted.brutto) return "Amounts are up to date";
  await owner.v2.record.update({ table: "rechnungen", record: recordId, revision: integer(record.revision), values: wanted,
    idempotencyKey: "invoice-vat:" + recordId + ":" + record.revision });
  return "Amounts prepared";
}
app.on("grids.v2_record.saved", async event => {
  if (event.data.table === "rechnungen") await prepare(String(event.data.record));
});

const euro = new Intl.NumberFormat("en", { style: "currency", currency: "EUR" });
const amount = (value: unknown) => typeof value === "number" ? euro.format(value / 100) : "—";
app.get("/", async c => {
  const raw = c.req.query("offset") ?? "0";
  const offset = Number(raw);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) return c.json({ error: "Invalid page" }, 400);
  const { data } = await owner.v2.records.list({ table: "rechnungen", limit: 50, offset });
  return html\`<title>Prepare invoices</title><main class="page">
    <h1>Prepare invoices</h1><p>Code calculates VAT and gross amounts. Review and issue each invoice yourself in Grids.</p>
    <section class="section"><h2>Invoices</h2>
    \${data.rows.length ? html\`<table class="table"><thead><tr><th>Invoice</th><th>Status</th><th class="num">Gross</th></tr></thead>
      <tbody>\${data.rows.map(row => html\`<tr><td><a href="/invoices/\${String(row.id)}">\${String(row.nr ?? row.bestellnummer ?? row.id)}</a></td>
        <td>\${row.state === "final" ? "Issued" : "Draft"}</td><td class="num">\${amount(row.brutto)}</td></tr>\`)}</tbody></table>\`
      : html\`<p>No invoices yet. Create a draft in Grids, then return here.</p>\`}
    \${offset > 0 ? html\`<a href="/?offset=\${Math.max(0, offset - 50)}">Previous</a>\` : ""}
    \${offset + data.rows.length < data.matching && offset + 50 <= 100000 ? html\`<a href="/?offset=\${offset + 50}">Next</a>\` : ""}
    </section></main>\`;
});
app.get("/invoices/:record", async c => {
  const { data: { record } } = await owner.v2.record.read({ table: "rechnungen", record: c.req.param("record") });
  const wanted = totals(record);
  return html\`<title>Prepare invoice</title><main class="page"><h1>\${String(record.nr ?? record.bestellnummer ?? "Draft invoice")}</h1>
    <p>Net: \${amount(record.netto)} · VAT: \${amount(wanted.ust)} · Gross: \${amount(wanted.brutto)}</p>
    <p>Preparation saves the amounts. Review the invoice in Grids before you issue it.</p>
    \${record.state === "final" ? html\`<p>This invoice is already issued.</p>\` : html\`<form method="post" action="/invoices/\${String(record.id)}">
      <button class="btn primary">Prepare amounts</button></form>\`}
    <p><a href="/">All invoices</a></p></main>\`;
});
app.post("/invoices/:record", async c => {
  try {
    await prepare(c.req.param("record"));
    return c.redirect("/invoices/" + c.req.param("record"));
  } catch (error) {
    if (error instanceof CodeError) return c.json({ error: error.message, code: error.code }, error.status);
    throw error;
  }
});
export default app;
`;
