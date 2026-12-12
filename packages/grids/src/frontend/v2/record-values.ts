import type { Row } from "../../engine/base";
import { type Field, type ListField, scaleOf, type Table } from "../../engine/model";
import type { V2Person } from "../../v2/people";
import { optionColor } from "./bases/identity";
import { decimalText } from "./exact";
import { scaledText } from "./number-input";

/**
 * A table of a base as its table and record pages show it, from the engine's schema: the fields with their places,
 * currencies, options and targets, whether it finalises and searches, what one record is called, and whether the
 * viewer may write. Plain data, the same on the server and in the island.
 */
export type ViewTable = {
  id: string;
  name: string;
  /** What one record is called ("Rechnung"); the table's name without one. */
  recordName: string;
  fields: Field[];
  /**
   * How a record is finalised: the field that takes its number then and the fields it needs a value in first; null for
   * a table whose records are never finalised.
   */
  finalise: { sequence: string; requires: string[] } | null;
  /** A finalised record is corrected by a reversal: a new draft that cancels it (`rules.reversal`). */
  reversal: boolean;
  search: boolean;
  /** The base's tables by name, for the targets of references: their label and title field. */
  tables: Record<string, { label: string; title?: string }>;
  /** The base's schema version the page was read at. */
  schemaVersion: number;
  canWrite: boolean;
  /** The table's rules by name, with the sentence a refusal shows. */
  checks: { name: string; message: string }[];
};

/** A record's title field: its table's first text or running number (the engine's `titleField`). */
const titled = (t: Table) => {
  const title = t.fields.find((f) => f.type === "text" || f.type === "sequence")?.name;
  return title ? { title } : {};
};

export const viewTable = (table: Table, all: readonly Table[], schemaVersion: number, canWrite: boolean): ViewTable => ({
  id: table.name,
  name: table.label,
  recordName: table.record || table.label,
  fields: table.fields,
  finalise: table.rules.finalise ? { sequence: table.rules.finalise.sequenceField, requires: table.rules.finalise.requires ?? [] } : null,
  reversal: Boolean(table.rules.reversal),
  search: Boolean(table.rules.search?.length),
  tables: Object.fromEntries(all.map((t) => [t.name, { label: t.label, ...titled(t) }])),
  schemaVersion,
  canWrite,
  checks: (table.rules.checks ?? []).map(({ name, message }) => ({ name, message })),
});

export const labelOf = (field: { name: string; label?: string }) => field.label || field.name;

/** The palette name of a choice of a select field (its own colour); none for a plain choice. */
export const choiceTone = (field: Field, value: unknown) =>
  // an option named like a property of every object ("constructor") has none
  field.type === "select" && typeof value === "string" && field.colors && Object.hasOwn(field.colors, value)
    ? field.colors[value]
    : undefined;

/** The colour a choice of a select field shows in (its palette colour, light and dark); none for a plain choice. */
export const choiceColor = (field: Field, value: unknown): string | undefined => {
  const name = choiceTone(field, value);
  return name ? optionColor(name) : undefined;
};

/** Fields whose value Grids computes or assigns: shown read only. */
export const computed = (field: Field) =>
  field.type === "sum" || field.type === "refsum" || field.type === "sequence" || ("formula" in field && Boolean(field.formula));

/** Fields whose value is a number: right aligned, summed in a group's head. */
export const numeric = (field: Field | ListField) =>
  field.type === "integer" || field.type === "decimal" || field.type === "money" || field.type === "sum" || field.type === "refsum";

/** The currency of a money field or of a sum of money. */
export const currencyOf = (field: Field | ListField) =>
  field.type === "money"
    ? field.currency
    : (field.type === "sum" || field.type === "refsum") && field.currency
      ? field.currency
      : undefined;

/** A stored number as the page writes it: places, group separators, currency or unit. */
export const numberText = (field: Field | ListField, value: unknown, locale: string) => {
  if (typeof value !== "number") return "";
  if (field.type === "integer") return value.toLocaleString(locale);
  const text = decimalText(scaledText(value, scaleOf(field)), locale, currencyOf(field));
  return field.type === "decimal" && field.unit ? `${text} ${field.unit}` : text;
};

