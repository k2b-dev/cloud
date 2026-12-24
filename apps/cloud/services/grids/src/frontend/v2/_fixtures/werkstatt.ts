import type { BaseLink } from "../bases/api";
import type { Base, DryRun, Field, TableConfig } from "../model";

/**
 * Invented data of a bicycle workshop, as the approved mockups show it (cloud-dev/grids-v2-neu v19): the base
 * "Werkstatt" with its tables, the schema of "Rechnungen" and "Kunden", and what a dry run of a change finds. The v2
 * screens render from these until the engine's API (slices 5b and 6b) answers; no real person or address is in them.
 */

/** The bases of the switcher on the pages of "Werkstatt": itself and one more. */
export const WERKSTATT_BASES: BaseLink[] = [
  { id: "inventar", name: "Inventar", icon: "box", color: "blue" },
  { id: "werkstatt", name: "Werkstatt", icon: "tool", color: "orange" },
];

export const WERKSTATT: Base = {
  id: "werkstatt",
  name: "Werkstatt",
  icon: "tool",
  color: "#c2410c",
  groups: [
    {
      label: "Annahme",
      places: [
        { id: "auftraege", name: "Aufträge", icon: "table" },
        { id: "kunden", name: "Kunden", icon: "table" },
      ],
    },
    {
      label: "Abrechnung",
      places: [
        { id: "rechnungen", name: "Rechnungen", icon: "table" },
        { id: "zahlungen", name: "Zahlungen", icon: "table" },
      ],
    },
    {
      label: "Lager und Planung",
      places: [
        { id: "ersatzteile", name: "Ersatzteile", icon: "layout-grid" },
        { id: "termine", name: "Termine", icon: "calendar" },
      ],
    },
  ],
  code: {
    attention: false,
    pages: [
      { title: "Rechnung ausstellen", href: "/code/c_w7f3a9/rechnung" },
      { title: "Mahnliste", href: "/code/c_w7f3a9/mahnliste" },
    ],
  },
};

export const PEOPLE = {
  anna: { name: "Anna Roth", initials: "AR", color: "#0f766e" },
  ben: { name: "Ben Roth", initials: "BR", color: "#1d4ed8" },
} as const;

const invoiceFields: Field[] = [
  { id: "nr", name: "Nr.", type: "sequence", format: "RE-2026-#####" },
  { id: "kunde", name: "Kunde", type: "reference", table: "Kunden", required: true },
  { id: "datum", name: "Datum", type: "date", required: true },
  { id: "leistungsdatum", name: "Leistungsdatum", type: "date" },
  { id: "bestellnummer", name: "Bestellnummer", type: "text", maxLength: 100 },
  { id: "zustaendig", name: "Zuständig", type: "person", multiple: true },
  {
    id: "positionen",
    name: "Positionen",
    type: "list",
    maxItems: 500,
    search: "bezeichnung",
    columns: [
      { id: "bezeichnung", name: "Bezeichnung", type: "text", required: true },
      { id: "menge", name: "Menge", type: "decimal", scale: 3 },
      { id: "einzelpreis", name: "Einzelpreis", type: "money", currency: "EUR", scale: 4 },
      { id: "ust-satz", name: "USt-Satz", type: "decimal", scale: 2, unit: "%" },
      {
        id: "netto",
        name: "Netto",
        type: "formula",
        expression: "Menge × Einzelpreis",
        result: { type: "money", currency: "EUR", scale: 2 },
        rounding: "half-up",
      },
    ],
  },
  { id: "netto", name: "Netto", type: "sum", from: "Positionen", of: "Netto" },
  { id: "ust", name: "USt", type: "money", currency: "EUR" },
  { id: "brutto", name: "Brutto", type: "money", currency: "EUR" },
  { id: "bezahlt", name: "Bezahlt", type: "sum", from: "Zahlungen", of: "Betrag" },
  {
    id: "offen",
    name: "Offen",
    type: "formula",
    expression: "Brutto − Bezahlt",
    result: { type: "money", currency: "EUR", scale: 2 },
    rounding: "half-up",
  },
  { id: "pdf", name: "PDF", type: "file" },
  { id: "e-rechnung", name: "E-Rechnung", type: "file" },
];

const customerFields: Field[] = [
  { id: "name", name: "Name", type: "text", maxLength: 200, required: true },
  { id: "e-mail", name: "E-Mail", type: "text", maxLength: 320 },
  { id: "telefon", name: "Telefon", type: "text", maxLength: 40 },
  { id: "rabatt", name: "Rabatt", type: "text" },
  { id: "strasse", name: "Straße", type: "text", maxLength: 200 },
  { id: "plz", name: "PLZ", type: "text", maxLength: 20 },
  { id: "ort", name: "Ort", type: "text", maxLength: 100 },
  // a choice whose options carry no colour yet: the field editor gives them one
  { id: "zahlungsart", name: "Zahlungsart", type: "select", options: ["Überweisung", "Karte", "Bar"] },
];

