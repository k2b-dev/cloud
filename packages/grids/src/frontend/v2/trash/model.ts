import { z } from "zod";
import type { TrashBase } from "../../../v2/bases";
import type { V2Person } from "../../../v2/people";
import type { TrashRecordsPage } from "../../../v2/records";
import type { TrashPage } from "../../../v2/trash-contracts";
import { baseColor } from "../bases/identity";
import { GRIDS_ACCENT } from "../paths";

export type TrashEntry = {
  id: string;
  name: string;
  icon: string;
  color: string;
  deletedAt: string;
  deletedBy: string;
  person: V2Person | undefined;
  version: { deletionId: string } | { revision: number };
  restore: boolean;
  purge: boolean;
  purgeStarted: boolean;
};
export type TrashView = TrashPage<TrashEntry> & { total?: number; totalCapped?: boolean };
export type TrashTable = { name: string; label: string; fields: readonly { name: string; type: string }[] };

export const baseTrashView = (page: TrashPage<TrashBase> & { people: Record<string, V2Person> }): TrashView => ({
  next: page.next,
  entries: page.entries.map(({ base, deletion, permission, purgeStartedAt }) => ({
    id: base.id,
    name: base.name,
    icon: base.icon,
    color: baseColor(base.color) ?? GRIDS_ACCENT,
    deletedAt: deletion.deletedAt,
    deletedBy: deletion.deletedBy,
    person: page.people[deletion.deletedBy],
    version: { deletionId: deletion.deletionId },
    restore: permission === "admin" && !purgeStartedAt,
    purge: permission === "admin",
    purgeStarted: !!purgeStartedAt,
  })),
});

export const recordTrashView = (page: TrashRecordsPage, table: TrashTable, permission: "read" | "write" | "admin"): TrashView => ({
  next: page.next,
  total: page.total,
  totalCapped: page.totalCapped,
  entries: page.entries.map(({ record, deletion, people, purgeStartedAt }) => {
    const id = z.number().int().positive().safe().parse(record.id);
    const revision = z.number().int().nonnegative().safe().parse(record.revision);
    const title = table.fields
      .filter((field) => field.type === "text" || field.type === "sequence")
      .map((field) => record[field.name])
      .find((value) => (typeof value === "string" && value !== "") || typeof value === "number");
    return {
      id: String(id),
      name: title === undefined ? `${table.label} ${id}` : String(title),
      icon: "file-text",
      color: GRIDS_ACCENT,
      deletedAt: deletion.deletedAt,
      deletedBy: deletion.deletedBy,
      person: people[deletion.deletedBy],
      version: { revision },
      restore: permission !== "read" && !purgeStartedAt,
      purge: permission === "admin",
      purgeStarted: !!purgeStartedAt,
    };
  }),
});
