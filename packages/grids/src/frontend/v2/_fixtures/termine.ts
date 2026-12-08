import type { CalendarEntry } from "../calendar/calendar-model";
import type { ViewSummary } from "../views/view-kind";

// The table "Termine" of the base "Werkstatt" as the mockup shows it (cloud-dev/grids-v2-neu v19, part 3): the week
// 30.11.–06.12.2026, coloured by "Art". Invented data; "now" is Monday 30.11.2026, 10:18 in Berlin. `worst` is the
// break-ui state (long titles, overlaps, an entry over midnight, many in one hour), `empty` a week without entries.

export type CalendarVariant = "plain" | "worst" | "empty";

export const TERMINE = {
  baseId: "werkstatt",
  tableId: "termine",
  name: "Termine",
  record: "Termin",
  total: 56,
  week: { start: "2026-11-30", end: "2026-12-06", number: 49 },
  views: [
    { id: "woche", name: "Woche", kind: "calendar", count: 9 },
    { id: "alle", name: "Alle", kind: "table", count: 56 },
  ] satisfies ViewSummary[],
  // "Farbe nach: Art"
  legend: [
    { label: "Annahme", color: "#2563eb" },
    { label: "Reparatur", color: "#047857" },
    { label: "Abholung", color: "#b45309" },
    { label: "Lieferung", color: "#7c3aed" },
  ],
} as const;

const colour = Object.fromEntries(TERMINE.legend.map((entry) => [entry.label, entry.color]));

const entry = (id: string, title: string, meta: string, kind: string, start: string, end: string): CalendarEntry => ({
  id,
  title,
  meta,
  color: colour[kind] ?? "#71717a",
  start: `${start}:00+01:00`,
  end: `${end}:00+01:00`,
  href: `/app/grids/v2/werkstatt/termine/${id}`,
});

const plain: CalendarEntry[] = [
  entry("t-01", "Inspektion annehmen", "Mia Lindqvist · Jonas", "Annahme", "2026-11-30T09:00", "2026-11-30T10:30"),
  entry("t-02", "Abholung A-0412", "Küche Lindqvist", "Abholung", "2026-11-30T11:00", "2026-11-30T12:00"),
  entry("t-03", "Lastenrad, Bremse vorne", "Campus-Café Nord · Sami", "Reparatur", "2026-12-01T08:30", "2026-12-01T12:00"),
  entry("t-04", "Probefahrt E-Bike", "Haus Bergmann · Sami", "Reparatur", "2026-12-01T14:00", "2026-12-01T15:00"),
  entry("t-05", "Abholung A-0421", "Haus Bergmann", "Abholung", "2026-12-02T10:00", "2026-12-02T11:00"),
  entry("t-06", "Annahme Rennrad", "Paula Brandt · Felix", "Annahme", "2026-12-02T12:30", "2026-12-02T13:30"),
  entry("t-07", "Kinderrad, neue Reifen", "Eva Vogt · Jonas", "Reparatur", "2026-12-03T09:00", "2026-12-03T11:30"),
  entry("t-08", "Lieferung Bike-Teile Nord", "10 Bremsbeläge", "Lieferung", "2026-12-04T13:00", "2026-12-04T14:00"),
];

const worst: CalendarEntry[] = [
  ...plain,
  entry(
    "t-w1",
    "Annahme Lastenrad mit Kinderanhänger, Bremsen, Licht und Schaltung komplett prüfen",
    "Werkstatt Lindenstraße Nord — Kundin mit sehr langem Namen · Jonas, Sami, Felix",
    "Annahme",
    "2026-11-30T09:15",
    "2026-11-30T10:00",
  ),
  entry("t-w2", "X", "", "Reparatur", "2026-11-30T09:30", "2026-11-30T09:45"),
  entry("t-w3", "Inventur über Nacht", "Lager", "Lieferung", "2026-12-04T22:00", "2026-12-05T06:00"),
  entry("t-w4", "Ремонт велосипеда", "Иван", "Reparatur", "2026-12-03T09:30", "2026-12-03T10:30"),
  entry("t-w5", "🔧 Kurztermin", "", "Abholung", "2026-12-03T10:00", "2026-12-03T10:15"),
];

export const calendarFixture = (variant: CalendarVariant = "plain") => ({
  entries: variant === "worst" ? worst : variant === "empty" ? [] : plain,
  selected: variant === "plain" ? "t-01" : undefined,
});
