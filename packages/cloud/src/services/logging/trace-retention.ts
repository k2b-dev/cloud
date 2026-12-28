import { sql } from "../../runtime/clients";
import { SYNC_SLOW_AFTER_MS } from "./background-loop-policy";

// Match the existing observability delete-batch budget (telemetry retention).
const BATCH_SIZE = 10_000;
/** A size check leaves rows alone that expire within this time, and ends before it has passed. */
const SIZE_CHECK_WINDOW_MS = 60 * 60_000;
export type TraceRetentionOptions = {
  days: number;
  source?: string;
  /** Also keep the stored rows within this size. Without it, only expired rows go. */
  maxBytes?: number;
  signal?: AbortSignal;
};

/** Every column of the three tables. A test compares them with the database. */
export const TRACE_STORAGE_COLUMNS = {
  trace_spans: [
    "trace_id",
    "span_id",
    "span_key",
    "parent_span_id",
    "name",
    "source",
    "app_id",
    "category",
    "kind",
    "status",
    "status_message",
    "attributes",
    "summary",
    "started_at",
    "ended_at",
    "duration_ms",
    "updated_at",
  ],
  trace_events: ["id", "trace_id", "span_id", "name", "severity", "attributes", "body", "occurred_at"],
  run_minutes: [
    "bucket",
    "last_ended_at",
    "source",
    "app_id",
    "category",
    "name",
    "run_count",
    "total_duration_ms",
    "max_duration_ms",
    "durations",
  ],
} as const;

/**
 * Bytes one row takes, for counting and for subtracting alike: 24 bytes of row
 * header and the stored size of each column. `pg_column_size` of a column reads
 * the size of a value outside the row from its pointer; of a whole row, it would
 * load the value first.
 */
const rowBytes = (table: keyof typeof TRACE_STORAGE_COLUMNS, alias: string) =>
  sql.unsafe(
    `(24 + ${TRACE_STORAGE_COLUMNS[table].map((column) => `COALESCE(pg_column_size(${alias}.${column}), 0)`).join(" + ")})::bigint`,
  );

/** A PostgreSQL heap tuple needs at least 24 aligned header bytes and a
 * four-byte line pointer. Derive the physical range from the existing 10,000-row
 * scan budget, so even densely packed pages stay within that row ceiling.
 * Only rows that stay until `keptFrom` count, see `cleanupTraceStorage`.
 */
const tracePayloadBytes = async (options: TraceRetentionOptions, keptFrom: string): Promise<number> => {
  const source = options.source ?? null;
  const countRelation = async (
    relation: string,
    countPage: (from: string, until: string) => Promise<Array<{ bytes: string }>>,
  ): Promise<number> => {
    options.signal?.throwIfAborted();
    const [storage] = await sql<Array<{ bytes: string; block_size: number }>>`
      SELECT pg_relation_size(${relation}::regclass)::text AS bytes,
        current_setting('block_size')::int AS block_size`;
    if (!storage) throw new Error("Trace relation size unavailable");
    const blocks = Math.ceil(Number(storage.bytes) / storage.block_size);
    const blocksPerPage = Math.max(1, Math.floor((BATCH_SIZE * 28) / storage.block_size));
    let bytes = 0;
    for (let block = 0; block < Math.max(1, blocks); block += blocksPerPage) {
      options.signal?.throwIfAborted();
      const [page] = await countPage(`(${block},0)`, `(${block + blocksPerPage},0)`);
      bytes += Number(page?.bytes ?? 0);
    }
    return bytes;
  };
  // TID ranges visit adjacent heap blocks, rather than heap-fetching random
  // trace UUIDs through the primary key. Small relations can use a sequential
  // scan; large relations use a bounded TID range scan, without sorting rows.
  const spans = await countRelation(
    "logging.trace_spans",
    (from, until) => sql`
    SELECT COALESCE(SUM(${rowBytes("trace_spans", "s")}), 0)::text AS bytes
    FROM logging.trace_spans s
    WHERE s.ctid >= ${from}::tid AND s.ctid < ${until}::tid
      AND (s.ended_at IS NULL OR s.ended_at >= ${keptFrom}::timestamptz)
      AND (${source}::text IS NULL OR source = ${source})`,
  );
  // Events carry no end of their span. Measure those that expire with it first and
  // take them off the total: if they go in between, the total is too small, never too large.
  const [expiring] = await sql<Array<{ bytes: string }>>`
    SELECT COALESCE(SUM(${rowBytes("trace_events", "e")}), 0)::text AS bytes
    FROM logging.trace_spans s JOIN logging.trace_events e ON e.trace_id = s.trace_id AND e.span_id = s.span_id
    WHERE s.ended_at < ${keptFrom}::timestamptz AND (${source}::text IS NULL OR s.source = ${source})`;
  const events = await countRelation(
    "logging.trace_events",
    (from, until) => sql`
    SELECT COALESCE(SUM(${rowBytes("trace_events", "e")}), 0)::text AS bytes
    FROM logging.trace_events e
    WHERE e.ctid >= ${from}::tid AND e.ctid < ${until}::tid
      AND (${source}::text IS NULL OR EXISTS (
        SELECT 1 FROM logging.trace_spans s WHERE s.trace_id = e.trace_id AND s.span_id = e.span_id AND s.source = ${source}
      ))`,
  );
  const minutes = await countRelation(
    "logging.run_minutes",
    (from, until) => sql`
    SELECT COALESCE(SUM(${rowBytes("run_minutes", "r")}), 0)::text AS bytes
    FROM logging.run_minutes r
    WHERE r.ctid >= ${from}::tid AND r.ctid < ${until}::tid
      AND r.bucket >= ${keptFrom}::timestamptz
      AND (${source}::text IS NULL OR source = ${source})`,
  );
  return spans + events - Number(expiring?.bytes ?? 0) + minutes;
};

