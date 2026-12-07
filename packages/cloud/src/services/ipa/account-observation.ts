import type { SQLQuery } from "bun";
import { sql } from "../../runtime/clients";

/**
 * Serialize on the account: record locks now; only unlocked reads compare their start against that marker. The row lock
 * is FOR NO KEY UPDATE, so a transaction holding a row that references the account still completes its foreign key check.
 */
/**
 * When a source reports something about an account outside a snapshot, such as a lock or a removal: after the account's
 * last observation, after every snapshot time Core issued to the source, and not before the clock.
 */
export const lateMarkerSql = (previous: SQLQuery, source: string): SQLQuery =>
  sql`GREATEST(${previous} + interval '1 microsecond', clock_timestamp(),
    (SELECT reserved_observed_at + interval '1 microsecond' FROM auth.sources WHERE id = ${source}))`;

export const accountObservationSql = (params: {
  userId: string;
  locked: boolean;
  observedAt: string;
  entryId?: string | null;
  /** The account's source; FreeIPA for Core's own directory sync. */
  source?: string;
}): SQLQuery => sql`
  previous_state AS MATERIALIZED (
    SELECT id, status, status_observed_at FROM auth.users
    WHERE id = ${params.userId}::uuid AND source = ${params.source ?? "freeipa"} FOR NO KEY UPDATE
  ), account_state AS (
    UPDATE auth.users u SET
      status = CASE WHEN previous_state.status NOT IN ('active', 'locked') THEN previous_state.status
        WHEN ${params.locked} THEN 'locked'
        WHEN ${params.observedAt}::timestamptz <= previous_state.status_observed_at THEN previous_state.status
        ELSE 'active' END,
      -- A lock is recorded after every earlier observation and every snapshot time the source was issued, also when
      -- the clock is behind them: a snapshot whose read came before it never settles the account over it.
      status_observed_at = CASE WHEN ${params.locked}
        THEN ${lateMarkerSql(sql`previous_state.status_observed_at`, params.source ?? "freeipa")}
        ELSE GREATEST(previous_state.status_observed_at, ${params.observedAt}::timestamptz) END,
      external_id = COALESCE(u.external_id, ${params.entryId ?? null})
    FROM previous_state WHERE u.id = previous_state.id
    RETURNING u.id, u.status, u.status_observed_at, previous_state.status AS previous_status
  )
`;
