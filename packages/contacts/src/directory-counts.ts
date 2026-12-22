import { sql } from "@k2b/cloud";
import { backgroundWork, logger, startRuntimeInterval, toPgUuidArray } from "@k2b/cloud/services";
import type { SQL } from "bun";
import { MAX_BULK_CONTACTS } from "./shared";

// A new statement after locking sees any child writes that committed while the batch was
// being selected. Later writers increment the locked parent's counts after we commit.
// Seek by primary key so an upgrade does not rescan all completed contacts on each batch.
export async function fillDirectoryCounts(db: SQL = sql, signal?: AbortSignal): Promise<boolean> {
  let after: string | undefined;
  while (!backgroundWork.paused()) {
    signal?.throwIfAborted();
    const cursor: string | undefined = after;
    const last = await db.begin(async (tx) => {
      const rows = await tx<{ id: string }[]>`
        SELECT id FROM contacts.contacts
        WHERE (email_count IS NULL OR phone_count IS NULL)
          AND ${cursor ? tx`id > ${cursor}::uuid` : tx`true`}
        ORDER BY id LIMIT ${MAX_BULK_CONTACTS} FOR NO KEY UPDATE SKIP LOCKED`;
      if (!rows.length) return;
      await tx`
        UPDATE contacts.contacts c SET
          email_count=(SELECT count(*) FROM contacts.contact_emails WHERE contact_id=c.id),
          phone_count=(SELECT count(*) FROM contacts.contact_phones WHERE contact_id=c.id)
        WHERE id=ANY(${toPgUuidArray(rows.map((r) => r.id))}::uuid[])`;
      return rows.at(-1)?.id;
    });
    if (!last) {
      const pending = await db`SELECT 1 FROM contacts.contacts WHERE email_count IS NULL OR phone_count IS NULL LIMIT 1`;
      return pending.length === 0;
    }
    after = last;
  }
  return false;
}

export function startDirectoryCounts() {
  let complete = false;
  return startRuntimeInterval({
    intervalMs: 60_000,
    run: async (signal) => {
      if (!complete) complete = await fillDirectoryCounts(sql, signal);
    },
    onError: (error) =>
      logger("contacts:directory").error("Could not count email addresses and phones. Retrying in one minute.", {
        error: error instanceof Error ? error.message : String(error),
      }),
  });
}
