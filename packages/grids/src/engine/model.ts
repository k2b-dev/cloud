import type { CapabilityResourceColor } from "@k2b/cloud/contracts";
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

/** One side of a rule comparison: a number formula, or a text for text, date and choice fields. */
export type Operand = Formula | { text: string };

/** A table rule as a condition tree. Grids compiles it to a CHECK; no SQL is stored. */
export type Condition =
  | { op: "and" | "or"; args: Condition[] }
  | { op: "not"; arg: Condition }
  | { op: "empty"; ref: string }
  /** The record is not finalised. */
  | { op: "draft" }
  | { op: "eq" | "ne" | "lt" | "lte" | "gt" | "gte"; args: [Operand, Operand] };

type Base = { name: string; label?: string; required?: boolean };
export type ScalarField =
  | (Base & { type: "text"; maxLength?: number; unique?: boolean })
  | (Base & { type: "longtext" })
  /** Ja/Nein, stored as 0 or 1. */
  | (Base & { type: "boolean" })
  | (Base & { type: "integer"; min?: number })
  | (Base & { type: "decimal"; scale: number; unit?: string; rounding?: Rounding; min?: string; formula?: Formula })
  | (Base & { type: "money"; currency: string; scale?: number; rounding?: Rounding; formula?: Formula })
  /** A day (`2026-11-30`) or, with `time`, a moment in UTC (`2026-11-30T09:15:00Z`). */
  | (Base & { type: "date"; time?: boolean })
  /** `colors`: an option's colour of the platform palette (`CAPABILITY_RESOURCE_COLORS`), by option; only what it shows. */
  | (Base & { type: "select"; options: string[]; colors?: Record<string, CapabilityResourceColor> });

/** A list's column: its choice column shows plain words, so it has no `colors`. */
export type ListField =
  | Extract<ScalarField, { type: "text" | "integer" | "decimal" | "money" }>
  | Omit<Extract<ScalarField, { type: "select" }>, "colors">;

export type Field =
  | ScalarField
  | (Base & { type: "reference"; table: string })
  /** Plain principal ids (account:<id>, group:<id>); no cascade when Cloud deletes one. */
  | (Base & { type: "person"; multiple?: boolean })
  /** An object of another Cloud app (a mail, a note), by the reference that app gives out. */
  | (Base & { type: "app"; app: string })
  /** A stored file reference; Grids keeps files, Code generates them. */
  | (Base & { type: "file" })
  /** Gapless per table, assigned at finalisation. */
  | (Base & { type: "sequence"; prefix: string; width: number })
  /** Embedded list with a declared row schema, e.g. invoice lines. */
  | (Base & { type: "list"; fields: ListField[]; maxItems: number; search?: string[] })
  /** Summe: sum of a list column. */
  | (Base & { type: "sum"; list: string; of: string; currency?: string; scale?: number })
  /** Summe über Verweis: sum of a column of the rows that point here, kept current on every child write. */
  | (Base & { type: "refsum"; table: string; ref: string; of: string; currency?: string; scale?: number });
export type TableRules = {
  /** Finalising is an explicit action; new records start unfinalised. Finalised records are locked by trigger; the sequence field is assigned on finalise. */
  finalise?: { sequenceField: string; requires?: string[] };
  /** Corrections of finalised records are new records that negate these fields; invert names the input that flips sign. */
  reversal?: { negate: string[]; invert: { list: string; column: string } };
  /** Cross-field rules that hold for every write path (compiled to a CHECK). */
  checks?: { name: string; when: Condition; message: string }[];
  /** Inclusive dates or half-open times must not overlap for the same referenced record while the condition holds. */
  noOverlap?: { name: string; reference: string; start: string; end: string; when?: Condition; message: string }[];
  /** One tuple per matching live record; tuples containing NULL do not conflict. */
  unique?: { name: string; fields: string[]; when?: Condition; message: string }[];
  search?: string[];
};

/** `record` is what one record is called ("Rechnung"), for actions and dialogs. */
export type Table = { name: string; label: string; record?: string; fields: Field[]; rules: TableRules };
/** Groups of tables in a base's navigation, in order; a table belongs to at most one, the rest stand alone. */
export type TableGroup = { name: string; tables: string[] };
export type BaseSchema = { version: number; tables: Table[]; groups?: TableGroup[] };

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
/** Formula fields that read a Summe über Verweis are computed on read from stored values (O(1) per row). */
export const readTime = (t: Table, f: Field): boolean =>
  "formula" in f &&
  !!f.formula &&
  JSON.stringify(f.formula).includes('"ref"') &&
  t.fields.some((x) => x.type === "refsum" && JSON.stringify(f.formula).includes(`"ref":"${x.name}"`));
export const stored = (t: Table, f: Field): boolean => f.type !== "refsum" && !readTime(t, f);
