import type { DisplaySettings, FormSettings } from "../config/display-model";
import type { Field, TableConfig } from "../model";
import { PEOPLE } from "./werkstatt";

// The tables "Ersatzteile" and "Aufträge" of the base "Werkstatt" with their display and form settings, as the mockup
// shows them (cloud-dev/grids-v2-neu v19, part 4 D and E). Invented data.

const partFields: Field[] = [
  { id: "name", name: "Name", type: "text", maxLength: 200, required: true },
  { id: "artnr", name: "Art.-Nr.", type: "text", maxLength: 40, required: true },
  { id: "foto", name: "Foto", type: "file" },
  { id: "bestand", name: "Bestand", type: "integer" },
  { id: "einheit", name: "Einheit", type: "select", options: ["Stück", "Pack", "Meter"] },
  { id: "preis", name: "Preis", type: "money", currency: "EUR", scale: 2 },
  { id: "lagerort", name: "Lagerort", type: "select", options: ["Regal A", "Regal B", "Regal C", "Keller"] },
  { id: "bestellstatus", name: "Bestellstatus", type: "select", options: ["Vorrätig", "Bestellt"] },
  { id: "lieferung", name: "Lieferung erwartet", type: "date" },
  { id: "lieferant", name: "Lieferant", type: "reference", table: "Lieferanten" },
  { id: "notiz", name: "Notiz", type: "longtext" },
];

const orderFields: Field[] = [
  { id: "kontakt", name: "Kontakt", type: "text", maxLength: 200, required: true },
  { id: "telefon", name: "Telefon", type: "text", maxLength: 40 },
  { id: "fahrrad", name: "Fahrrad", type: "text", maxLength: 200 },
  { id: "wunsch", name: "Wunsch", type: "longtext", required: true },
  { id: "wunschtermin", name: "Wunschtermin", type: "date" },
  { id: "monteur", name: "Monteur", type: "person" },
  { id: "status", name: "Status", type: "select", options: ["Offen", "In Arbeit", "Fertig"], default: "Offen" },
  { id: "kunde", name: "Kunde", type: "reference", table: "Kunden" },
  { id: "rad-foto", name: "Foto vom Rad", type: "file" },
  { id: "annahme", name: "Annahme", type: "date", time: true },
  { id: "abholung", name: "Abholung", type: "date", time: true },
  { id: "preis", name: "Kostenvoranschlag", type: "money", currency: "EUR", scale: 2 },
  { id: "notiz", name: "Interne Notiz", type: "longtext" },
];

export const DISPLAY_CONFIGS: Record<string, TableConfig> = {
  ersatzteile: {
    id: "ersatzteile",
    name: "Ersatzteile",
    recordName: "Ersatzteil",
    schemaVersion: 4,
    changed: { at: "21.11.", by: PEOPLE.anna.name },
    records: 642,
    size: 18_200_000,
    rules: 2,
    fields: partFields,
    versions: [],
  },
  auftraege: {
    id: "auftraege",
    name: "Aufträge",
    recordName: "Auftrag",
    schemaVersion: 12,
    changed: { at: "28.11.", by: PEOPLE.ben.name },
    records: 128,
    size: 2_100_000,
    rules: 3,
    fields: orderFields,
    versions: [],
  },
};

export const DISPLAY_SETTINGS: Record<string, DisplaySettings> = {
  ersatzteile: {
    recordName: "Ersatzteil",
    title: "name",
    facts: ["bestand", "preis"],
    tiles: { picture: "foto", fields: ["artnr", "bestand", "preis"], choice: "bestellstatus" },
    calendar: { start: "lieferung", end: null, color: "lagerort" },
  },
  auftraege: {
    recordName: "Auftrag",
    title: "fahrrad",
    facts: ["status", "monteur"],
    tiles: { picture: "rad-foto", fields: ["kontakt", "wunschtermin"], choice: "status" },
    calendar: { start: "annahme", end: "abholung", color: "status" },
  },
};

export const FORM_SETTINGS: FormSettings = {
  public: true,
  link: "cloud.example.org/f/werkstatt-auftrag",
  rate: 10,
  thanks: "Danke! Wir melden uns heute noch.",
  heading: { title: "Auftrag für die Werkstatt", text: "Werkstatt Lindenstraße" },
  fields: [
    { id: "kontakt", visibility: "required", placeholder: "Name oder Firma" },
    { id: "telefon", visibility: "visible" },
    { id: "fahrrad", visibility: "visible", placeholder: "Marke, Modell, Jahr" },
    { id: "wunsch", visibility: "required" },
    { id: "wunschtermin", visibility: "visible", placeholder: "TT.MM.JJJJ" },
    { id: "monteur", visibility: "internal" },
    { id: "status", visibility: "internal", default: "Offen" },
  ],
};

/** "Über das Formular": records the public form created in the last 30 days. */
export const FORM_RECEIVED = 41;

/**
 * The record the display preview shows, per table: each field's value as the server writes it, its picture (the
 * colour a photo stands for in the fixtures) and the colour its calendar entry gets from "Farbe nach".
 */
export const PREVIEW_RECORDS: Record<string, { values: Record<string, string>; picture: { color: string; icon: string }; colour: string }> =
  {
    ersatzteile: {
      values: {
        name: "Bremsbelag Shimano B01S",
        artnr: "SH-B01S",
        bestand: "0 Stück",
        einheit: "Stück",
        preis: "24,90 €",
        lagerort: "Regal B",
        bestellstatus: "Bestellt",
        lieferung: "Do., 03.12.",
        lieferant: "Bike-Teile Nord",
        notiz: "Nachbestellen, sobald unter 2",
      },
      picture: { color: "#64748b", icon: "disc" },
      colour: "#7c3aed",
    },
    auftraege: {
      values: {
        kontakt: "Mia Lindqvist",
        telefon: "0151 2345678",
        fahrrad: "Gazelle Ultimate C380",
        wunsch: "Inspektion und neue Bremsbeläge",
        wunschtermin: "Mo., 30.11.",
        monteur: "Jonas",
        status: "Offen",
        kunde: "Mia Lindqvist",
        annahme: "Mo., 30.11., 09:00",
        abholung: "Mo., 30.11., 10:30",
        preis: "89,00 €",
        notiz: "Kundin wartet",
      },
      picture: { color: "#0f766e", icon: "bike" },
      colour: "#2563eb",
    },
  };
