import type { sql } from "@k2b/cloud";
import { ENVELOPE_BATCH_SIZE } from "./connectors/contract";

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
