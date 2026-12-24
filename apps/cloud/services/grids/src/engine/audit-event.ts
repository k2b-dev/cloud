import { z } from "zod";

/** Non-content facts consumed by history and delivery, captured before either image is cleared. */
export const AuditEventMetadataSchema = z
  .object({
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
    action: z.enum(["trash", "restore", "purge"]).nullable(),
    finalized: z.union([z.literal(0), z.literal(1)]),
    finalised: z.union([z.literal(0), z.literal(1)]),
    // SQLite's column budget bounds the changed keys; generated Grids identifiers have at most 63 characters.
    changed: z.array(z.string().max(63)).max(2048),
  })
  .strict();

const bookkeeping = ["id", "revision", "created_at", "created_by", "updated_at", "updated_by", "state", "finalised_at", "finalised_by"]
  .map((name) => `'${name}'`)
  .join(", ");
export const AUDIT_EVENT_METADATA_SQL = `json_object(
  'revision', json_extract(after, '$.revision'),
  'action', CASE WHEN op='delete' AND json_type(after, '$._trash')='object' THEN 'trash'
    WHEN json_type(before, '$._trash')='object' THEN CASE WHEN op='insert' THEN 'restore' ELSE 'purge' END END,
  'finalized', (json_extract(before, '$.state') IS NOT 'final' AND json_extract(after, '$.state') IS 'final'),
  'finalised', (op='update' AND json_extract(before, '$.state') IS NOT json_extract(after, '$.state')),
  'changed', CASE WHEN op='update' THEN json((SELECT json_group_array(a.key) FROM json_each(after) a
    WHERE a.key NOT IN (${bookkeeping}) AND a.value IS NOT (SELECT b.value FROM json_each(before) b WHERE b.key=a.key)))
    ELSE json('[]') END)`;
