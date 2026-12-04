import { fail, ok } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import type { BaseCaller } from "./access";
import type { PurgeGuard, SchemaContentTarget } from "./trash-contracts";

const Stamp = z.string().datetime({ offset: true });
const DAY_MS = 86_400_000;
const unavailable = () =>
  fail({ code: "PURGE_GUARD_UNAVAILABLE", message: "Holds and retention cannot be checked right now. Try again.", status: 503 });

/** Only backup operations are enabled by this runtime binding; purge still needs its complete fences. */
export const retentionBackupHoldGuard: PurgeGuard = async (target, { tx, caller }) => {
  if (target.kind !== "base" || (target.operation !== "backup_restore" && target.operation !== "backup_cleanup")) return unavailable();
  if (target.operation === "backup_restore" && !caller) return unavailable();
  const [state] = await tx<{ base_held: boolean; table_held: boolean }[]>`SELECT
    EXISTS (SELECT 1 FROM grids.v2_preservation_holds WHERE base_id=${target.baseId}::uuid AND released_at IS NULL AND table_id IS NULL) AS base_held,
    EXISTS (SELECT 1 FROM grids.v2_preservation_holds WHERE base_id=${target.baseId}::uuid AND released_at IS NULL AND table_id IS NOT NULL) AS table_held`;
  if (!state) return unavailable();
  const held = () =>
    fail({ code: "PURGE_HELD", message: "A preservation hold prevents restoring this base or removing its backups.", status: 409 });
  // Restore replaces the whole active generation, including every held table and field.
  if (state.base_held || (state.table_held && target.operation === "backup_restore")) return held();
  if (!state.table_held) return ok();
  // Cleanup supplies only the exact objects it will remove, including historical incarnations.
  let after: string | undefined;
  do {
    const objects = await target.contents({ after });
    for (const object of objects.entries) {
      if (!object.complete) return unavailable();
      let tableAfter: string | undefined;
      do {
        const tables = await object.tables({ after: tableAfter });
        if (!tables.complete) return unavailable();
        const ids = tables.entries.map((table) => table.id);
        const [match] = await tx<{ held: boolean }[]>`SELECT EXISTS (
          SELECT 1 FROM grids.v2_preservation_holds WHERE base_id=${target.baseId}::uuid AND released_at IS NULL AND table_id=ANY(${ids}::uuid[])
        ) AS held`;
        if (!match) return unavailable();
        if (match.held) return held();
        tableAfter = tables.next ?? undefined;
      } while (tableAfter);
    }
    after = objects.next ?? undefined;
  } while (after);
  return ok();
};

/** Manage and the base lock are owned by the schema service and retained through its write. */
export async function retentionSchemaHoldGuard(target: SchemaContentTarget, { tx, caller }: { tx: SQL; caller?: BaseCaller }) {
  if (!caller) return unavailable();
  const tables = target.tables.map((table) => table.tableId);
  const [state] = await tx<{ held: boolean }[]>`SELECT EXISTS (
    SELECT 1 FROM grids.v2_preservation_holds WHERE base_id=${target.baseId}::uuid AND released_at IS NULL
      AND (table_id IS NULL OR table_id=ANY(${tables}::uuid[]))
  ) AS held`;
  if (!state) return unavailable();
  return state.held
    ? fail({ code: "PURGE_HELD", message: "A preservation hold prevents changing these table contents.", status: 409 })
    : ok();
}

/**
 * Record-removal decision under the caller's base lock, after its Manage check.
 * Deliberately not bound at startup until every destructive path has its guard.
 * The existing request selects the exact record revision; expiry never schedules a removal.
 */
export const retentionPurgeGuard: PurgeGuard = async (target, { tx, caller }) => {
  // Base/backup destruction also needs physical fences and external destruction state.
  // Never authorize those operations with this incomplete record-only integration.
  if (target.kind !== "record" || !caller || !Stamp.safeParse(target.deletion.deletedAt).success) return unavailable();
  const [state] = await tx<{ minimum_days: number | null; held: boolean }[]>`
    SELECT p.minimum_days, EXISTS (
      SELECT 1 FROM grids.v2_preservation_holds h WHERE h.base_id=${target.baseId}::uuid
        AND h.released_at IS NULL AND (h.table_id IS NULL OR h.table_id=${target.tableId}::uuid)
    ) AS held FROM (SELECT 1) AS one
    LEFT JOIN grids.v2_retention_policies p ON p.base_id=${target.baseId}::uuid AND p.table_id=${target.tableId}::uuid`;
  if (!state) return unavailable();
  if (state.held)
    return fail({ code: "PURGE_HELD", message: "A preservation hold prevents removing this draft from the trash.", status: 409 });
  if (state.minimum_days === null)
    return fail({
      code: "RETENTION_POLICY_REQUIRED",
      message: "Set a table retention period before removing this draft from the trash.",
      status: 409,
    });
  const eligibleAt = Date.parse(target.deletion.deletedAt) + state.minimum_days * DAY_MS;
  if (Date.now() < eligibleAt)
    return fail({ code: "RETENTION_PENDING", message: "The table retention period for this draft has not elapsed.", status: 409 });
  return ok();
};
