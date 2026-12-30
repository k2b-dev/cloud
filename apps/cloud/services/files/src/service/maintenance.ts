import { sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import { KEPT_DAYS } from "../contracts";
import { recordActivity } from "./activity";
import { useIndexes } from "./transaction";

const log = logger("files:maintenance");
const BATCH = 500;
const ENTRY_BATCH = 2000;

export type MaintenanceRun = { now: Date; signal: AbortSignal; heartbeat: () => Promise<unknown> };

/** Keeps the name of every person beside their storage up to date, for the days after the account is gone. */
const refreshOwners = () => sql`
  UPDATE files.storages storage
  SET owner_name = COALESCE(NULLIF(person.display_name, ''), person.uid), owner_uid = person.uid, deleted_at = NULL
  FROM auth.users person
  WHERE person.id = storage.owner_id AND (
    (storage.owner_name, storage.owner_uid) IS DISTINCT FROM (COALESCE(NULLIF(person.display_name, ''), person.uid), person.uid)
    OR storage.deleted_at IS NOT NULL)`;

/** Begins the 30 days of every My files whose account was deleted since the last run. Returns how many it found. */
const markAbandoned = async (now: Date): Promise<number> =>
  sql.begin(async (tx) => {
    const rows = await tx<{ id: string }[]>`
      UPDATE files.storages SET deleted_at = ${now} WHERE id IN (
        SELECT storage.id FROM files.storages storage
        WHERE storage.personal AND storage.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM auth.users person WHERE person.id = storage.owner_id)
        ORDER BY storage.id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
      RETURNING id`;
    for (const { id } of rows) await recordActivity(tx, null, [{ storageId: id, action: "storage.deleted", before: { personal: true } }]);
    return rows.length;
  });

/**
 * Removes one storage for good, or nothing when it was brought back, handed over, or is being changed right now.
 * The entries of the access list go first, in the same order as when an account is deleted.
 */
const removeStorage = async (id: string, before: Date): Promise<boolean> =>
  sql.begin(async (tx) => {
    const [storage] = await tx<{ personal: boolean; name: string | null; deleted_at: Date }[]>`
      SELECT personal, name, deleted_at FROM files.storages
      WHERE id = ${id}::uuid AND deleted_at <= ${before} FOR UPDATE SKIP LOCKED`;
    if (!storage) return false;
    await tx`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM files.storage_access WHERE storage_id = ${id}::uuid)`;
    await tx`DELETE FROM files.storages WHERE id = ${id}::uuid`;
    await recordActivity(tx, null, [
      {
        storageId: id,
        action: "storage.removed",
        before: {
          ...(storage.personal ? { personal: true } : { name: storage.name }),
          deletedAt: storage.deleted_at.toISOString(),
        },
      },
    ]);
    return true;
  });

/**
 * Removes the files and folders of storages that are gone for good. From the moment its storage goes, nobody finds an
 * entry any more, so this may take its time and stop anywhere. Each step takes entries that nothing is in, so it never
 * takes a folder from under its files; the top folder is the last. The database queues the content of every version that
 * goes with them. ARRAY and OFFSET keep each step to the entries it looks at, however many other storages there are.
 */
const removeEntriesWithoutStorage = async ({ signal, heartbeat }: MaintenanceRun, result: { entries: number; failed: number }) => {
  const tops = await sql<{ id: string }[]>`
    SELECT top.id FROM files.entries top
    WHERE top.parent_id IS NULL AND NOT EXISTS (SELECT 1 FROM files.storages storage WHERE storage.id = top.id) ORDER BY top.id`;
  for (const { id } of tops) {
    try {
      for (let found = ENTRY_BATCH; found > 0; ) {
        if (signal.aborted) return;
        found = await sql.begin(async (tx) => {
          await tx`SELECT ${useIndexes()}`;
          const removed = await tx`
            DELETE FROM files.entries WHERE id = ANY(ARRAY(
              SELECT entry.id FROM files.entries entry
              WHERE entry.storage_id = ${id}::uuid AND NOT EXISTS (
                SELECT 1 FROM files.entries inside WHERE inside.storage_id = ${id}::uuid AND inside.parent_id = entry.id OFFSET 0)
              LIMIT ${ENTRY_BATCH}))
            RETURNING id`;
          return removed.length;
        });
        result.entries += found;
        await heartbeat();
      }
    } catch (error) {
      result.failed++;
      log.error("Removing the files of a removed storage failed; the next daily run goes on", { storageId: id, error });
    }
  }
};

/**
 * The daily work. Every storage has its own transaction, so the run may stop at any moment, and the next one goes on
 * where it stopped. A storage that fails does not hold up the others; it is reported and tried again the next day.
 */
export const maintainStorages = async (run: MaintenanceRun) => {
  const { now, signal, heartbeat } = run;
  const result = { abandoned: 0, removed: 0, entries: 0, failed: 0 };
  if (signal.aborted) return result;
  await refreshOwners();
  while (!signal.aborted) {
    const found = await markAbandoned(now);
    result.abandoned += found;
    await heartbeat();
    if (found < BATCH) break;
  }
  const before = new Date(now.getTime() - KEPT_DAYS * 24 * 60 * 60 * 1000);
  let after = "00000000-0000-0000-0000-000000000000";
  while (!signal.aborted) {
    const due = await sql<{ id: string }[]>`
      SELECT id FROM files.storages WHERE deleted_at <= ${before} AND id > ${after}::uuid ORDER BY id LIMIT ${BATCH}`;
    for (const { id } of due) {
      if (signal.aborted) return result;
      try {
        if (await removeStorage(id, before)) result.removed++;
      } catch (error) {
        result.failed++;
        log.error("Removing a deleted storage failed; the next daily run tries it again", { storageId: id, error });
      }
      await heartbeat();
      after = id;
    }
    if (due.length < BATCH) break;
  }
  if (!signal.aborted) await removeEntriesWithoutStorage(run, result);
  return result;
};
