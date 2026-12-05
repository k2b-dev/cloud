import { fail, ok } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import type { BaseCaller } from "./access";
import {
  installPurgeGuard,
  installRecordPurgeGuard,
  installSchemaHoldGuard,
  type PurgeGuard,
  type SchemaContentTarget,
} from "./trash-contracts";

const Stamp = z.string().datetime({ offset: true });
const DAY_MS = 86_400_000;
const unavailable = () =>
  fail({ code: "PURGE_GUARD_UNAVAILABLE", message: "Holds and retention cannot be checked right now. Try again.", status: 503 });

/** Backup restore and cleanup; permanent deletion of a base takes `retentionBasePurgeGuard`. */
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

/**
 * Permanent deletion of a trashed base, under the purge's base lock after its Manage check. It removes every object and
 * table incarnation, so any active Hold of the base blocks it. Each set period of an incarnation the inventory still
 * holds, in the base or a backup, must have run since the base's deletion; null keeps that table's content. A table
 * without a policy does not hold the base back. An incomplete inventory refuses. Policies outlive their tables, so
 * they are read per bounded inventory page, never all of a base's history at once.
 */
export const retentionBasePurgeGuard: PurgeGuard = async (target, { tx, caller }) => {
  if (target.kind !== "base" || !("deletion" in target) || !caller || !Stamp.safeParse(target.deletion.deletedAt).success)
    return unavailable();
  const [state] = await tx<{ held: boolean; policies: boolean }[]>`SELECT
    EXISTS (SELECT 1 FROM grids.v2_preservation_holds WHERE base_id=${target.baseId}::uuid AND released_at IS NULL) AS held,
    EXISTS (SELECT 1 FROM grids.v2_retention_policies WHERE base_id=${target.baseId}::uuid) AS policies`;
  if (!state) return unavailable();
  if (state.held) return fail({ code: "PURGE_HELD", message: "A preservation hold prevents permanently deleting this base.", status: 409 });
  if (!state.policies) return ok();
  let longest = 0;
  let after: string | undefined;
  do {
    const objects = await target.contents({ after });
    for (const object of objects.entries) {
      if (!object.complete) return unavailable();
      let tableAfter: string | undefined;
      do {
        const tables = await object.tables({ after: tableAfter });
        if (!tables.complete) return unavailable();
        if (tables.entries.length) {
          const ids = tables.entries.map((table) => table.id.toLowerCase());
          const [page] = await tx<{ disabled: boolean; longest: number | null }[]>`SELECT
            coalesce(bool_or(minimum_days IS NULL), false) AS disabled, max(minimum_days) AS longest
            FROM grids.v2_retention_policies WHERE base_id=${target.baseId}::uuid AND table_id=ANY(${ids}::uuid[])`;
          if (!page) return unavailable();
          if (page.disabled)
            return fail({
              code: "RETENTION_POLICY_REQUIRED",
              message: "A table of this base keeps its records without a retention period that permits destruction.",
              status: 409,
            });
          longest = Math.max(longest, page.longest ?? 0);
        }
        tableAfter = tables.next ?? undefined;
      } while (tableAfter);
    }
    after = objects.next ?? undefined;
  } while (after);
  if (Date.now() < Date.parse(target.deletion.deletedAt) + longest * DAY_MS)
    return fail({ code: "RETENTION_PENDING", message: "A table retention period of this base has not elapsed.", status: 409 });
  return ok();
};

/** The startup binding for base targets: backup operations and permanent deletion each take their own decision. */
export const retentionBaseGuard: PurgeGuard = (target, context) =>
  target.kind === "base" && "deletion" in target ? retentionBasePurgeGuard(target, context) : retentionBackupHoldGuard(target, context);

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
 * Bound separately at startup so this decision applies only to records.
 * The existing request selects the exact record revision; expiry never schedules a removal.
 */
export const retentionPurgeGuard: PurgeGuard = async (target, { tx, caller }) => {
  // Records only: bases and their backups take `retentionBaseGuard`.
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

/** The process start binds these decisions; a test of the production path binds the same. */
export const installRetentionGuards = (): void => {
  installSchemaHoldGuard(retentionSchemaHoldGuard);
  installPurgeGuard(retentionBaseGuard);
  installRecordPurgeGuard(retentionPurgeGuard);
};
