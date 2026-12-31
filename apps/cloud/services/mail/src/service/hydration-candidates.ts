import type { sql } from "@k2b/cloud";
import { toPgUuidArray } from "@k2b/cloud/services/postgres";
import { ENVELOPE_BATCH_SIZE } from "./connectors/contract";
import { awaitsFirstText, isMessageTextStored } from "./message-text-state";
import { LARGE_MESSAGE_BYTES } from "./text-first";

/** Keep Postgres microseconds; converting the date to a JavaScript Date would lose progress. */
export type HydrationPosition = { date: string; id: string };
export type HydrationCursor = { retry: boolean; after?: HydrationPosition };
export type HydrationProbe = HydrationCursor & {
  /** A genuine request starts a separate fresh pass without rewinding the deep scan. */
  arrivals?: { after?: HydrationPosition };
  /** After an arrival delivery the deep scan gets a turn, even if another request arrives. */
  deepNext?: true;
};

export const hydrationProbeTurn = (probe: HydrationProbe): { cursor: HydrationCursor; arrivals: boolean } =>
  probe.arrivals && !probe.deepNext
    ? { cursor: { retry: false, ...probe.arrivals }, arrivals: true }
    : { cursor: { retry: probe.retry, ...(probe.after ? { after: probe.after } : {}) }, arrivals: false };

export const advanceHydrationProbe = (probe: HydrationProbe, cursor: HydrationCursor, arrivals: boolean): HydrationProbe =>
  arrivals
    ? {
        retry: probe.retry,
        ...(probe.after ? { after: probe.after } : {}),
        arrivals: cursor.after ? { after: cursor.after } : {},
        deepNext: true,
      }
    : { ...cursor, ...(probe.arrivals ? { arrivals: probe.arrivals } : {}) };
export type HydrationCandidate = {
  id: string;
  hydration_attempt: number;
  mailbox_id: string;
  cursor_date: string;
  folder_id: string | null;
  remote_resource_id: string | null;
  jmap: boolean | null;
};

export const HYDRATION_BATCH_SIZE = 20;
// Match the existing envelope I/O window, so interleaved folders can still fill a source batch.
export const HYDRATION_PROBE_SIZE = ENVELOPE_BATCH_SIZE;

/**
 * Bound the indexed body window before testing folder selection and provider rights. Keep
 * unreadable rows as progress: they never mean that the mailbox has no readable bodies left.
 * Separate equal-date and older-date seeks match the index's mixed date DESC / id ASC order.
 */
export const hydrationCandidatesQuery = (db: typeof sql, mailboxId: string, probe: HydrationCursor) => {
  const statuses = [db`'envelope'`, db`'headers'`, db`'body'`, db`'failed'`];
  const pending = (status: (typeof statuses)[number], position: "first" | "same" | "older") => db`
    SELECT mc.id, mc.mailbox_id, mc.hydration_attempt, mc.internal_date
    FROM mail.message_contents mc
    WHERE mc.mailbox_id = ${mailboxId}::uuid
      AND mc.hydration_status = ${status}
      AND (mc.hydration_status IN ('envelope', 'headers', 'body') OR (mc.hydration_status = 'failed' AND mc.hydration_attempt < 5))
      ${
        position === "first"
          ? db``
          : position === "same"
            ? db`AND mc.internal_date = ${probe.after?.date}::timestamptz AND mc.id > ${probe.after?.id}::uuid`
            : db`AND mc.internal_date < ${probe.after?.date}::timestamptz`
      }
    ORDER BY mc.internal_date DESC, mc.id
    LIMIT ${HYDRATION_PROBE_SIZE}
  `;
  return db<HydrationCandidate[]>`
    WITH pending AS MATERIALIZED (
      SELECT candidate.* FROM (
        ${statuses
          .map((status) =>
            probe.after ? db`(${pending(status, "same")}) UNION ALL (${pending(status, "older")})` : db`(${pending(status, "first")})`,
          )
          .reduce((left, right) => db`${left} UNION ALL ${right}`)}
      ) candidate
      ORDER BY candidate.internal_date DESC, candidate.id LIMIT ${HYDRATION_PROBE_SIZE}
    )
    SELECT pending.id, pending.mailbox_id, pending.hydration_attempt, pending.internal_date::text AS cursor_date,
      source.folder_id, source.remote_resource_id, source.jmap
    FROM pending
    LEFT JOIN LATERAL (
      SELECT ref.folder_id, folder.remote_resource_id, ref.remote_id IS NOT NULL AS jmap
      FROM mail.remote_message_refs ref
      JOIN mail.folders folder ON folder.id = ref.folder_id AND folder.selected_for_sync
        AND folder.discovery_state = 'active' AND folder.sync_status <> 'excluded'
      WHERE ref.message_id = pending.id AND ref.stale_at IS NULL
        AND pending.hydration_attempt < 5 AND (pending.hydration_attempt > 0) = ${probe.retry}
        AND EXISTS (
          SELECT 1 FROM mail.binding_folder_refs bfr
          JOIN mail.provider_bindings binding ON binding.id = bfr.binding_id AND binding.state IN ('active', 'degraded')
          WHERE bfr.folder_id = ref.folder_id
            AND CASE WHEN ref.remote_id IS NULL THEN bfr.uid_validity = ref.uid_validity
              ELSE bfr.remote_folder_id IS NOT NULL AND binding.state = 'active' END
            AND 'read' = ANY(bfr.effective_rights)
        )
      ORDER BY (ref.uid_validity IS NOT NULL) DESC, folder.role = 'inbox' DESC, ref.last_seen_at DESC, ref.folder_id, ref.id
      LIMIT 1
    ) source ON true
    WHERE EXISTS (SELECT 1 FROM mail.mailboxes mailbox WHERE mailbox.id = ${mailboxId}::uuid
      AND mailbox.sync_enabled AND mailbox.deleted_at IS NULL)
    ORDER BY pending.internal_date DESC, pending.id
  `;
};