/** The settings of the two tables the mockups configure, by table id. */
export const TABLE_CONFIGS: Record<string, TableConfig> = {
  rechnungen: {
    id: "rechnungen",
    name: "Rechnungen",
    recordName: "Rechnung",
    schemaVersion: 7,
    changed: { at: "26.11.", by: PEOPLE.anna.name },
    records: 214,
    finalised: 211,
    size: 3_400_000,
    rules: 4,
    fields: invoiceFields,
    versions: [
      { version: 7, by: PEOPLE.anna, words: ["Neue Spalte ", "USt-Satz", " in Positionen"], at: "26.11." },
      { version: 6, by: PEOPLE.anna, words: ["Neues Feld ", "E-Rechnung", ""], at: "19.11." },
      { version: 5, by: PEOPLE.ben, words: ["Neue Regel ", "Leistung vor Rechnung", ""], at: "12.11." },
    ],
    // the rows "Positionen › Netto" multiplies in its example
    examples: {
      "positionen/netto": {
        expression: "Menge × Einzelpreis",
        factors: ["menge", "einzelpreis"],
        pairs: [
          ["2.500", "84.0336"],
          ["3.000", "0.3333"],
        ],
      },
    },
  },
  kunden: {
    id: "kunden",
    name: "Kunden",
    recordName: "Kunde",
    schemaVersion: 4,
    changed: { at: "12.11.", by: PEOPLE.anna.name },
    records: 342,
    size: 410_000,
    rules: 1,
    fields: customerFields,
    versions: [
      { version: 4, by: PEOPLE.anna, words: ["Neues Feld ", "Telefon", ""], at: "12.11." },
      { version: 3, by: PEOPLE.ben, words: ["Neue Regel ", "E-Mail nur einmal", ""], at: "03.11." },
    ],
    examples: {},
  },
  // a product whose factor is itself computed money: "Netto = Menge × Rabattpreis"
  angebote: {
    id: "angebote",
    name: "Angebote",
    recordName: "Angebot",
    schemaVersion: 2,
    changed: { at: "01.12.", by: PEOPLE.anna.name },
    records: 12,
    size: 96_000,
    rules: 0,
    fields: [
      {
        id: "posten",
        name: "Posten",
        type: "list",
        maxItems: 50,
        columns: [
          { id: "menge", name: "Menge", type: "decimal", scale: 3 },
          { id: "listenpreis", name: "Listenpreis", type: "money", currency: "EUR", scale: 2 },
          {
            id: "rabattpreis",
            name: "Rabattpreis",
            type: "formula",
            expression: "Listenpreis × 0,9",
            result: { type: "money", currency: "EUR", scale: 2 },
            rounding: "half-up",
          },
          {
            id: "netto",
            name: "Netto",
            type: "formula",
            expression: "Menge × Rabattpreis",
            result: { type: "money", currency: "EUR", scale: 2 },
            rounding: "half-up",
          },
        ],
      },
    ],
    versions: [],
    examples: {
      "posten/netto": { expression: "Menge × Rabattpreis", factors: ["menge", "rabattpreis"], pairs: [["2.000", "9.45"]] },
    },
  },
};

/** The stored discounts of a few customers, as the dry run of "Rabatt wird Dezimal" shows them. */
const discounts = [
  { id: "kl", title: "Küche Lindqvist", now: "2,5" },
  { id: "hb", title: "Haus Bergmann", now: "10" },
  { id: "cn", title: "Campus-Café Nord", now: "zehn" },
];

/** Formats a German-written number with `scale` digits, or undefined when it is no number. */
const asDecimal = (value: string, scale: number, unit?: string) => {
  const number = Number(value.replace(",", "."));
  if (!/^-?\d+(?:[.,]\d+)?$/.test(value.trim()) || !Number.isFinite(number)) return undefined;
  const text = new Intl.NumberFormat("de-DE", { minimumFractionDigits: scale, maximumFractionDigits: scale }).format(number);
  return unit ? `${text} ${unit}` : text;
};

/**
 * What the dry run of changing `before` into `after` finds in the fixtures: the customers' discounts convert but for
 * one word, an invoice's order number cannot change type because finalised invoices hold one, and any other change
 * leaves every stored value as it is.
 */
export const dryRunFixture = (tableId: string, before: Field, after: Field): DryRun => {
  if (before.type === after.type) return { backup: false, conversions: [] };
  if (tableId === "rechnungen" && before.id === "bestellnummer")
    return { backup: true, blocked: { field: before.name, finalised: 205 }, conversions: [] };
  if (tableId === "kunden" && before.id === "rabatt" && (after.type === "decimal" || after.type === "integer" || after.type === "money")) {
    const scale = after.type === "decimal" ? after.scale : after.type === "money" ? (after.scale ?? 2) : 0;
    const unit = after.type === "decimal" ? after.unit : after.type === "money" ? after.currency : undefined;
    const samples = discounts.map((row) => ({ ...row, after: asDecimal(row.now, scale, unit) }));
    return { backup: true, conversions: [{ field: before.name, convertible: 338, empty: 3, failing: 1, samples }] };
  }
  const convertible = TABLE_CONFIGS[tableId]?.records ?? 0;
  return { backup: true, conversions: [{ field: before.name, convertible, empty: 0, failing: 0, samples: [] }] };
};
