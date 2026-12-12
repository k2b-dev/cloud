import { fail, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import type { AuditErasureTarget } from "../engine/audit-erasure";

const DAY_MS = 86_400_000;

/** The same current retention decision before start and before every destructive attempt, under the base lock. */
export async function checkAuditImageRetention(
  tx: SQL,
  baseId: string,
  targets: AuditErasureTarget[],
  now: string,
  signal: AbortSignal,
): Promise<Result<void>> {
  signal.throwIfAborted();
  const ids = [...new Set(targets.map((target) => target.tableId.toLowerCase()))];
  const rows = await tx<{ table_id: string; minimum_days: number | null; held: boolean }[]>`
    SELECT selected.table_id,p.minimum_days, EXISTS (
      SELECT 1 FROM grids.preservation_holds h WHERE h.base_id=${baseId}::uuid AND h.released_at IS NULL
        AND (h.table_id IS NULL OR h.table_id=selected.table_id)) AS held
    FROM unnest(${ids}::uuid[]) AS selected(table_id) LEFT JOIN grids.retention_policies p
      ON p.base_id=${baseId}::uuid AND p.table_id=selected.table_id`;
  const at = Date.parse(now);
  for (const target of targets) {
    const policy = rows.find((row) => row.table_id === target.tableId.toLowerCase());
    if (!policy) return fail({ code: "PURGE_GUARD_UNAVAILABLE", message: "Image retention cannot be checked right now.", status: 503 });
    if (policy.held) return fail({ code: "PURGE_HELD", message: "A preservation hold protects these audit images.", status: 409 });
    if (policy.minimum_days === null)
      return fail({ code: "RETENTION_POLICY_REQUIRED", message: "Set a retention period before destroying audit images.", status: 409 });
    const stamps = [...(target.before ? [target.event.at] : []), ...(target.after ? [target.event.successor?.at] : [])];
    for (const stamp of stamps) {
      if (!stamp || !Number.isFinite(Date.parse(stamp)))
        return fail({ code: "RETENTION_UNRESOLVED", message: "The image has no confirmed superseding event.", status: 409 });
      if (at < Date.parse(stamp) + policy.minimum_days * DAY_MS)
        return fail({ code: "RETENTION_PENDING", message: "The image retention period has not elapsed.", status: 409 });
    }
  }
  signal.throwIfAborted();
  return ok();
}
