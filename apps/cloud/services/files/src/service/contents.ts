import { sql, storage } from "@k2b/cloud";
import { coreSettings, logger, type ObjectStoreFile } from "@k2b/cloud/services";

const log = logger("files:contents");

const DELETION_BATCH = 100;
const DELETION_CONCURRENCY = 8;
const DELETION_BATCHES_PER_RUN = 10;
const RETRY_MINUTES = [1, 5, 30, 120, 720];

/** Where contents are: this application's private area of the object storage. Tests put a broken one in its place. */
export type ContentStore = { file(key: string): Pick<ObjectStoreFile, "write" | "stat" | "stream" | "delete"> };
export const contentStore: ContentStore = storage;
export const contentKey = (contentId: string) => `contents/${contentId}`;

/**
 * Writes down that a content is about to arrive, before its first byte does. If the process ends anywhere after that,
 * the content is deleted a day later. Storing the version takes the note back in the same transaction (`claimContent`).
 * An upload may take longer than a day. Then a deletion finds nothing yet and removes the note, so every upload that ends
 * without a version writes a new one (`upload`). That day also covers a request that object storage finishes late.
 */
export const announceContent = async (contentId: string): Promise<void> => {
  await sql`INSERT INTO files.content_deletions (content_id, due_at) VALUES (${contentId}::uuid, now() + interval '1 day')`;
};

/**
 * The part of a statement that takes the note back, with one row when the content is safe to use. There is none when the
 * deletion has begun, also when it failed: then nobody knows whether the content is still there.
 */
export const claimContent = (contentId: string) =>
  sql`DELETE FROM files.content_deletions WHERE content_id = ${contentId}::uuid AND attempts = 0 RETURNING content_id`;

/**
 * Gives every content that lost a version since the last run its date. The operator's delay counts from the moment the
 * version went, so a database restored from a backup of that age still finds its contents. Later changes of the setting
 * leave the date as it is.
 */
const setDates = async (): Promise<void> => {
  const days = await coreSettings.get<number>("storage.deleted_object_retention_days");
  await sql`UPDATE files.content_deletions SET due_at = queued_at + make_interval(days => ${days}::int) WHERE due_at IS NULL`;
};

/**
 * Deletes the contents that are due, that no version uses, and that no later row keeps longer, in bounded batches. Each
 * version that goes adds its own row and with it a later date: a backup from before the last one went needs the content
 * for the full delay after that. A deletion that fails stays queued with its error and is tried again, each time later.
 *
 * A copy that adds a version to a content at the same moment holds the version it copies until it is stored
 * (`copyEntry`). So the one statement below, which sees one state, always finds the old version, the new one, or both.
 */
export const sweepContents = async (
  input: { signal: AbortSignal; heartbeat?: () => Promise<unknown> },
  contents: { file(key: string): Pick<ObjectStoreFile, "delete"> } = contentStore,
) => {
  let deleted = 0;
  let kept = 0;
  let failed = 0;
  if (!input.signal.aborted) await setDates();
  for (let batch = 0; batch < DELETION_BATCHES_PER_RUN && !input.signal.aborted; batch++) {
    await input.heartbeat?.();
    const claimed = await sql.begin(async (tx) => {
      const rows = await tx<{ id: string; content_id: string; attempts: number }[]>`
        SELECT id::text, content_id, attempts FROM files.content_deletions WHERE due_at <= now()
        ORDER BY due_at, id LIMIT ${DELETION_BATCH} FOR UPDATE SKIP LOCKED`;
      if (rows.length === 0) return 0;
      const ids = [...new Set(rows.map((row) => row.content_id))];
      const used = new Set(
        (
          await tx<{ content_id: string }[]>`
            SELECT content_id FROM files.versions WHERE content_id = ANY(${sql.array(ids, "uuid")}::uuid[])
            UNION
            SELECT content_id FROM files.content_deletions
            WHERE content_id = ANY(${sql.array(ids, "uuid")}::uuid[]) AND (due_at IS NULL OR due_at > now())`
        ).map((row) => row.content_id),
      );
      const errors = new Map<string, string>();
      const unused = ids.filter((id) => !used.has(id));
      const tried = new Set<string>();
      for (let start = 0; start < unused.length && !input.signal.aborted; start += DELETION_CONCURRENCY) {
        const group = unused.slice(start, start + DELETION_CONCURRENCY);
        for (const id of group) tried.add(id);
        await Promise.all(
          group.map((id) =>
            contents
              .file(contentKey(id))
              .delete()
              .catch((error: unknown) => {
                errors.set(id, error instanceof Error ? error.name : "delete_failed");
              }),
          ),
        );
      }
      kept += used.size;
      deleted += tried.size - errors.size;
      failed += errors.size;
      // After an abort, contents that were not tried stay queued as they were and are due again in the next run.
      const done = rows.filter((row) => used.has(row.content_id) || (tried.has(row.content_id) && !errors.has(row.content_id)));
      const retry = rows.flatMap((row) => {
        const error = errors.get(row.content_id);
        return error ? [{ id: row.id, error, minutes: RETRY_MINUTES[Math.min(row.attempts, RETRY_MINUTES.length - 1)] ?? 720 }] : [];
      });
      await tx`DELETE FROM files.content_deletions WHERE id = ANY(${sql.array(
        done.map((row) => row.id),
        "text",
      )}::bigint[])`;
      for (const { id, error, minutes } of retry)
        await tx`
          UPDATE files.content_deletions SET attempts = attempts + 1, last_error = ${error}, due_at = now() + make_interval(mins => ${minutes}::int)
          WHERE id = ${id}::bigint`;
      return rows.length;
    });
    if (claimed < DELETION_BATCH) break;
  }
  if (failed > 0) log.error("Deleting contents from object storage failed; a later run tries them again", { failed });
  return { deleted, kept, failed };
};