/** The words a number of the field is written with ("kg", "CHF", "€"), for reading what a person typed back. */
export const unitsOf = (field: Field | ListField, locale: string): string[] => {
  const currency = currencyOf(field);
  if (currency) {
    const sign = (display: "symbol" | "narrowSymbol" | "code") =>
      new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: display })
        .formatToParts(1)
        .find((part) => part.type === "currency")?.value ?? "";
    return [sign("code"), sign("symbol"), sign("narrowSymbol")];
  }
  return field.type === "decimal" && field.unit ? [field.unit] : [];
};

/**
 * A stored day or moment as the page writes it ("30.11.2026", "30.11.2026, 09:15"); a moment in the viewer's time
 * zone, so the server's picture and the browser's agree.
 */
export const dateText = (value: unknown, locale: string, time = false, timeZone = "UTC") => {
  if (typeof value !== "string" || !value) return "";
  const date = new Date(time ? value : `${value.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    ...(time ? { hour: "2-digit", minute: "2-digit", timeZone } : { timeZone: "UTC" }),
  }).format(date);
};

/** The name of a stored file reference (`file:<n>:<name>` or any text). */
export const fileName = (value: unknown) => (typeof value === "string" ? value.replace(/^file:(?:[^:]*:)?/, "") : "");

/** Person ids a value holds: one id, or several. */
export const personIdsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : typeof value === "string" && value ? [value] : [];

/** What the page needs beside a value to word it. */
export type ValueWords = {
  locale: string;
  /** The viewer's time zone, for moments. */
  timeZone: string;
  yes: string;
  no: string;
  /** "3 Zeilen" for a list. */
  rows: (count: number) => string;
  deletedPerson: string;
  deletedGroup: string;
  /** Titles of referenced records by field and id. */
  titles: Record<string, Record<string, string>>;
  people: Record<string, V2Person>;
};

/** The name of a person a field names; someone Cloud no longer knows reads as deleted. */
export const personName = (id: string, words: Pick<ValueWords, "people" | "deletedPerson" | "deletedGroup">) => {
  const known = words.people[id];
  return known && known.name !== id ? known.name : id.startsWith("group:") ? words.deletedGroup : words.deletedPerson;
};

/** A value as one line of text, as a cell of the table and a fact of the record head show it. */
export function valueText(field: Field, value: unknown, words: ValueWords): string {
  if (value === null || value === undefined || value === "") return "";
  switch (field.type) {
    case "boolean":
      return value ? words.yes : words.no;
    case "integer":
    case "decimal":
    case "money":
    case "sum":
    case "refsum":
      return numberText(field, value, words.locale);
    case "date":
      return dateText(value, words.locale, field.time, words.timeZone);
    case "reference":
      return words.titles[field.name]?.[String(value)] ?? `#${value}`;
    case "person":
      return personIdsOf(value)
        .map((id) => personName(id, words))
        .join(", ");
    case "file":
      return fileName(value);
    case "list":
      return Array.isArray(value) ? words.rows(value.length) : "";
    default:
      return String(value);
  }
}

/**
 * A record's title: the referenced record's title when the table's display names its records by a reference
 * (`titleField`) and that title is known; else its first running number, text or reference that holds something, in
 * the order of the fields; without one, "<record> <id>".
 */
export const recordTitle = (
  table: ViewTable,
  row: Row,
  titles: Record<string, Record<string, string>>,
  titleField: string | null = null,
) => {
  const chosen = titleField === null ? undefined : table.fields.find((field) => field.name === titleField);
  if (chosen?.type === "text" || chosen?.type === "sequence") {
    const value = row[chosen.name];
    if (value !== null && value !== undefined && value !== "") return String(value);
  }
  const named = chosen?.type === "reference" ? titles[chosen.name]?.[String(row[chosen.name])] : undefined;
  if (named) return named;
  for (const field of table.fields) {
    const value = row[field.name];
    if (value === null || value === undefined || value === "") continue;
    if (field.type === "sequence" || field.type === "text") return String(value);
    if (field.type === "reference") {
      const title = titles[field.name]?.[String(value)];
      if (title) return title;
    }
  }
  return `${table.recordName} ${row.id}`;
};

/** Initials of a name, for a referenced record's face. */
export const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => [...part][0]?.toUpperCase() ?? "")
    .join("");
