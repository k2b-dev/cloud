import type { TrashEntry } from "../../../lib/trash";

/** Invented notes in the trash, in the order the server sends them: the last deletion first. */
export const trashedSample = (sample: string): TrashEntry[] => {
  const entry = (id: string, title: string, subnotes: number, deletedBy: string | null, day: string, gone: string): TrashEntry => ({
    id,
    title,
    icon: null,
    subnotes,
    deletedAt: `${day}T09:30:00.000Z`,
    deletedBy,
    expiresAt: `${gone}T09:30:00.000Z`,
  });
  if (sample === "empty") return [];
  const normal = [
    entry("T00001", "Inventur", 2, "Ada Renz", "2026-11-20", "2026-12-20"),
    entry("T00002", "Messe Leipzig", 0, "Jonas Kern", "2026-11-18", "2026-12-18"),
    entry("T00003", "", 0, null, "2026-11-02", "2026-12-02"),
  ];
  if (sample === "long")
    return Array.from({ length: 120 }, (_, at) =>
      entry(`L${10001 + at}`, `Packliste ${at + 1}`, 0, "Ada Renz", "2026-11-20", "2026-12-20"),
    );
  return sample === "worst"
    ? [
        entry(
          "T00901",
          "Statikberechnungsnachweisprüfungsergebnisprotokollzusammenfassung_final_v12_wirklich_final",
          1240,
          "Maximiliane Alexandra von Hohenzollern-Sigmaringen-Wittelsbach",
          "2026-11-20",
          "2026-12-20",
        ),
        entry("T00902", "倉庫の棚卸し手順書_二〇二六年度版_東京第三物流センター", 0, "山田", "2026-11-19", "2026-12-19"),
        entry("T00903", "خطة توزيع المستودع للربع الأول", 1, "🚚", "2026-11-18", "2026-12-18"),
        ...normal,
      ]
    : normal;
};
