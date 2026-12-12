import { fail, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";

/** Hold creation calls this under its authority → base lock, before writing the Hold. */
export async function checkHoldAdmission(baseId: string, tx: SQL, table?: string): Promise<Result<void>> {
  const [pending] = await tx`SELECT 1 FROM grids.bases b WHERE b.id=${baseId}::uuid
    AND (b.purge_started_at IS NOT NULL OR EXISTS (
      SELECT 1 FROM grids.record_purges p WHERE p.base_id=b.id AND p.completed_at IS NULL
        AND (${table ?? null}::text IS NULL OR p.table_name=${table ?? null}))
      OR EXISTS (SELECT 1 FROM grids.content_destructions d WHERE d.base_id=b.id AND d.state='unknown'))`;
  // Unknown completion is also pending: storage may already have committed.
  // A table name conservatively includes an older incarnation's unresolved intent.
  return pending
    ? fail({
        code: "PURGE_IN_PROGRESS",
        message: "Content removal is unresolved. Establish its outcome before placing a hold.",
        status: 409,
      })
    : ok();
}
