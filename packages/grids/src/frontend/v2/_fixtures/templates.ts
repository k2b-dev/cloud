import type { TemplateChoice } from "../bases/templates";

/** The six templates as the mockup cloud-dev/grids-v2-templates-board v5 names them, for render and browser tests. */
export const templatesFixture: readonly TemplateChoice[] = [
  {
    id: "rechnungen",
    title: "Rechnungen",
    sign: { icon: "file-invoice", color: "blue" },
    tables: ["Kunden", "Rechnungen", "Zahlungen"],
    views: [
      { name: "Offen", kind: "table" },
      { name: "Fällig", kind: "calendar" },
    ],
    rules: ["Eine finalisierte Rechnung ändert sich nicht", "Rechnungsnummern ohne Lücke"],
    examples: [
      { table: "Kunden", count: 12 },
      { table: "Rechnungen", count: 30 },
      { table: "Zahlungen", count: 18 },
    ],
  },
  {
    id: "inventar",
    title: "Inventar",
    sign: { icon: "packages", color: "amber" },
    tables: ["Gegenstände", "Bewegungen", "Ausleihen"],
    views: [
      { name: "Katalog", kind: "tiles" },
      { name: "Liste", kind: "table" },
      { name: "Rückgaben", kind: "calendar" },
    ],
    rules: ["Je Gegenstand nur eine offene Ausleihe", "„Bis“ liegt nach „Von“"],
    examples: [
      { table: "Gegenstände", count: 24 },
      { table: "Bewegungen", count: 40 },
      { table: "Ausleihen", count: 6 },
    ],
  },
  {
    id: "belege",
    title: "Belege",
    sign: { icon: "receipt", color: "emerald" },
    tables: ["Belege mit USt-Zeilen"],
    views: [{ name: "Alle Belege", kind: "table" }],
    rules: ["Belegnummer je Jahr nur einmal"],
    examples: [{ table: "Belege", count: 20 }],
  },
  {
    id: "termine",
    title: "Termine",
    sign: { icon: "calendar-event", color: "cyan" },
    tables: ["Ressourcen", "Buchungen"],
    views: [{ name: "Woche", kind: "calendar" }],
    rules: ["Buchungen einer Ressource überschneiden sich nicht"],
    examples: [
      { table: "Ressourcen", count: 4 },
      { table: "Buchungen", count: 30 },
    ],
  },
  {
    id: "projekte",
    title: "Projekte",
    sign: { icon: "layout-kanban", color: "violet" },
    tables: ["Projekte", "Aufgaben", "Abhängigkeiten"],
    views: [
      { name: "Board", kind: "tiles" },
      { name: "Liste", kind: "table" },
      { name: "Fällig", kind: "calendar" },
    ],
    rules: ["Eine Aufgabe hängt nicht von sich selbst ab"],
    examples: [
      { table: "Projekte", count: 3 },
      { table: "Aufgaben", count: 40 },
      { table: "Abhängigkeiten", count: 12 },
    ],
  },
  {
    id: "crm",
    title: "Kontakte und Deals",
    sign: { icon: "address-book", color: "rose" },
    tables: ["Firmen", "Kontakte", "Deals", "Aktivitäten"],
    views: [
      { name: "Pipeline", kind: "tiles" },
      { name: "Alle Deals", kind: "table" },
    ],
    rules: ["Ein gewonnener Deal braucht ein Abschlussdatum"],
    examples: [
      { table: "Firmen", count: 20 },
      { table: "Kontakte", count: 40 },
      { table: "Deals", count: 30 },
      { table: "Aktivitäten", count: 60 },
    ],
  },
];
