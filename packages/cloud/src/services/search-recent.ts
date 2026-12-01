import type { SQL } from "bun";
import type { CloudResourceRef } from "../contracts/resource-reference";
import { sql } from "../runtime/clients";

/** The most entries Core keeps per person; opening one more forgets the oldest. */
export const SEARCH_RECENT_STORED = 20;

/**
 * Core-owned data: what each person opened from the search, newest first. Rows hold references only; the search
 * names each one through its reader when it is listed, so a lost right or a deleted object never shows.
 */
export const createSearchRecentService = (injectedDb?: SQL) => {
  const db = () => injectedDb ?? sql;
  return {
    /** One statement: remember the open, then forget what falls beyond the bound. */
    async remember(userId: string, ref: CloudResourceRef): Promise<void> {
      await db()`
        WITH opened AS (
          INSERT INTO auth.search_recent (user_id, ref_type, ref_id, opened_at)
          VALUES (${userId}::uuid, ${ref.type}, ${ref.id}, now())
          ON CONFLICT (user_id, ref_type, ref_id) DO UPDATE SET opened_at = EXCLUDED.opened_at
          RETURNING ref_type, ref_id
        )
        DELETE FROM auth.search_recent AS stale
        WHERE stale.user_id = ${userId}::uuid
          AND NOT (stale.ref_type = ${ref.type} AND stale.ref_id = ${ref.id})
          AND (stale.ref_type, stale.ref_id) NOT IN (
            SELECT kept.ref_type, kept.ref_id FROM auth.search_recent AS kept
            WHERE kept.user_id = ${userId}::uuid AND NOT (kept.ref_type = ${ref.type} AND kept.ref_id = ${ref.id})
            ORDER BY kept.opened_at DESC, kept.ref_type, kept.ref_id
            LIMIT ${SEARCH_RECENT_STORED - 1}
          )
          AND EXISTS (SELECT 1 FROM opened)
      `;
    },
    /** The newest references first, at most `limit`. */
    async list(userId: string, limit: number): Promise<{ ref: CloudResourceRef; openedAt: string }[]> {
      const rows = await db()<{ type: string; id: string; opened_at: Date }[]>`
        SELECT ref_type AS type, ref_id AS id, opened_at FROM auth.search_recent
        WHERE user_id = ${userId}::uuid
        ORDER BY opened_at DESC, ref_type, ref_id
        LIMIT ${Math.min(Math.max(limit, 1), SEARCH_RECENT_STORED)}
      `;
      return rows.map((row) => ({ ref: { type: row.type, id: row.id }, openedAt: new Date(row.opened_at).toISOString() }));
    },
    /** Forgets everything the person opened. */
    async clear(userId: string): Promise<void> {
      await db()`DELETE FROM auth.search_recent WHERE user_id = ${userId}::uuid`;
    },
  };
};
export const searchRecent = createSearchRecentService();
