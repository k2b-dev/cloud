import { listOf, type SqlConsoleData, type SqlFieldInfo, type SqlOutcome, type SqlTableInfo } from "../sql/model";
import { FIXTURE_NOW, FIXTURE_TIME_ZONE, WERKSTATT_BASE } from "./bases";

const stamps: SqlFieldInfo[] = ["created_at", "created_by", "updated_at", "updated_by", "revision"].map((name) => ({
  name,
  kind: "stamp",
}));

/** The read views of the base "Werkstatt" (mockup cloud-dev/grids-v2-gesamt v3, sql.html). */
export const SQL_TABLES: SqlTableInfo[] = [
  {
    name: "rechnungen",
    label: "Rechnungen",
    fields: [
      { name: "id", kind: "id" },
      { name: "nr", kind: "sequence" },
      { name: "kunde", kind: "reference", target: "kunden" },
      { name: "datum", kind: "date" },
      { name: "zustaendig", kind: "person", json: true },
      { name: "positionen", kind: "list", json: true },
      { name: "netto", kind: "sum", scale: 2, currency: "EUR" },
      { name: "brutto", kind: "money", scale: 2, currency: "EUR" },
      { name: "offen", kind: "formula", scale: 2, currency: "EUR" },
      { name: "bestellnummer", kind: "text" },
      { name: "state", kind: "state" },
      { name: "finalised_at", kind: "stamp" },
      { name: "finalised_by", kind: "stamp" },
      ...stamps,
    ],
  },
  ...(
    [
      ["kunden", "Kunden", ["name", "ort"]],
      ["auftraege", "Aufträge", ["nr", "kunde", "eingang"]],
      ["zahlungen", "Zahlungen", ["rechnung", "betrag", "am"]],
      ["ersatzteile", "Ersatzteile", ["name", "bestand", "mindestbestand"]],
      ["termine", "Termine", ["titel", "beginn"]],
    ] as const
  ).map(([name, label, fields]) => ({
    name,
    label,
    fields: [{ name: "id", kind: "id" as const }, ...fields.map((field) => ({ name: field, kind: "text" as const })), ...stamps],
  })),
];

export const OPEN_INVOICES = `-- Offene Rechnungen, älteste zuerst
SELECT r.nr, k.name AS kunde, r.datum, r.brutto, r.offen
FROM rechnungen AS r
JOIN kunden AS k ON k.id = r.kunde
WHERE r.state = 'final' AND r.offen > 0
ORDER BY r.datum`;

export const REVENUE_BY_CUSTOMER = `-- Umsatz je Kunde
SELECT k.name AS kunde, sum(r.brutto) AS umsatz
FROM rechnungen AS r JOIN kunde AS k ON k.id = r.kunde
WHERE r.state = 'final'
GROUP BY k.name ORDER BY umsatz DESC`;

const SAVED_IDS = ["1", "2", "3", "4"].map((n) => `9c7e1f20-3a4b-4c5d-8e6f-00000000000${n}`);

