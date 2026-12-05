import { type TemplateSummary, templateSummaries } from "../../../v2/templates/summaries";

/** The templates of the mockup cloud-dev/grids-v2-templates-board v5 as it names them, until the server has them. */
const mockupOnly: readonly TemplateSummary[] = [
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

/**
 * The templates for render and browser tests: those the server has, as it offers them in German, then the mockup's
 * others it does not have yet.
 */
export const templatesFixture: readonly TemplateSummary[] = [
  ...templateSummaries("de"),
  ...mockupOnly.filter((mockup) => !templateSummaries("de").some((template) => template.id === mockup.id)),
];
