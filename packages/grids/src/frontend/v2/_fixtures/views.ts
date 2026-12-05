import type { Row } from "../../../engine/base";
import type { Table } from "../../../engine/model";
import type { V2Display } from "../views/view-model";

// "Ersatzteile" and "Termine" of the base "Werkstatt" as the engine stores them (cloud-dev/grids-v2-neu v20, parts 2
// and 3): tables, display and rows, which the views' own code turns into tiles and calendar entries, as the server
// does for a real base. Invented data; Berlin time, the week of 30.11.2026.

export const PARTS: Table = {
  name: "ersatzteile",
  label: "Ersatzteile",
  record: "Ersatzteil",
  fields: [
    { name: "name", label: "Name", type: "text" },
    { name: "art_nr", label: "Art.-Nr.", type: "text" },
    { name: "foto", label: "Foto", type: "file" },
    { name: "bestand", label: "Bestand", type: "decimal", scale: 0, unit: "Stück" },
    { name: "preis", label: "Preis", type: "money", currency: "EUR" },
    { name: "lagerort", label: "Lagerort", type: "select", options: ["Regal A", "Regal B", "Regal C", "Keller"] },
    // the mockup's chip: "Bestellt" in amber, "Vorrätig" plain
    { name: "bestellstatus", label: "Bestellstatus", type: "select", options: ["Vorrätig", "Bestellt"], colors: { Bestellt: "amber" } },
  ],
  rules: { search: ["name", "art_nr"] },
};

export const PARTS_DISPLAY: V2Display = {
  title: "name",
  facts: ["bestand", "preis"],
  tiles: { picture: "foto", fields: ["art_nr", "bestand", "preis"], choice: "bestellstatus", sum: null },
  calendar: { start: null, end: null, color: "lagerort" },
};

const part = (id: number, name: string, code: string, stock: number, cents: number, ordered: boolean, photo = true): Row => ({
  id,
  revision: 1,
  name,
  art_nr: code,
  foto: photo ? `file:${code.toLowerCase()}` : null,
  bestand: stock,
  preis: cents,
  lagerort: "Regal B",
  bestellstatus: ordered ? "Bestellt" : null,
});

export const PART_ROWS: Row[] = [
  part(1, "Bremsbelag Shimano B01S", "SH-B01S", 0, 2490, true),
  part(2, "Kette KMC X9", "KMC-X9-114", 14, 3250, false),
  part(3, "Rücklicht Spanninga Lineo", "SP-LINEO", 6, 1990, false),
  part(4, "Bremsscheibe 160 mm", "SH-RT56-160", 3, 3800, false),
  part(5, "Schlauch 28″ Sclaverand", "SW-28-SV", 42, 690, false),
  part(6, "Reifen 20″ Kinderrad", "SW-20-KID", 2, 2150, true),
  part(7, "Akku-Kontakt Bosch PowerPack", "BO-PP-KONTAKT", 1, 1240, false, false),
  part(8, "Speichen 2,0 mm, 50 Stück", "SA-SP20-50", 8, 1800, false),
];

/** The worst case: unbreakable and non-Latin names, empty fields, huge numbers. */
export const PART_ROWS_WORST: Row[] = [
  ...PART_ROWS.slice(0, 2),
  part(
    9,
    "ZweiradwerkstattBodenseeErsatzteilversorgungMitÜberlangemNamen",
    "ERSATZTEILNUMMER00000000000000000001",
    999_999_999,
    99_999_999_999,
    true,
  ),
  part(10, "Ремонтный комплект 李明 🚲", "RU-1", -3, 0, false, false),
  { id: 11, revision: 1 },
];

export const APPOINTMENTS: Table = {
  name: "termine",
  label: "Termine",
  record: "Termin",
  fields: [
    { name: "titel", label: "Titel", type: "text" },
    { name: "kunde", label: "Kunde", type: "text" },
    { name: "monteur", label: "Monteur", type: "person" },
    {
      name: "art",
      label: "Art",
      type: "select",
      options: ["Annahme", "Reparatur", "Abholung", "Lieferung"],
      colors: { Annahme: "blue", Reparatur: "emerald", Abholung: "amber", Lieferung: "violet" },
    },
    { name: "beginn", label: "Beginn", type: "date", time: true },
    { name: "ende", label: "Ende", type: "date", time: true },
  ],
  rules: {},
};

