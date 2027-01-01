import type { sql } from "@k2b/cloud";

/**
 * Lets one transaction at a time store a message with this source, so the second one finds the
 * first and merges. A transaction that stores several messages passes their hashes in one call.
 */
export const lockMessageSource = async (db: typeof sql, mailboxId: string, ...sourceHashes: string[]): Promise<void> => {
  for (const sourceHash of [...new Set(sourceHashes)].sort()) {
    await db`SELECT pg_advisory_xact_lock(hashtextextended(${`${mailboxId}:${sourceHash}`}, 0))`;
  }
};
