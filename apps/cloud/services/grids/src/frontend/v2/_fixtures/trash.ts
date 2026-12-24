import type { TrashEntry, TrashTable, TrashView } from "../trash/model";

export const TRASH_TABLE: TrashTable = { name: "rechnungen", label: "Rechnung", fields: [{ name: "title", type: "text" }] };
const names = [
  "Angebot · Küche Lindqvist",
  "Entwurf · Haus Bergmann",
  "Nachtrag · Campus-Café Nord",
  "Material · Druckerei Falk",
  "Montage · Bauhof Nordtal",
  "Holzregal · Seilerei Hagen",
  "Fenster · Glaserei Ost",
  "Wartung · Kühlhaus Auental",
  "Anfahrt · Familie Oswald",
  "Oberfläche · Lackfabrik Nordhaus",
  "Einbau · Holzwerk Brandt",
  "Beschläge · Metallbau Kessler",
];
const worst = [
  "Angebotsnachtrag zur denkmalgerechten Wiederherstellung der historischen Holzfenster und Eingangstüren",
  "Bestellnummer_2026_Internationales_Kulturzentrum_Nordfluegel_Instandsetzung_und_Montage",
  "李",
  "اتفاقية ترميم نوافذ المبنى التاريخي",
  "Werkbank 🪵 Maßanfertigung",
  "A",
];
export const trashFixture = (bases = false, permission: "read" | "write" | "admin" = "admin", extreme = false): TrashView => ({
  next: null,
  ...(!bases ? { total: extreme ? worst.length : names.length, totalCapped: false } : {}),
  entries: (extreme ? worst : names).map(
    (name, index): TrashEntry => ({
      id: bases ? `0192f5a0-0000-7000-8000-${String(index + 1).padStart(12, "0")}` : String(index + 1),
      name,
      icon: bases ? "database" : "file-text",
      color: bases ? "#c2410c" : "#008f4c",
      deletedAt: `2026-11-${String(30 - index).padStart(2, "0")}T09:30:00.000Z`,
      deletedBy: `account:0192f5a0-0000-7000-8000-000000000001`,
      person:
        extreme && index === 1
          ? undefined
          : {
              id: "account:0192f5a0-0000-7000-8000-000000000001",
              name: extreme ? "Aleksandra Wiśniewska-Kowalczyk" : index % 2 ? "Jonas Weber" : "Anna Roth",
              kind: "user",
            },
      version: bases ? { deletionId: `0192f5a0-0000-7000-8000-${String(index + 101).padStart(12, "0")}` } : { revision: index + 3 },
      restore: bases ? permission === "admin" : permission !== "read",
      purge: permission === "admin",
      purgeStarted: false,
    }),
  ),
});

/** A thousand deleted drafts stay behind ten bounded pages, including in the harness's initial snapshot. */
export const largeTrashFixture = (after = 0): TrashView => {
  const template = trashFixture().entries[0]!;
  return {
    next: after + 100 < 1000 ? String(after + 100) : null,
    total: 1000,
    totalCapped: false,
    entries: Array.from({ length: 100 }, (_, index) => ({
      ...template,
      id: String(after + index + 1),
      name: `Montageauftrag ${after + index + 1}`,
    })),
  };
};

/** API fixture at the same raw boundary as the real service; names survive a confirming read. */
export const rawTrashFixture = (page: TrashView) => ({
  next: page.next,
  total: page.total,
  totalCapped: page.totalCapped,
  people: Object.fromEntries(page.entries.filter((entry) => entry.person).map((entry) => [entry.deletedBy, entry.person])),
  entries: page.entries.map((entry) => {
    const deletion = { deletionId: "0192f5a0-0000-7000-8000-000000000099", deletedAt: entry.deletedAt, deletedBy: entry.deletedBy };
    return "revision" in entry.version
      ? {
          record: { id: Number(entry.id), revision: entry.version.revision, title: entry.name },
          deletion,
          people: entry.person ? { [entry.deletedBy]: entry.person } : {},
          purgeStartedAt: entry.purgeStarted ? entry.deletedAt : null,
        }
      : {
          base: { id: entry.id, name: entry.name, icon: entry.icon, color: "orange", updatedAt: entry.deletedAt },
          deletion: { ...deletion, ...entry.version },
          permission: entry.purge ? "admin" : "read",
          purgeStartedAt: entry.purgeStarted ? entry.deletedAt : null,
        };
  }),
});
