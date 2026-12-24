import type { CapabilityResourceColor } from "@k2b/cloud/contracts";

/**
 * What the v2 screens of Grids show, before the engine (slice 1) and its API (slices 5b and 6b) deliver it. The field
 * shapes follow the engine model of the SQLite proof (`experiments/grids-sqlite/model.ts`: scaled decimals, money with
 * a currency, lists with typed columns, sums over a list column or over references); the screens read only these
 * types, so the data parts switch the fixtures for the API without touching a screen.
 */

/** How a computed decimal or money value is rounded to its scale; the names of `@k2b/stdlib` money. */
export type Rounding = "half-up" | "half-even" | "toward-zero";

/** The 16 kinds of field a person picks from, in the order of the type picker. */
export const FIELD_TYPES = [
  "text",
  "longtext",
  "boolean",
  "select",
  "integer",
  "decimal",
  "money",
  "sequence",
  "date",
  "reference",
  "person",
  "app",
  "file",
  "list",
  "formula",
  "sum",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** The groups of the type picker (mockup part 4 B). */
export const FIELD_TYPE_GROUPS: { key: "text" | "numbers" | "more"; types: FieldType[] }[] = [
  { key: "text", types: ["text", "longtext", "boolean", "select"] },
  { key: "numbers", types: ["integer", "decimal", "money", "sequence"] },
  { key: "more", types: ["date", "reference", "person", "app", "file", "list", "formula", "sum"] },
];

/** A column of a list field (invoice lines): scalar values or a formula over the other columns of its row. */
export type ListColumn = {
  id: string;
  name: string;
  required?: boolean;
} & (
  | { type: "text"; maxLength?: number }
  | { type: "integer" }
  | { type: "decimal"; scale: number; unit?: string }
  | { type: "money"; currency: string; scale: number }
  | { type: "select"; options: string[] }
  /** A computed column: `expression` in words of the columns ("Menge × Einzelpreis"), the result as money or decimal. */
  | { type: "formula"; expression: string; result: FormulaResult; rounding: Rounding }
);

/** What a formula gives, stored as a typed column: the engine computes formulas only as money or decimal. */
export type FormulaResult = { type: "money"; currency: string; scale: number } | { type: "decimal"; scale: number };

type FieldBase = {
  id: string;
  name: string;
  required?: boolean;
};

/** One field of a table. */
export type Field = FieldBase &
  (
    | { type: "text"; maxLength?: number }
    | { type: "longtext" }
    | { type: "boolean" }
    /** `colors`: a choice's colour of the platform palette, by choice; a choice without one shows as plain words. */
    | { type: "select"; options: string[]; default?: string; colors?: Record<string, CapabilityResourceColor> }
    | { type: "integer" }
    | { type: "decimal"; scale: number; unit?: string }
    | { type: "money"; currency: string; scale?: number }
    /** Gapless, assigned when a record is finalised; `format` with one `#` per digit ("RE-2026-#####"). */
    | { type: "sequence"; format: string }
    | { type: "date"; time?: boolean }
    /** A record of another table of the base, by its name. */
    | { type: "reference"; table: string }
    /** Ids of accounts and groups (`account:<id>`, `group:<id>`); a deleted one stays as its id. */
    | { type: "person"; multiple?: boolean }
    /** An object of another Cloud app (a mail, a file, a note). */
    | { type: "app"; app: string }
    | { type: "file" }
    | { type: "list"; columns: ListColumn[]; maxItems: number; search?: string }
    /** A computed field over the other fields of the record, in their words ("Brutto − Bezahlt"), as money or decimal. */
    | { type: "formula"; expression: string; result: FormulaResult; rounding: Rounding }
    /** The sum of a list column (`list` › `of`) or of a column of the records that point here (`table` › `of`). */
    | { type: "sum"; from: string; of: string }
  );

/** A place in a base's sidebar: a table (its default view's kind) or a Code page. */
export type Place = { id: string; name: string; icon: string; color?: string };

/** A base as its frame shows it. */
export type Base = {
  id: string;
  name: string;
  icon: string;
  /** The base's own colour; without one its sign takes the app's colour. */
  color?: string;
  groups: { label: string; places: Place[] }[];
  /** The base's Code as the sidebar's group "Seiten" shows it; absent when the person does not see it. */
  code?: BaseCode;
};

/**
 * A base's Code in the sidebar: its pages (Core's selection, home first, at most 50) and "Automationen", the Code page,
 * with a dot while the Code needs someone.
 */
export type BaseCode = { attention: boolean; pages: { title: string; href: string }[] };

/** A saved view of a table: its kind, its name, how many records it shows. */
export type View = { id: string; name: string; kind: "table" | "tiles" | "calendar"; count: number };

/** A version of a table's schema, newest first. */
export type SchemaVersion = {
  version: number;
  by: { name: string; color: string; initials?: string };
  /** What changed, with the name it is about set apart: ["Neues Feld ", "Telefon", ""]. */
  words: [before: string, name: string, after: string];
  at: string;
  /** A backup made before this version that can still be brought back. */
  backup?: boolean;
};

/** A table's settings as the Konfiguration page shows them. */
export type TableConfig = {
  id: string;
  name: string;
  /** What one record is called ("Rechnung"), for the main action and the dialogs. */
  recordName: string;
  schemaVersion: number;
  changed: { at: string; by: string };
  records: number;
  finalised?: number;
  /** Bytes of the table in its base. */
  size: number;
  rules: number;
  fields: Field[];
  versions: SchemaVersion[];
  /** Stored rows a formula column of a list multiplies, by list and column ("positionen/netto"). */
  examples: Record<string, FormulaExample>;
};

/**
 * A list's formula column `a × b` with the newest stored rows of its two columns: the editor works them out with the
 * column's current places and rounding while its formula still reads `expression`.
 */
export type FormulaExample = { expression: string; factors: [string, string]; pairs: [string, string][] };

/** What a change to a table's fields does to the stored records, read from them before anything changes. */
export type DryRun = {
  /** Stored values go or change their type: Grids makes a backup before the change, and only then. */
  backup: boolean;
  /** Finalised records hold a value the change would touch, or a new computed field would write one (`adds`). */
  blocked?: { field: string; finalised: number; adds?: boolean };
  /** Every field whose values convert: how many do, are empty or fail, and a few of them as an example. */
  conversions: {
    field: string;
    convertible: number;
    empty: number;
    failing: number;
    /** A few records with their value now and after; `after` is undefined where the value fails. */
    samples: { id: string; title: string; now: string; after?: string }[];
  }[];
};