/** The console of "Werkstatt" for Anna: four saved queries, five runs, the open invoices open. */
export const sqlConsoleFixture = (
  options: { empty?: boolean; open?: boolean; worst?: boolean; noTables?: boolean } = {},
): SqlConsoleData => {
  if (options.worst) return worstConsole();
  if (options.noTables) return { ...sqlConsoleFixture({ empty: true }), tables: [], text: "SELECT 1" };
  const saved = options.empty
    ? []
    : [
        {
          id: SAVED_IDS[0]!,
          name: "Offene Rechnungen, älteste zuerst",
          sql: OPEN_INVOICES,
          rows: 18,
          updatedAt: "2026-11-29T16:10:00.000Z",
        },
        { id: SAVED_IDS[1]!, name: "Umsatz je Kunde", sql: REVENUE_BY_CUSTOMER, rows: null, updatedAt: "2026-11-23T10:00:00.000Z" },
        {
          id: SAVED_IDS[2]!,
          name: "Ersatzteile unter Mindestbestand",
          sql: "SELECT name, bestand, mindestbestand FROM ersatzteile WHERE bestand < mindestbestand",
          rows: 7,
          updatedAt: "2026-11-20T08:30:00.000Z",
        },
        {
          id: SAVED_IDS[3]!,
          name: "Positionen mit 7 % USt",
          sql: "SELECT r.nr, p.value ->> 'bezeichnung' AS bezeichnung FROM rechnungen AS r, json_each(r.positionen) AS p WHERE p.value ->> 'ust' = 7",
          rows: 41,
          updatedAt: "2026-11-12T12:00:00.000Z",
        },
      ];
  const runs = options.empty
    ? []
    : [
        {
          id: "55",
          sql: OPEN_INVOICES,
          at: "2026-11-30T09:41:00.000Z",
          summary: { outcome: "rows" as const, rows: 18, ms: 12, bytes: 2150, truncated: null },
        },
        {
          id: "54",
          sql: REVENUE_BY_CUSTOMER,
          at: "2026-11-30T09:38:00.000Z",
          summary: { outcome: "error" as const, code: "unknown_table" as const, line: 3, ms: 3 },
        },
        {
          id: "53",
          sql: "SELECT r.nr, p.value ->> 'bezeichnung' AS bezeichnung, p.value ->> 'menge' AS menge FROM rechnungen AS r, json_each(r.positionen) AS p",
          at: "2026-11-30T09:30:00.000Z",
          summary: { outcome: "rows" as const, rows: 6214, ms: 840, bytes: 1_048_000, truncated: "bytes" as const },
        },
        {
          id: "52",
          sql: "SELECT * FROM ersatzteile WHERE bestand < mindestbestand",
          at: "2026-11-29T15:00:00.000Z",
          summary: { outcome: "rows" as const, rows: 7, ms: 4, bytes: 610, truncated: null },
        },
        {
          id: "51",
          sql: "SELECT count(*) FROM termine WHERE beginn >= date('now')",
          at: "2026-11-29T14:00:00.000Z",
          summary: { outcome: "rows" as const, rows: 1, ms: 2, bytes: 12, truncated: null },
        },
      ];
  return {
    baseId: WERKSTATT_BASE.id,
    baseName: WERKSTATT_BASE.name,
    tables: SQL_TABLES,
    saved: listOf(saved),
    runs: listOf(runs),
    open: options.open === false || options.empty ? null : saved[0]!,
    text: options.empty ? "SELECT * FROM rechnungen LIMIT 100" : OPEN_INVOICES,
    assistant: { provider: "assistant", label: "Gustav" },
    now: FIXTURE_NOW,
    timeZone: FIXTURE_TIME_ZONE,
  };
};

const CUSTOMERS = [
  "Campus-Café Nord",
  "Haus Bergmann",
  "Küche Lindqvist",
  "Tom Ochs",
  "Druckerei Falk",
  "Paula Brandt",
  "Seilerei Hagen",
  "Eva Vogt",
  "Bauhof Nordtal",
  "Glaserei Ost",
  "Kühlhaus Auental",
  "Familie Oswald",
  "Lackfabrik Nordhaus",
  "Holzwerk Brandt",
  "Tom Ochs",
  "Metallbau Kessler",
  "Paula Brandt",
  "Mia Lindqvist",
];
const GROSS = [81240, 12900, 9640, 7860, 142080, 4500, 26491, 5800, 38700, 11610, 23205, 6950, 54020, 26491, 7860, 9640, 4500, 25787];
const OPEN = [81240, 4900, 9640, 7860, 42080, 4500, 26491, 5800, 18700, 11610, 23205, 6950, 54020, 26491, 7860, 9640, 4500, 25787];
const NUMBERS = [171, 176, 180, 183, 188, 191, 195, 198, 201, 203, 205, 207, 208, 210, 212, 213, 214, 215];
const DAYS = [
  "10-02",
  "10-06",
  "10-09",
  "10-14",
  "10-20",
  "10-23",
  "10-28",
  "11-02",
  "11-05",
  "11-09",
  "11-12",
  "11-16",
  "11-18",
  "11-21",
  "11-25",
  "11-26",
  "11-27",
  "11-30",
];

/** The 18 open invoices of the mockup's result. */
export const openInvoicesOutcome: SqlOutcome = {
  outcome: "rows",
  columns: [
    { name: "nr", type: "TEXT" },
    { name: "kunde", type: "TEXT" },
    { name: "datum", type: "TEXT" },
    { name: "brutto", type: "INTEGER", scale: 2, currency: "EUR" },
    { name: "offen", type: "INTEGER", scale: 2, currency: "EUR" },
  ],
  rows: CUSTOMERS.map((customer, i) => [`RE-2026-00${NUMBERS[i]}`, customer, `2026-${DAYS[i]}`, GROSS[i], OPEN[i]]),
  bytes: 2150,
  ms: 12,
  truncated: null,
};

/** The mockup's error: a table "kunde" where "kunden" is meant. */
export const unknownTableOutcome: SqlOutcome = {
  outcome: "error",
  problem: { code: "unknown_table", name: "kunde", line: 3, column: 27, suggestion: "kunden" },
  ms: 3,
};

