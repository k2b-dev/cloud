import { einvoice } from "@k2b/stdlib/finance";
import type { Actor, ChangeType, GridsBase } from "./base";
import type { BaseSchema } from "./model";
import { applySchema } from "./schema-change";

export const anna: Actor = { id: "account:anna" };
export const ben: Actor = { id: "account:ben" };

/** Conversion regressions exercise the supported whole-schema writer. */
export function convertField(base: GridsBase, actor: Actor, step: ChangeType, opts: { backupName: string }) {
  const next = {
    ...base.schema,
    tables: base.schema.tables.map((table) =>
      table.name === step.table
        ? {
            ...table,
            fields: table.fields.map((field) => (field.name === step.field ? { ...step.to, name: field.name, label: field.label } : field)),
          }
        : table,
    ),
  };
  return applySchema(base, actor, next, { ...opts, expectVersion: base.schema.version });
}

/** Frozen clock: one second per call from a fixed instant. */
export function frozenClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 10, 29, 12, 0, tick++)).toISOString();
}

/** Seeded PRNG (mulberry32) so property runs are reproducible. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Line = { description: string; qty: number; unit_price: number; vat_rate: number };

/** Canonical decimal string with two places -> cents. */
export const cents = (s: string) => Number(s.replace(".", ""));

/** Scaled integer -> canonical decimal string. */
export function dec(value: number, scale: number): string {
  const neg = value < 0;
  const s = String(Math.abs(value)).padStart(scale + 1, "0");
  const out = scale ? `${s.slice(0, -scale)}.${s.slice(-scale)}` : s;
  return neg ? `-${out}` : out;
}

/** Oracle: @k2b/stdlib finance computes the same invoice in EN 16931 order. */
export function stdlibTotals(lines: Line[]) {
  const r = einvoice.calculate(
    lines.map((l, i) => ({
      id: String(i + 1),
      name: l.description,
      quantity: dec(l.qty, 3),
      unitPrice: dec(l.unit_price, 4),
      unitCode: "C62" as const,
      taxRate: dec(l.vat_rate, 2),
    })),
  );
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.data;
}

export const sampleLines: Line[] = [
  // 2.5 h × 84.0336 € = 210.084 € -> 210.08 €
  { description: "Beratung Netzwerk", qty: 2500, unit_price: 840336, vat_rate: 1900 },
  // 3 × 0.3333 € = 0.9999 € -> 1.00 €
  { description: "Kabelbinder", qty: 3000, unit_price: 3333, vat_rate: 1900 },
  // 1.25 kg × 4.99 € = 6.2375 € -> 6.24 €
  { description: "Kaffee (Büro)", qty: 1250, unit_price: 49900, vat_rate: 700 },
];

/** The example base of the proof: customers, invoices with lines, payments. */
export const invoicesSchema: BaseSchema = {
  version: 1,
  tables: [
    {
      name: "customer",
      label: "Kunden",
      fields: [
        { name: "name", type: "text", required: true, maxLength: 200 },
        { name: "email", type: "text", unique: true, maxLength: 320 },
        { name: "discount", type: "text", label: "Rabatt (Freitext, wird Dezimal)" },
        { name: "street", type: "text", maxLength: 200 },
        { name: "postal_code", type: "text", maxLength: 20 },
        { name: "city", type: "text", maxLength: 100 },
        { name: "country", type: "text", maxLength: 2 },
        { name: "vat_id", type: "text", maxLength: 40 },
      ],
      rules: { search: ["name", "email"] },
    },
    {
      name: "invoice",
      label: "Rechnungen",
      fields: [
        { name: "number", type: "sequence", prefix: "RE-2026-", width: 5 },
        { name: "customer_id", type: "reference", table: "customer", required: true },
        { name: "issue_date", type: "date", required: true },
        { name: "kind", type: "select", options: ["invoice", "reversal"], required: true },
        { name: "reverses_id", type: "reference", table: "invoice" },
        { name: "order_ref", type: "text", label: "Bestellnummer", maxLength: 100 },
        { name: "assignees", type: "person", label: "Zuständig", multiple: true },
        { name: "pdf", type: "file", label: "PDF" },
        { name: "einvoice", type: "file", label: "E-Rechnung" },
        {
          name: "lines",
          type: "list",
          maxItems: 500,
          search: ["description"],
          fields: [
            { name: "description", type: "text", required: true, maxLength: 500 },
            { name: "qty", type: "decimal", scale: 3, required: true },
            { name: "unit_price", type: "money", currency: "EUR", scale: 4, required: true },
            { name: "vat_rate", type: "decimal", scale: 2, unit: "%", required: true },
            {
              name: "net",
              type: "money",
              currency: "EUR",
              rounding: "half-up",
              formula: { op: "mul", args: [{ ref: "qty" }, { ref: "unit_price" }] },
            },
          ],
        },
        { name: "net_total", type: "sum", list: "lines", of: "net", currency: "EUR" },
        // USt and Brutto are plain money fields. The Code page "Rechnung ausstellen" fills them
        // from @k2b/stdlib's per-rate calculation (EN 16931 BR-CO-17) when it finalises.
        { name: "vat_total", type: "money", currency: "EUR", label: "USt" },
        { name: "gross_total", type: "money", currency: "EUR", label: "Brutto" },
        { name: "paid_total", type: "refsum", table: "payment", ref: "invoice_id", of: "amount", currency: "EUR" },
        {
          name: "open_total",
          type: "money",
          currency: "EUR",
          formula: { op: "sub", args: [{ ref: "gross_total" }, { ref: "paid_total" }] },
        },
      ],
      rules: {
        finalise: { sequenceField: "number", requires: ["vat_total", "gross_total", "pdf", "einvoice"] },
        reversal: { negate: ["net_total", "vat_total", "gross_total"], invert: { list: "lines", column: "qty" } },
        checks: [
          // A draft may briefly carry USt/Brutto for older lines until the automation runs again; a final record never.
          {
            name: "gross",
            when: {
              op: "or",
              args: [
                { op: "draft" },
                { op: "eq", args: [{ ref: "gross_total" }, { op: "add", args: [{ ref: "net_total" }, { ref: "vat_total" }] }] },
              ],
            },
            message: "Brutto ist Netto plus USt.",
          },
          {
            name: "reversal_kind",
            when: {
              op: "or",
              args: [
                {
                  op: "and",
                  args: [
                    { op: "eq", args: [{ ref: "kind" }, { text: "reversal" }] },
                    { op: "not", arg: { op: "empty", ref: "reverses_id" } },
                  ],
                },
                {
                  op: "and",
                  args: [
                    { op: "ne", args: [{ ref: "kind" }, { text: "reversal" }] },
                    { op: "empty", ref: "reverses_id" },
                  ],
                },
              ],
            },
            message: "Nur Stornos verweisen auf eine Rechnung",
          },
        ],
        search: ["number"],
      },
    },
    {
      name: "payment",
      label: "Zahlungen",
      fields: [
        { name: "invoice_id", type: "reference", table: "invoice", required: true },
        { name: "amount", type: "money", currency: "EUR", required: true },
        { name: "paid_on", type: "date", required: true },
      ],
      rules: {
        checks: [
          { name: "amount", when: { op: "ne", args: [{ ref: "amount" }, { const: "0" }] }, message: "Eine Zahlung hat einen Betrag." },
        ],
      },
    },
  ],
};
