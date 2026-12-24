import { sql } from "@k2b/cloud";
import type { SQL } from "bun";
import { CODE_PAGE_DERIVATION_VERSION, deriveStoredCodePages } from "./page-links";

/**
 * One manifest per committed batch bounds memory by the existing manifest limit (at most 4 MiB).
 * A missing or outdated derivation is durable pending work. Replicas skip locked rows; active pages come first.
 */
export async function backfillCodePages(db: SQL = sql, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted();
  return db.begin(async (tx) => {
    await tx`SET LOCAL lock_timeout='1s'`;
    await tx`SET LOCAL statement_timeout='5s'`;
    type Row = { id: string; code_id: string; manifest: unknown };
    // Only the trusted format version enters SQL text, so the partial index also works with generic plans.
    const [active] = await tx.unsafe<Row[]>(`
      SELECT v.id,v.code_id,v.manifest FROM code.codes c
      JOIN code.versions v ON v.code_id=c.id AND v.id=c.active_version_id
      WHERE (v.checked_pages->>'v') IS DISTINCT FROM '${CODE_PAGE_DERIVATION_VERSION}'
      ORDER BY c.id LIMIT 1 FOR NO KEY UPDATE OF v SKIP LOCKED`);
    const [row] = active
      ? [active]
      : await tx.unsafe<Row[]>(`
      SELECT id,code_id,manifest FROM code.versions
      WHERE (checked_pages->>'v') IS DISTINCT FROM '${CODE_PAGE_DERIVATION_VERSION}'
      ORDER BY id LIMIT 1 FOR NO KEY UPDATE SKIP LOCKED`);
    if (!row) return false;
    signal?.throwIfAborted();
    const pages = deriveStoredCodePages(row.code_id, row.manifest);
    await tx`UPDATE code.versions SET checked_pages=${JSON.stringify(pages)}::text::jsonb
      WHERE id=${row.id}::uuid`;
    return true;
  });
}
