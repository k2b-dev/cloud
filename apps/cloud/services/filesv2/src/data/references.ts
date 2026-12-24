import { createHash } from "node:crypto";
import { sql } from "@k2b/cloud";
import { toPgTextArray } from "@k2b/cloud/services";
import type { SQL, TransactionSQL } from "bun";
import { entryRefId, parseEntryRefId } from "../resource-ref";

/** Inline refs remain directly resolvable; long paths receive a bounded durable resource identity. */
export async function persistedEntryRefId(baseId: string, path: string, db: SQL | TransactionSQL = sql): Promise<string> {
  const inline = entryRefId(baseId, path);
  if (inline) return inline;
  const id = `p:${createHash("sha256")
    .update(JSON.stringify([baseId, path]))
    .digest("hex")}`;
  const rows = await db<{ id: string }[]>`INSERT INTO filesv2.entry_references(id,base_id,path) VALUES(${id},${baseId},${path})
    ON CONFLICT(id) DO UPDATE SET id=EXCLUDED.id WHERE entry_references.base_id=EXCLUDED.base_id AND entry_references.path=EXCLUDED.path RETURNING id`;
  if (!rows.length) throw new Error("Resource reference collision");
  return id;
}

/** The ref an entry is handed out under: its stable ref where the server minted one, its path ref otherwise. */
export const entryRef = (baseId: string, entry: { path: string; resourceId?: string }): Promise<string> =>
  entry.resourceId ? Promise.resolve(entry.resourceId) : persistedEntryRefId(baseId, entry.path);

/** Path refs only; stable `n:` refs resolve through the Files service, which checks the base before asking Filegate. */
export async function resolveEntryRefId(id: string): Promise<{ baseId: string; path: string } | null> {
  if (!/^p:[a-f0-9]{64}$/.test(id)) return parseEntryRefId(id);
  const row = (await sql<{ base_id: string; path: string }[]>`SELECT base_id,path FROM filesv2.entry_references WHERE id=${id}`)[0];
  return row ? { baseId: row.base_id, path: row.path } : null;
}

/** Resolve the durable path refs of one bounded search lookup in one statement. Inline refs need no SQL. */
export async function resolveEntryRefIds(ids: string[]): Promise<Map<string, { baseId: string; path: string }>> {
  const resolved = new Map<string, { baseId: string; path: string }>();
  const persisted = ids.filter((id) => /^p:[a-f0-9]{64}$/.test(id));
  for (const id of ids) {
    const ref = parseEntryRefId(id);
    if (ref) resolved.set(id, ref);
  }
  if (persisted.length) {
    const rows = await sql<{ id: string; base_id: string; path: string }[]>`
      SELECT id, base_id, path FROM filesv2.entry_references WHERE id = ANY(${toPgTextArray(persisted)}::text[])
    `;
    for (const row of rows) resolved.set(row.id, { baseId: row.base_id, path: row.path });
  }
  return resolved;
}