export const APPOINTMENTS_DISPLAY: V2Display = {
  title: "titel",
  facts: ["art"],
  tiles: { picture: null, fields: ["kunde", "monteur"], choice: "art", sum: null },
  calendar: { start: "beginn", end: "ende", color: "art" },
};

export const FITTERS = { "account:jonas": { name: "Jonas" }, "account:sami": { name: "Sami" }, "account:felix": { name: "Felix" } };

/** A Berlin wall time of the week as the moment the engine stores (UTC). */
const at = (local: string) => new Date(`${local}:00+01:00`).toISOString();
const appointment = (id: number, titel: string, kunde: string, monteur: string | null, art: string, from: string, to: string): Row => ({
  id,
  revision: 1,
  titel,
  kunde,
  monteur: monteur ? `account:${monteur}` : null,
  art,
  beginn: at(from),
  ende: at(to),
});

export const APPOINTMENT_ROWS: Row[] = [
  appointment(1, "Inspektion annehmen", "Mia Lindqvist", "jonas", "Annahme", "2026-11-30T09:00", "2026-11-30T10:30"),
  appointment(2, "Abholung A-0412", "Küche Lindqvist", null, "Abholung", "2026-11-30T11:00", "2026-11-30T12:00"),
  appointment(3, "Lastenrad, Bremse vorne", "Campus-Café Nord", "sami", "Reparatur", "2026-12-01T08:30", "2026-12-01T12:00"),
  appointment(4, "Probefahrt E-Bike", "Haus Bergmann", "sami", "Reparatur", "2026-12-01T14:00", "2026-12-01T15:00"),
  appointment(5, "Abholung A-0421", "Haus Bergmann", null, "Abholung", "2026-12-02T10:00", "2026-12-02T11:00"),
  appointment(6, "Annahme Rennrad", "Paula Brandt", "felix", "Annahme", "2026-12-02T12:30", "2026-12-02T13:30"),
  appointment(7, "Kinderrad, neue Reifen", "Eva Vogt", "jonas", "Reparatur", "2026-12-03T09:00", "2026-12-03T11:30"),
  appointment(8, "Lieferung Bike-Teile Nord", "10 Bremsbeläge", null, "Lieferung", "2026-12-04T13:00", "2026-12-04T14:00"),
];

/**
 * "Ausleihen" of the base "Werkstatt": a loan is named by the item it lends (a reference as the display title), so the
 * calendar reads "Akkuschrauber", not "#2". Loan 4 points to an item the page could not read: it keeps its own number.
 */
export const LOANS: Table = {
  name: "ausleihen",
  label: "Ausleihen",
  record: "Ausleihe",
  fields: [
    { name: "notiz", label: "Notiz", type: "text" },
    { name: "gegenstand", label: "Gegenstand", type: "reference", table: "gegenstaende" },
    { name: "ausleiher", label: "Ausgeliehen von", type: "person" },
    { name: "von", label: "Von", type: "date", time: true },
    { name: "bis", label: "Bis", type: "date", time: true },
  ],
  rules: {},
};

export const LOANS_DISPLAY: V2Display = {
  title: "gegenstand",
  facts: [],
  tiles: { picture: null, fields: ["ausleiher", "notiz"], choice: null, sum: null },
  calendar: { start: "von", end: "bis", color: null },
};

/** The titles of the items the loans point to, as the page reads them beside its rows (`Page.titles`). */
export const LOAN_TITLES = { gegenstand: { "11": "Akkuschrauber", "12": "Lastenrad", "13": "Beamer" } };

const loan = (id: number, item: number, notiz: string, who: string, from: string, to: string): Row => ({
  id,
  revision: 1,
  notiz,
  gegenstand: item,
  ausleiher: `account:${who}`,
  von: at(from),
  bis: at(to),
});

export const LOAN_ROWS: Row[] = [
  loan(1, 11, "Regal bauen", "jonas", "2026-11-30T09:00", "2026-11-30T12:00"),
  loan(2, 12, "Umzug", "sami", "2026-12-01T10:00", "2026-12-01T16:00"),
  loan(3, 13, "Vortrag", "felix", "2026-12-02T13:00", "2026-12-02T15:00"),
  loan(4, 99, "", "jonas", "2026-12-03T09:00", "2026-12-03T11:00"),
];