/** A result cut at 1 MiB: 6,214 rows of line items. */
export const cutOutcome = (): SqlOutcome => ({
  outcome: "rows",
  columns: [
    { name: "nr", type: "TEXT" },
    { name: "bezeichnung", type: "TEXT" },
    { name: "menge", type: "INTEGER" },
    { name: "netto", type: "INTEGER" },
  ],
  rows: Array.from({ length: 6214 }, (_, i) => [
    `RE-2026-${String(Math.floor(i / 2) + 1).padStart(5, "0")}`,
    ["Arbeitszeit Inspektion", "Kabelbinder schwarz", "Kette KMC X9", "Bremsbelag Shimano B01S"][i % 4],
    1000 * ((i % 3) + 1),
    1000 + ((i * 37) % 20000),
  ]),
  bytes: 1_048_000,
  ms: 840,
  truncated: "bytes",
});

const LONG = "Abrechnungsübersicht_aller_offenen_Posten_mit_Mahnstufe_und_Zahlungsziel_je_Kundengruppe";

const WORST_OPEN = {
  id: "9c7e1f20-3a4b-4c5d-8e6f-000000000005",
  name: `${LONG}${LONG}`.slice(0, 160),
  sql: "-- worst\nSELECT * FROM rechnungen",
  rows: 9_999_999,
  updatedAt: "2025-01-02T08:00:00.000Z",
};

/**
 * A saved query the address opens that stands past the first page of the list, saved with Windows line ends: the
 * page read it on its own (`?q=` after a reload).
 */
export const beyondConsole = (): SqlConsoleData => {
  const open = {
    id: "9c7e1f20-3a4b-4c5d-8e6f-000000000040",
    name: "Zahlungen ohne Rechnung",
    sql: "-- Zahlungen ohne Rechnung\r\nSELECT z.betrag\r\nFROM zahlungen AS z\r\nWHERE ",
    rows: 3,
    updatedAt: "2025-03-01T08:00:00.000Z",
  };
  const fixture = sqlConsoleFixture();
  return { ...fixture, saved: { ...fixture.saved, total: 40, next: 4 }, open, text: open.sql };
};

/** As many fields as a table may have: a long name, a reference to a table with a long name, and many of one word. */
const WORST_FIELDS: SqlFieldInfo[] = [
  { name: `f_${LONG.toLowerCase()}`, kind: "text" },
  { name: "verweis", kind: "reference", target: LONG.toLowerCase() },
  ...Array.from({ length: 198 }, (_, i) => ({ name: `feld_${i}`, kind: "text" as const })),
];

/** The worst case: long unbroken names everywhere, 200 tables of 200 fields, a saved name of 160 characters, a run of 2,000. */
const worstConsole = (): SqlConsoleData => ({
  ...sqlConsoleFixture(),
  tables: [
    { ...SQL_TABLES[0]!, label: `${LONG} 🧾`, name: LONG.toLowerCase() },
    // as many tables as a base may have
    ...Array.from({ length: 199 }, (_, i) => ({
      name: `t${i}_${LONG.toLowerCase().slice(0, 20 + i)}`,
      label: i % 2 ? `Tabelle ${i}` : `中文表格名称 ${i} — ${LONG}`,
      fields: WORST_FIELDS,
    })),
  ],
  // more saved queries than one page holds: the list ends in "load more"
  saved: {
    total: 40,
    next: 2,
    items: [
      WORST_OPEN,
      { id: "9c7e1f20-3a4b-4c5d-8e6f-000000000006", name: "Ü", sql: "SELECT 1", rows: 0, updatedAt: "2026-11-30T09:00:00.000Z" },
    ],
  },
  runs: listOf([
    {
      id: "60",
      sql: `SELECT ${Array.from({ length: 120 }, (_, i) => `${LONG.toLowerCase()}_${i}`).join(", ")} FROM rechnungen`.slice(0, 2000),
      at: "2026-11-30T09:41:00.000Z",
      summary: { outcome: "rows" as const, rows: 9_999_999, ms: 29_999, bytes: 1_048_000, truncated: "bytes" as const },
    },
  ]),
  open: WORST_OPEN,
  text: WORST_OPEN.sql,
});

/** A result of the worst case: a long unbroken value, many columns with long names, NULLs and huge numbers. */
export const worstOutcome: SqlOutcome = {
  outcome: "rows",
  columns: Array.from({ length: 14 }, (_, i) => ({
    name: i === 0 ? LONG.toLowerCase() : `spalte_${i}`,
    type: i % 3 ? "TEXT" : "INTEGER",
  })),
  rows: Array.from({ length: 40 }, (_, r) =>
    Array.from({ length: 14 }, (_, i) =>
      i % 3 ? (r % 5 === 0 ? null : i === 1 ? `${LONG}${LONG}${LONG}` : `Wert 🧾 ${r}`) : Number.MAX_SAFE_INTEGER - r,
    ),
  ),
  bytes: 1_048_000,
  ms: 29_999,
  truncated: null,
};
