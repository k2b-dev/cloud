import { fail, ok } from "@k2b/stdlib";
import { z } from "zod";
import type { PurgeGuard } from "./trash-contracts";

const Stamp = z.string().datetime({ offset: true });
const DAY_MS = 86_400_000;
const unavailable = () =>
  fail({ code: "PURGE_GUARD_UNAVAILABLE", message: "Holds and retention cannot be checked right now. Try again.", status: 503 });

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