export const hydrationPosition = (row: HydrationCandidate): HydrationPosition => ({ date: row.cursor_date, id: row.id });

/** One indexed batch per status: at most 4 × 20 rows before source eligibility filters. */
export const directHydrationPrefixQuery = (db: typeof sql, mailboxId: string) => {
  return db`
    SELECT candidate.* FROM (VALUES ('envelope'), ('headers'), ('body'), ('failed')) status(value)
    CROSS JOIN LATERAL (
      SELECT mc.id, mc.size_bytes, mc.hydration_status, mc.hydration_attempt, mc.hydration_claimed_at, mc.internal_date
      FROM mail.message_contents mc
      WHERE mc.mailbox_id = ${mailboxId}::uuid
        AND mc.hydration_status = status.value
        AND (mc.hydration_status IN ('envelope', 'headers', 'body') OR (mc.hydration_status = 'failed' AND mc.hydration_attempt < 5))
      ORDER BY mc.internal_date DESC, mc.id LIMIT ${HYDRATION_BATCH_SIZE}
    ) candidate
  `;
};

export type ImapHydrationCandidate = {
  id: string;
  uid: string | number;
  uid_validity: string | number;
  size_bytes: string | number;
  /** Set for a large message whose text is not stored yet. */
  first_text: { mimeStructure: unknown; knownCopy: boolean } | null;
};

/** Direct requests include their target without sorting or filtering an entire folder. */
export const imapHydrationCandidatesQuery = (
  db: typeof sql,
  params: {
    mailboxId: string;
    folderId: string;
    bindingId: string;
    targetId: string;
    takesRetries: boolean;
    candidateIds?: string[];
  },
) => {
  const columns = db`mc.id, mc.size_bytes, mc.hydration_status, mc.hydration_attempt, mc.hydration_claimed_at, mc.internal_date`;
  const pending = params.candidateIds
    ? db`SELECT ${columns} FROM mail.message_contents mc
        WHERE mc.mailbox_id = ${params.mailboxId}::uuid AND mc.id = ANY(${toPgUuidArray(params.candidateIds)}::uuid[])`
    : directHydrationPrefixQuery(db, params.mailboxId);
  return db<ImapHydrationCandidate[]>`
    WITH pending AS MATERIALIZED (${pending}), candidates AS (
      SELECT * FROM pending
      ${
        params.candidateIds
          ? db``
          : db`UNION
        SELECT ${columns} FROM mail.message_contents mc
        WHERE mc.id = ${params.targetId}::uuid AND mc.mailbox_id = ${params.mailboxId}::uuid`
      }
    )
    SELECT mc.id, rmr.uid, rmr.uid_validity, mc.size_bytes, CASE WHEN mc.size_bytes > ${LARGE_MESSAGE_BYTES} THEN (
      SELECT jsonb_build_object('mimeStructure', large.mime_structure, 'knownCopy', EXISTS (
        SELECT 1 FROM mail.message_contents known
        WHERE known.mailbox_id = large.mailbox_id AND known.id <> large.id AND known.message_id IS NOT NULL
          AND lower(known.message_id) = lower(large.message_id) AND known.size_bytes = large.size_bytes
          AND ${isMessageTextStored(db`known`)}
      ))
      FROM mail.message_contents large
      WHERE large.id = mc.id AND ${awaitsFirstText(db`large`)}
    ) END AS first_text
    FROM candidates mc
    JOIN mail.remote_message_refs rmr ON rmr.message_id = mc.id
      AND rmr.folder_id = ${params.folderId}::uuid AND rmr.stale_at IS NULL
    JOIN mail.binding_folder_refs bfr ON bfr.folder_id = rmr.folder_id
      AND bfr.binding_id = ${params.bindingId}::uuid AND bfr.uid_validity = rmr.uid_validity
    WHERE mc.hydration_status <> 'complete' AND mc.hydration_attempt < 5
      AND (mc.hydration_status <> 'hydrating' OR mc.hydration_claimed_at < now() - interval '15 minutes')
      AND (mc.hydration_attempt = 0 OR ${params.takesRetries})
    ORDER BY (mc.id = ${params.targetId}::uuid) DESC, mc.hydration_attempt > 0, mc.internal_date DESC, mc.id
    LIMIT ${HYDRATION_BATCH_SIZE}
  `;
};
