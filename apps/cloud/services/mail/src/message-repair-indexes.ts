import { sql } from "@k2b/cloud";
import type { ConcurrentIndex } from "@k2b/cloud/services/concurrent-index";

// Match String.trim(). These code constants must stay literal in both the index and
// queries: bound whitespace parameters prevent generic plans using a partial index.
const whitespace = String.raw`U&' \0009\000a\000b\000c\000d\00a0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200a\2028\2029\202f\205f\3000\feff'`;
// The outer prefix equality gives generic plans a useful selectivity estimate.
// CASE also guards the full trim if PostgreSQL reorders the surrounding AND clauses.
// Whether the original is there is not part of it: an index cannot look into another table (see messageHasSource).
export const messageTextRepairCandidate = (prefix: "" | "mc." = "") => `${prefix}hydration_status = 'complete'
  AND ${prefix}sanitized_html IS NOT NULL
  AND (${prefix}plain_text IS NULL OR (${prefix}plain_text <> ''
    AND btrim(substr(${prefix}plain_text, 1, 64), ${whitespace}) = '' AND CASE
    WHEN btrim(substr(${prefix}plain_text, 1, 64), ${whitespace}) = ''
    THEN btrim(${prefix}plain_text, ${whitespace}) = '' ELSE false END))`;

/** Whether Mail has the original of message `mc`, in either form. */
export const messageHasSource = `(mc.source_blob_id IS NOT NULL
  OR EXISTS (SELECT 1 FROM mail.message_compact_sources compact WHERE compact.message_id = mc.id AND compact.position = 0))`;

// Manual repair includes exhausted failures; the automatic hydration queue index
// intentionally excludes them. Keep this eligibility scan off complete messages too.
const hydrationRepairCandidate = "hydration_status IN ('envelope', 'headers', 'body', 'failed', 'hydrating')";

export const MESSAGE_REPAIR_INDEXES: readonly ConcurrentIndex[] = [
  {
    // A changed predicate needs a new name: the builder reuses valid indexes by name.
    // The previous release still uses message_contents_text_repair_prefix_idx during an update.
    name: "message_contents_missing_text_idx",
    table: "mail.message_contents",
    definition: `(mailbox_id, id) WHERE ${messageTextRepairCandidate()}`,
  },
  {
    name: "message_contents_hydration_repair_idx",
    table: "mail.message_contents",
    definition: `(mailbox_id, hydration_claimed_at) WHERE ${hydrationRepairCandidate}`,
  },
];

/** Separate EXISTS branches let healthy mailboxes use two small partial indexes.
 * Keep the statement available verbatim for PREPARE/EXPLAIN EXECUTE plan guards. */
export const MESSAGE_HYDRATION_ELIGIBILITY_QUERY = `
  SELECT EXISTS (SELECT 1 FROM mail.message_contents mc
    WHERE mc.mailbox_id = $1::uuid AND ${hydrationRepairCandidate}
      AND (mc.hydration_status <> 'hydrating' OR mc.hydration_claimed_at < now() - interval '15 minutes'))
    OR EXISTS (SELECT 1 FROM mail.message_contents mc
      WHERE mc.mailbox_id = $1::uuid AND ${messageTextRepairCandidate("mc.")} AND ${messageHasSource}) AS exists
`;

export const messageHydrationEligibilitySql = (mailboxId: string) => sql.unsafe(MESSAGE_HYDRATION_ELIGIBILITY_QUERY, [mailboxId]);
