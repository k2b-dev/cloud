import type { sql } from "@k2b/cloud";

type Db = typeof sql;

/** Call under the commit's resource lock, before releasing the reservation. */
export async function recordSyncSuccess(db: Db, resourceId: string, runId: string, stats: Record<string, unknown>) {
  const [recorded] = await db<{ id: string }[]>`
    INSERT INTO mail.sync_runs
      (id, remote_resource_id, binding_id, fence_token, generation, kind, state, stats, started_at, finished_at)
    SELECT id, remote_resource_id, binding_id, fence_token, generation, kind, 'completed', stats || ${stats}::jsonb, started_at, now()
    FROM mail.active_sync_runs WHERE remote_resource_id = ${resourceId}::uuid AND id = ${runId}::uuid
    RETURNING id
  `;
  if (!recorded) throw Object.assign(new Error("Sync claim expired before commit"), { code: "STALE_SYNC_FENCE" });
}

/** Closing an uncommitted attempt must never release the next owner's claim or advance its checkpoint. */
export async function closeSyncClaim(
  db: Db,
  resourceId: string,
  fence: { runId: string; token: number; generation: number },
  failure?: { state: "failed" | "stale_fence"; code: string; message: string },
) {
  await db`
    WITH owned AS MATERIALIZED (
      SELECT * FROM mail.active_sync_runs
      WHERE remote_resource_id = ${resourceId}::uuid AND id = ${fence.runId}::uuid
        AND fence_token = ${fence.token} AND generation = ${fence.generation}
      FOR UPDATE
    ), cleared AS (
      UPDATE mail.remote_resources resource
      SET sync_run_id = NULL, sync_run_binding_id = NULL, sync_run_kind = NULL,
        sync_run_folder_id = NULL, sync_run_started_at = NULL,
        sync_recovery_pending = CASE WHEN ${failure?.state === "failed"} AND NOT (owned.stats ? 'folderId')
          THEN true ELSE resource.sync_recovery_pending END
      FROM owned WHERE resource.id = owned.remote_resource_id AND resource.sync_run_id = owned.id
      RETURNING owned.*
    ), failed_folder AS (
      UPDATE mail.folders folder SET sync_recovery_pending = true
      FROM cleared WHERE ${failure?.state === "failed"} AND folder.id = (cleared.stats ->> 'folderId')::uuid
        AND folder.remote_resource_id = cleared.remote_resource_id AND folder.sync_recovery_pending IS NOT TRUE
    )
    INSERT INTO mail.sync_runs
      (id, remote_resource_id, binding_id, fence_token, generation, kind, state, stats, error_code, error_message, started_at, finished_at)
    SELECT id, remote_resource_id, binding_id, fence_token, generation, kind, ${failure?.state ?? null}::text, stats,
      ${failure?.code ?? null}::text, ${failure?.message ?? null}::text, started_at, now()
    FROM cleared WHERE ${Boolean(failure)}
  `;
}