/** Core owns scheduled retention: every five minutes by age, once an hour also
 * by size (`maxBytes`). Size is live row payload, including events, not relation
 * files: DELETE leaves reusable pages and cannot shrink those.
 * Open spans are preserved regardless of age/size; age is not a worker lease.
 */
export const cleanupTraceStorage = async (options: TraceRetentionOptions): Promise<number> => {
  const days = Number.isFinite(options.days) ? Math.max(1, Math.trunc(options.days)) : 30;
  const source = options.source ?? null;
  let budget = options.maxBytes;
  if (budget !== undefined && (!Number.isSafeInteger(budget) || budget < 1)) {
    console.warn("[logging:trace] invalid byte budget; continuing age-based retention only");
    budget = undefined;
  }
  let total = 0;
  const drain = async (remove: () => Promise<number>): Promise<void> => {
    for (;;) {
      options.signal?.throwIfAborted();
      const deleted = await remove();
      total += deleted;
      if (deleted < BATCH_SIZE) return;
    }
  };
  await drain(async () => {
    const rows = await sql`WITH expired AS (
        SELECT trace_id, span_id FROM logging.trace_spans
        WHERE ended_at < now() - (${days}::int * INTERVAL '1 day') AND (${source}::text IS NULL OR source = ${source})
        ORDER BY ended_at, trace_id, span_id LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED
      ) DELETE FROM logging.trace_spans s USING expired e WHERE s.trace_id = e.trace_id AND s.span_id = e.span_id AND s.ended_at < now() - (${days}::int * INTERVAL '1 day')`;
    return rows.count;
  });
  await drain(async () => {
    const rows = await sql`WITH expired AS (
        SELECT ctid FROM logging.run_minutes WHERE bucket < now() - (${days}::int * INTERVAL '1 day')
          AND (${source}::text IS NULL OR source = ${source}) ORDER BY bucket LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED
      ) DELETE FROM logging.run_minutes r USING expired e WHERE r.ctid = e.ctid`;
    return rows.count;
  });
  if (budget === undefined) return total;
  options.signal?.throwIfAborted();
  // The run that removes by age can work at the same time. Rows that it may take
  // while this check runs are neither counted nor removed here. Otherwise the check
  // would count them, lose them to the other run and remove as many again.
  const endAt = performance.now() + SIZE_CHECK_WINDOW_MS;
  const [window] = await sql<Array<{ kept_from: string }>>`
    SELECT (now() - (${days}::int * INTERVAL '1 day') + (${SIZE_CHECK_WINDOW_MS}::float8 * INTERVAL '1 millisecond'))::text AS kept_from`;
  if (!window) throw new Error("Trace size check window unavailable");
  // One paged accounting pass, then subtract each deleted batch. Concurrent
  // writes are approximate until the next check, as with day-based retention.
  let excess = (await tracePayloadBytes(options, window.kept_from)) - budget;
  let routineOnly = true;
  // Everything older was looked at in this phase, so each batch reads on from here.
  let from = window.kept_from;
  while (excess > 0) {
    options.signal?.throwIfAborted();
    if (performance.now() >= endAt) {
      console.warn("[logging:trace] size check took too long; the next one goes on");
      break;
    }
    // The events of each span must come through their index. When nearly all events belong to few spans, the database
    // expects as many for every span and reads the whole event table once for each of them.
    const [batch] = await sql.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`;
      return tx<Array<{ deleted: number; bytes: string; until: string | null }>>`WITH oldest_spans AS MATERIALIZED (
          SELECT 'span' AS kind, s.ctid AS tid, s.ended_at AS at,
            ${rowBytes("trace_spans", "s")} + COALESCE((SELECT SUM(${rowBytes("trace_events", "e")}) FROM logging.trace_events e
              WHERE e.trace_id = s.trace_id AND e.span_id = s.span_id), 0) AS bytes
          FROM logging.trace_spans s WHERE s.ended_at >= ${from}::timestamptz AND (${source}::text IS NULL OR source = ${source})
            AND (${!routineOnly} OR (status = 'ok' AND duration_ms < ${SYNC_SLOW_AFTER_MS}
              AND COALESCE(attributes->>'sync.attempt', '1') = '1'
              AND NOT EXISTS (SELECT 1 FROM logging.trace_events e WHERE e.trace_id = s.trace_id AND e.span_id = s.span_id)))
          ORDER BY s.ended_at LIMIT ${BATCH_SIZE} FOR UPDATE OF s SKIP LOCKED
        ), oldest_minutes AS MATERIALIZED (
          SELECT 'minute' AS kind, r.ctid AS tid, r.bucket AS at, ${rowBytes("run_minutes", "r")} AS bytes
          FROM logging.run_minutes r WHERE ${!routineOnly} AND r.bucket >= ${from}::timestamptz
            AND (${source}::text IS NULL OR source = ${source}) ORDER BY r.bucket LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED
        ), candidates AS MATERIALIZED (
          SELECT * FROM oldest_spans UNION ALL SELECT * FROM oldest_minutes ORDER BY at, kind, tid LIMIT ${BATCH_SIZE}
        ), selected AS MATERIALIZED (
          SELECT * FROM (SELECT *, SUM(bytes) OVER (ORDER BY at, kind, tid ROWS UNBOUNDED PRECEDING) - bytes AS before_bytes FROM candidates) ranked
          WHERE before_bytes < ${excess}
        ), removed AS (
          -- An array of row addresses is read directly; a join could read the whole table for each batch.
          DELETE FROM logging.trace_spans s WHERE s.ctid = ANY(ARRAY(SELECT tid FROM selected WHERE kind = 'span')) AND s.ended_at IS NOT NULL
          RETURNING 'span' AS kind, s.ctid AS tid
        ), removed_minutes AS (
          DELETE FROM logging.run_minutes r WHERE r.ctid = ANY(ARRAY(SELECT tid FROM selected WHERE kind = 'minute'))
          RETURNING 'minute' AS kind, r.ctid AS tid
        ) SELECT COUNT(*)::int AS deleted, COALESCE(SUM(bytes), 0)::text AS bytes, MAX(at)::text AS until
          FROM selected JOIN (SELECT * FROM removed UNION ALL SELECT * FROM removed_minutes) gone USING (kind, tid)`;
    });
    const deleted = batch?.deleted ?? 0;
    total += deleted;
    if (!deleted) {
      if (routineOnly) {
        routineOnly = false;
        from = window.kept_from;
        continue;
      }
      console.warn("[logging:trace] byte budget exceeded by open spans; preserving active work");
      break;
    }
    excess -= Number(batch?.bytes ?? 0);
    from = batch?.until ?? from;
  }
  return total;
};
