import type { sql } from "@k2b/cloud";
import { withTableLock } from "@k2b/cloud/services/migration-ddl";

/**
 * The compact originals of messages, cut into pieces (see compact-source.ts). The table is separate from
 * `mail.message_contents`: a read of the first piece never loads the others, and an update of a message never touches them.
 *
 * Creating the foreign key locks `mail.message_contents` against writers, not against readers, for as long as an empty
 * table takes to create. The previous release ignores the table; a message that it deletes takes its pieces along.
 */
export const addCompactSources = async (db: typeof sql): Promise<void> => {
  const [table] = await db<{ present: boolean }[]>`SELECT to_regclass('mail.message_compact_sources') IS NOT NULL AS present`;
  // Every later start takes no lock.
  if (table?.present) return;
  await withTableLock(db, "mail.message_contents", async (tx) => {
    // A second process that starts at the same time waits here and then finds the table.
    await tx`LOCK TABLE mail.message_contents IN SHARE ROW EXCLUSIVE MODE`.simple();
    await tx`CREATE TABLE IF NOT EXISTS mail.message_compact_sources (
      message_id uuid NOT NULL REFERENCES mail.message_contents(id) ON DELETE CASCADE,
      position integer NOT NULL CHECK (position >= 0),
      bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 1048576),
      PRIMARY KEY (message_id, position)
    )`.simple();
    // The pieces are compressed already.
    await tx`ALTER TABLE mail.message_compact_sources ALTER COLUMN bytes SET STORAGE EXTERNAL`.simple();
  });
};
