import type { SQLQuery } from "bun";
import { sql } from "../../runtime/clients";

/** CTEs shared by mirror writes: serialize on the account and retain the newest directory observation. */
export const accountObservationSql = (params: {
  userId: string;
  locked: boolean;
  observedAt: string;
  entryId?: string | null;
}): SQLQuery => sql`
  previous_state AS MATERIALIZED (
    SELECT id, status, status_observed_at FROM auth.users
    WHERE id = ${params.userId}::uuid AND source = 'freeipa' FOR UPDATE
  ), account_state AS (
    UPDATE auth.users u SET
      status = CASE WHEN ${params.observedAt}::timestamptz < previous_state.status_observed_at
          OR previous_state.status NOT IN ('active', 'locked')
          OR (${params.observedAt}::timestamptz = previous_state.status_observed_at AND previous_state.status = 'locked')
        THEN previous_state.status ELSE ${params.locked ? "locked" : "active"} END,
      status_observed_at = GREATEST(previous_state.status_observed_at, ${params.observedAt}::timestamptz),
      external_id = COALESCE(u.external_id, ${params.entryId ?? null})
    FROM previous_state WHERE u.id = previous_state.id
    RETURNING u.id, u.status, u.status_observed_at, previous_state.status AS previous_status
  )
`;
