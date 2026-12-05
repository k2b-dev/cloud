import type { ExpiredRecord } from "../../../v2/retention-contracts";
import type { ExpiredView } from "../trash/expired-api";

const TABLES = {
  rechnungen: { id: "a3333333-3333-4333-8333-333333333333", label: "Rechnungen" },
  auftraege: { id: "a1111111-1111-4111-8111-111111111111", label: "Aufträge" },
  kunden: { id: "a2222222-2222-4222-8222-222222222222", label: "Kunden" },
} as const;

/** Werkstatt's drafts past their period (mockup cloud-dev/grids-frist-pruefen v1): ten, the two of Kunden held. */
const DRAFTS: [string, keyof typeof TABLES, string, string, boolean][] = [
  ["Angebot · Küche Lindqvist", "rechnungen", "2026-08-25T10:30:00.000Z", "2026-11-23T10:30:00.000Z", false],
  ["Entwurf · Haus Bergmann", "rechnungen", "2026-08-20T10:30:00.000Z", "2026-11-18T10:30:00.000Z", false],
  ["Nachtrag · Campus-Café Nord", "rechnungen", "2026-08-18T10:30:00.000Z", "2026-11-16T10:30:00.000Z", false],
  ["Montage Regalwand", "auftraege", "2026-08-14T10:30:00.000Z", "2026-11-12T10:30:00.000Z", false],
  ["Wartung · Kühlhaus Auental", "auftraege", "2026-08-11T10:30:00.000Z", "2026-11-09T10:30:00.000Z", false],
  ["Seilerei Hagen", "kunden", "2026-07-02T10:30:00.000Z", "2026-09-30T10:30:00.000Z", true],
  ["Glaserei Ost", "kunden", "2026-06-30T10:30:00.000Z", "2026-09-28T10:30:00.000Z", true],
  ["Auftrag 1042", "auftraege", "2026-06-20T10:30:00.000Z", "2026-09-18T10:30:00.000Z", false],
  ["Material · Druckerei Falk", "rechnungen", "2025-12-12T10:30:00.000Z", "2026-03-12T10:30:00.000Z", false],
  ["Holzregal · Bauhof Nordtal", "auftraege", "2025-11-03T10:30:00.000Z", "2026-02-01T10:30:00.000Z", false],
];

export const expiredFixture = (): ExpiredView => ({
  generation: 4,
  remaining: DRAFTS.length,
  held: DRAFTS.filter((draft) => draft[4]).length,
  next: null,
  entries: DRAFTS.map(
    ([title, table, deletedAt, eligibleAt, held], index): ExpiredRecord => ({
      table,
      tableId: TABLES[table].id,
      recordId: String(index + 101),
      revision: 1,
      deletionId: `0192f5b0-0000-7000-8000-${String(index + 1).padStart(12, "0")}`,
      deletedAt,
      eligibleAt,
      held,
      tableLabel: TABLES[table].label,
      title,
    }),
  ),
});

/** A review with more drafts than a page shows, and the chosen limit of 20 within reach. */
export const manyExpiredFixture = (): ExpiredView => {
  const page = expiredFixture();
  const entries = Array.from({ length: 30 }, (_, index) => ({
    ...page.entries[index % 5]!,
    recordId: String(index + 201),
    title: `Entwurf ${index + 1}`,
    held: false,
  }));
  return { ...page, entries, remaining: 64, held: 0, next: "bmV4dA" };
};
