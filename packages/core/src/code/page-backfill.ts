import { sql } from "@k2b/cloud";
import type { SQL } from "bun";
import { deriveStoredCodePages } from "./page-links";

/**
 * One manifest per committed batch bounds memory by the existing manifest limit (at most 4 MiB).
 * SQL NULL is durable pending work; JSON null records invalid evidence. Replicas skip locked rows.
 */
export async function backfillCodePages(db: SQL = sql, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted();
  return db.begin(async (tx) => {
    await tx`SET LOCAL lock_timeout='1s'`;
    await tx`SET LOCAL statement_timeout='5s'`;
    const [row] = await tx<{ id: string; code_id: string; manifest: unknown }[]>`
      SELECT id,code_id,manifest FROM code.versions WHERE checked_pages IS NULL
      ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`;
    if (!row) return false;
    signal?.throwIfAborted();
    const pages = deriveStoredCodePages(row.code_id, row.manifest);
    await tx`UPDATE code.versions SET checked_pages=${JSON.stringify(pages)}::text::jsonb
      WHERE id=${row.id}::uuid AND checked_pages IS NULL`;
    return true;
  });
}
