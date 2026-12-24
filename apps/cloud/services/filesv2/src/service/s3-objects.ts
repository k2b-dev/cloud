import { sql, storage } from "@k2b/cloud";
import { coreSettings, type ObjectStoreFile } from "@k2b/cloud/services";

/** The objects of one bucket in the Files package area: `storage` or `storage.bucket(id)`. */
export type S3Objects = { file(key: string): ObjectStoreFile };

const DELETION_BATCH = 100;
const DELETION_CONCURRENCY = 8;
const DELETION_BATCHES_PER_RUN = 10;
const RETRY_MINUTES = [1, 5, 30, 120, 720];

/** Writers that add a reference to an existing object and the sweep that deletes it take the same lock per object. */
export async function lockObjects(tx: typeof sql, keys: readonly string[]): Promise<void> {
  if (keys.length === 0) return;
  // One statement, in one key order for every caller, so two lockers never wait on each other in a cycle.
  await tx`
    SELECT pg_advisory_xact_lock(hashtextextended('filesv2:s3-object:' || key, 0))
    FROM (SELECT DISTINCT key COLLATE "C" AS key FROM unnest(${sql.array([...keys], "text")}::text[]) AS given(key) ORDER BY 1) ordered`;
}

/** How long an object without a revision stays, for statements that queue the objects of the rows they delete. */
export const deletionDelayDays = (): Promise<number> => coreSettings.get<number>("storage.deleted_object_retention_days");

/**
 * Queue objects that may have lost their last revision. Deletion waits for `storage.deleted_object_retention_days`, so a
 * database restored from a backup of that age still finds its bytes; the sweep deletes an object only if no revision
 * names it then. Every lost reference adds its own row and with it a later deadline: a backup from before the last one
 * was lost needs the bytes for the full delay after that.
 */
export async function scheduleObjectDeletions(tx: typeof sql, keys: readonly string[]): Promise<void> {
  if (keys.length === 0) return;
  const days = await deletionDelayDays();
  await tx`INSERT INTO filesv2.s3_object_deletions (object_key, due_at)
    SELECT key, now() + make_interval(days => ${days}) FROM unnest(${sql.array([...new Set(keys)], "text")}::text[]) AS key`;
}

/**
 * Keep a queued object due one full delay from now. An upload session queues its object when it starts; before the
 * object takes shape at the end of a long upload, its due date moves, so the sweep cannot delete it before publication
 * takes it off the queue. A sweep that already claimed the row finishes first, then the row is gone and a new one is
 * queued. No object lock: the sweep locks rows before objects, and this would lock them the other way round.
 */
export async function postponeObjectDeletion(key: string): Promise<void> {
  const days = await deletionDelayDays();
  await sql`
    WITH moved AS (
      UPDATE filesv2.s3_object_deletions SET due_at = now() + make_interval(days => ${days}) WHERE object_key = ${key} RETURNING 1
    )
    INSERT INTO filesv2.s3_object_deletions (object_key, due_at)
    SELECT ${key}, now() + make_interval(days => ${days}) WHERE NOT EXISTS (SELECT 1 FROM moved)`;
}

/**
 * Delete due objects that no revision names and that no later row keeps longer, in bounded batches. A failed delete stays
 * queued with a growing delay and its error, so the next maintenance run retries it.
 */
export async function sweepObjectDeletions(
  input: { signal: AbortSignal; heartbeat?: () => Promise<unknown> },
  objects: { file(key: string): Pick<ObjectStoreFile, "delete"> } = storage,
) {
  let deleted = 0;
  let kept = 0;
  let failed = 0;
  for (let batch = 0; batch < DELETION_BATCHES_PER_RUN && !input.signal.aborted; batch++) {
    await input.heartbeat?.();
    const claimed = await sql.begin(async (tx) => {
      const rows = await tx<{ id: string; object_key: string; attempts: number }[]>`
        SELECT id, object_key, attempts FROM filesv2.s3_object_deletions WHERE due_at <= now()
        ORDER BY due_at LIMIT ${DELETION_BATCH} FOR UPDATE SKIP LOCKED`;
      if (rows.length === 0) return 0;
      const keys = [...new Set(rows.map((row) => row.object_key))];
      await lockObjects(tx, keys);
      // One statement, so one snapshot: a removal that commits meanwhile shows its revision or its later row, never neither.
      const used = new Set(
        (
          await tx<{ object_key: string }[]>`
            SELECT object_key FROM filesv2.s3_revisions WHERE object_key = ANY(${sql.array(keys, "text")}::text[])
            UNION
            SELECT object_key FROM filesv2.s3_object_deletions WHERE object_key = ANY(${sql.array(keys, "text")}::text[]) AND due_at > now()`
        ).map((row) => row.object_key),
      );
      const errors = new Map<string, string>();
      const unused = keys.filter((key) => !used.has(key));
      const tried = new Set<string>();
      for (let start = 0; start < unused.length && !input.signal.aborted; start += DELETION_CONCURRENCY) {
        const group = unused.slice(start, start + DELETION_CONCURRENCY);
        for (const key of group) tried.add(key);
        await Promise.all(
          group.map((key) =>
            objects
              .file(key)
              .delete()
              .catch((error: unknown) => {
                errors.set(key, error instanceof Error ? error.name : "delete_failed");
              }),
          ),
        );
      }
      kept += used.size;
      deleted += tried.size - errors.size;
      failed += errors.size;
      // After an abort, keys not tried yet stay queued as they were and are due again on the next run.
      const done = rows.filter((row) => used.has(row.object_key) || (tried.has(row.object_key) && !errors.has(row.object_key)));
      const retry = rows.filter((row) => errors.has(row.object_key));
      await tx`DELETE FROM filesv2.s3_object_deletions WHERE id = ANY(${sql.array(
        done.map((row) => row.id),
        "uuid",
      )}::uuid[])`;
      if (retry.length > 0)
        await tx`
          UPDATE filesv2.s3_object_deletions d SET attempts = d.attempts + 1, last_error = r.error,
            due_at = now() + make_interval(mins => r.minutes)
          FROM unnest(${sql.array(
            retry.map((row) => row.id),
            "uuid",
          )}::uuid[], ${sql.array(
            retry.map((row) => errors.get(row.object_key)!),
            "text",
          )}::text[], ${sql.array(
            retry.map((row) => String(RETRY_MINUTES[Math.min(row.attempts, RETRY_MINUTES.length - 1)])),
            "text",
          )}::int[]) AS r(id, error, minutes)
          WHERE d.id = r.id`;
      return rows.length;
    });
    if (claimed < DELETION_BATCH) break;
  }
  return { deleted, kept, failed };
}
