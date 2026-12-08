import { sql } from "@k2b/cloud";

/**
 * No schema change; changing `auth.sources.app_owned` gets stricter. The switch trigger no longer takes the source's
 * exclusive lock itself: it refuses the change unless the transaction already holds that lock. Taken by the trigger,
 * the lock came after the row lock of the UPDATE, so a plain UPDATE held the row while it waited for running writers and
 * deadlocked with a writer that then updated the same row. `switchSourceOwner` takes the lock first and is the only
 * code that changes `app_owned`; a plain UPDATE now fails at once with a named error.
 */
export const migrateAccountSourceSwitch = async (db: typeof sql = sql): Promise<void> => {
  const installed = async (query: typeof sql) =>
    (
      await query`SELECT 1 FROM pg_proc WHERE oid = 'auth.account_source_switch()'::regprocedure
        AND prosrc LIKE '%pg_locks%'`
    ).length > 0;
  if (await installed(db)) return;
  await db.begin(async (tx) => {
    // Concurrent first starts replace the function once.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.account_source_switch', 0))`;
    if (await installed(tx)) return;
    await tx`
      CREATE OR REPLACE FUNCTION auth.account_source_switch() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE v_key bigint := hashtextextended('core.auth.source:' || OLD.id, 0);
      BEGIN
        -- A one-key advisory lock shows its high 32 bits as classid and its low 32 bits as objid.
        IF NOT EXISTS (SELECT 1 FROM pg_locks l WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid()
            AND l.mode = 'ExclusiveLock' AND l.granted AND l.objsubid = 1
            AND l.classid::bigint = (v_key >> 32) & 4294967295 AND l.objid::bigint = v_key & 4294967295) THEN
          RAISE EXCEPTION 'Change the owner of account source % with switchSourceOwner, which takes its lock first', OLD.id
            USING ERRCODE = '55000', CONSTRAINT = 'account_source_switch';
        END IF;
        RETURN NEW;
      END $$
    `.simple();
  });
};
