import type { MoneyRounding } from "@k2b/stdlib";

/** Rounding is a field setting. Same names as @k2b/stdlib money. */
export type Rounding = MoneyRounding;

/**
 * Exact numbers are scaled integers: a decimal with scale 3 stores 1.5 as 1500.
 * Money stores minor units by default (scale = currency digits); a price field
 * may keep more digits (scale 4) and is rounded when a formula targets cents.
 */
export type Formula =
  | { ref: string }
  | { const: string }
  | { op: "add" | "sub" | "mul"; args: Formula[] }
  | { op: "div"; args: [Formula, Formula] }
  | { op: "if"; cond: Formula; then: Formula; else: Formula }
  | { op: "gt" | "eq"; args: [Formula, Formula] }
  | { op: "min" | "max"; args: Formula[] };

type Base = { name: string; label?: string; required?: boolean };
export type ScalarField =
  | (Base & { type: "text"; maxLength?: number; unique?: boolean })
  | (Base & { type: "integer"; min?: number })
  | (Base & { type: "decimal"; scale: number; unit?: string; rounding?: Rounding; min?: string; formula?: Formula })
  | (Base & { type: "money"; currency: string; scale?: number; rounding?: Rounding; formula?: Formula })
  | (Base & { type: "date" })
  | (Base & { type: "select"; options: string[] });

export type ListField = Extract<ScalarField, { type: "text" | "integer" | "decimal" | "money" | "select" }>;

export type Field =
  | ScalarField
  | (Base & { type: "reference"; table: string })
  /** Plain principal ids (account:<id>, group:<id>); no cascade when Cloud deletes one. */
  | (Base & { type: "person"; multiple?: boolean })
  /** A stored file reference; Grids keeps files, Code generates them. */
  | (Base & { type: "file" })
  /** Gapless per table, assigned at finalisation. */
  | (Base & { type: "sequence"; prefix: string; width: number })
  /** Embedded list with a declared row schema, e.g. invoice lines. */
  | (Base & { type: "list"; fields: ListField[]; maxItems: number; search?: string[] })
  /** Summe: sum of a list column, optionally grouped (VAT per rate) into a computed list. */
  | (Base & { type: "sum"; list: string; of: string; currency?: string; scale?: number })
  /** Summe über Verweis: sum of a column of the rows that point here, kept current on every child write. */
  | (Base & { type: "refsum"; table: string; ref: string; of: string; currency?: string; scale?: number })
  | (Base & {
      type: "grouped";
      list: string;
      by: string;
      sum: string;
      /** Per-group formula column, e.g. VAT = basis × rate / 100. */
      fields: ListField[];
    });

export type TableRules = {
  /** Finalising is an explicit action; new records start unfinalised. Finalised records are locked by trigger; the sequence field is assigned on finalise. */
  finalise?: { sequenceField: string; requires?: string[] };
  /** Corrections of finalised records are new records that negate these fields; invert names the input that flips sign. */
  reversal?: { negate: string[]; invert: { list: string; column: string } };
  /** Cross-field rules that hold for every write path (SQL CHECK). */
  checks?: { name: string; sql: string; message: string }[];
  search?: string[];
};

export type Table = { name: string; label: string; fields: Field[]; rules: TableRules };
export type BaseSchema = { version: number; tables: Table[] };

export const currencyDigits = (currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits!;
export const scaleOf = (f: Field | ListField): number =>
  f.type === "decimal"
    ? f.scale
    : f.type === "money"
      ? (f.scale ?? currencyDigits(f.currency))
      : f.type === "sum" || f.type === "refsum"
        ? (f.scale ?? (f.currency ? currencyDigits(f.currency) : 0))
        : 0;

/** The invoices proof base: customer, invoice with embedded line items, VAT per rate. */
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
        {
          name: "vat_groups",
          type: "grouped",
          list: "lines",
          by: "vat_rate",
          sum: "net",
          fields: [
            { name: "vat_rate", type: "decimal", scale: 2 },
            { name: "basis", type: "money", currency: "EUR" },
            {
              name: "vat",
              type: "money",
              currency: "EUR",
              rounding: "half-up",
              formula: { op: "div", args: [{ op: "mul", args: [{ ref: "basis" }, { ref: "vat_rate" }] }, { const: "100" }] },
            },
          ],
        },
        { name: "net_total", type: "sum", list: "lines", of: "net", currency: "EUR" },
        { name: "vat_total", type: "sum", list: "vat_groups", of: "vat", currency: "EUR" },
        {
          name: "gross_total",
          type: "money",
          currency: "EUR",
          formula: { op: "add", args: [{ ref: "net_total" }, { ref: "vat_total" }] },
        },
        { name: "paid_total", type: "refsum", table: "payment", ref: "invoice_id", of: "amount", currency: "EUR" },
        {
          name: "open_total",
          type: "money",
          currency: "EUR",
          formula: { op: "sub", args: [{ ref: "gross_total" }, { ref: "paid_total" }] },
        },
      ],
      rules: {
        finalise: { sequenceField: "number", requires: ["pdf", "einvoice"] },
        reversal: { negate: ["net_total", "vat_total", "gross_total"], invert: { list: "lines", column: "qty" } },
        checks: [
          {
            name: "reversal_kind",
            sql: "(kind = 'reversal') = (reverses_id IS NOT NULL)",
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
      rules: { checks: [{ name: "amount", sql: "amount <> 0", message: "Eine Zahlung hat einen Betrag." }] },
    },
  ],
};

/** Formula fields that read a Summe über Verweis are computed on read from stored values (O(1) per row). */
export const readTime = (t: Table, f: Field): boolean =>
  "formula" in f &&
  !!f.formula &&
  JSON.stringify(f.formula).includes('"ref"') &&
  t.fields.some((x) => x.type === "refsum" && JSON.stringify(f.formula).includes(`"ref":"${x.name}"`));
export const stored = (t: Table, f: Field): boolean => f.type !== "refsum" && !readTime(t, f);
