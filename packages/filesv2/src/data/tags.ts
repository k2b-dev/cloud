import { sql } from "@k2b/cloud";
import { ENTRY_TAG_LIMIT, tagKey, tagLabel } from "../contracts";
import { FilesError } from "../service/errors";

type TagTarget = { baseId: string; fileId: string; s3: boolean };
export type TagPosition = { base_id: string; file_id: string };
type Candidate = TagPosition & { labels: string[] };

const labels = async ({ baseId, fileId }: TagTarget, db = sql) => {
  const rows = await db<
    { label: string }[]
  >`SELECT label FROM filesv2.entry_tags WHERE base_id=${baseId} AND file_id=${fileId} ORDER BY tag_key`;
  return rows.map((row) => row.label);
};

/** Every change concerns one label. Two people adding different labels never replace each other's lists. */
async function change(target: TagTarget, text: string, attached: boolean) {
  const { baseId, fileId, s3 } = target;
  const label = tagLabel(text),
    key = tagKey(label);
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${"filesv2:tags:" + baseId + ":" + fileId},0))`;
    if (attached) {
      const current = await labels(target, tx);
      if (current.some((name) => tagKey(name) === key)) return current;
      if (current.length >= ENTRY_TAG_LIMIT) throw new FilesError("tags_full", 409);
      if (s3) {
        const [exists] = await tx`SELECT 1 FROM filesv2.s3_entries WHERE id=${fileId} FOR KEY SHARE`;
        if (!exists) throw new FilesError("not_found", 404);
      }
      await tx`INSERT INTO filesv2.entry_tags (base_id,file_id,s3_id,tag_key,label)
      VALUES (${baseId},${fileId},${s3 ? fileId : null},${key},${label})`;
    } else {
      await tx`DELETE FROM filesv2.entry_tags WHERE base_id=${baseId} AND file_id=${fileId} AND tag_key=${key}`;
    }
    return labels(target, tx);
  });
}

/** Only candidates, never results. The service must still authorize each object at its current path. */
async function page(ids: string[], first: string | null, key: string | null, after: TagPosition | null, limit: number) {
  if (!ids.length) return [];
  return sql<Candidate[]>`
   SELECT base_id,file_id,jsonb_agg(label ORDER BY tag_key) AS labels
   FROM filesv2.entry_tags
   WHERE base_id=ANY(${ids}::uuid[]) AND (${key}::text IS NULL OR tag_key=${key})
   AND (${after?.base_id ?? null}::uuid IS NULL OR
     (base_id IS DISTINCT FROM ${first}::uuid,base_id,file_id) >
     (${after?.base_id ?? null}::uuid IS DISTINCT FROM ${first}::uuid,${after?.base_id ?? null}::uuid,${after?.file_id ?? null}::uuid))
   GROUP BY base_id,file_id
   ORDER BY base_id IS DISTINCT FROM ${first}::uuid,base_id,file_id
   LIMIT ${limit}`;
}
export const entryTags = { labels, change, page };
