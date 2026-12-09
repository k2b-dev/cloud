import { notifyPgOutbox, pgOutboxKey, subscribeWorkWake } from "../_internal/work-wake";
import { sql } from "../runtime/clients";
import { withoutRequestSql } from "../runtime/request-sql";

import { logger } from "./logging";
import { processQuiesce, type QuiesceParticipant } from "./runtime-quiesce";

/**
 * PostgreSQL transactional-outbox dispatcher.
 *
 * Domain writers insert a row in their own transaction; this dispatcher claims
 * pending rows (`FOR UPDATE SKIP LOCKED`), publishes them, and deletes a
 * published row or schedules an exponential-backoff retry. Every row in the
 * table is pending: rows stay until they are published.
 *
 * It works in batches: claims of one outbox (table and `where`) take turns, a
 * claim takes rows in `sequence` order with several rows per ordering key, and
 * the dispatcher publishes keys concurrently and the rows of one key in order,
 * then completes the batch in one statement. A batch starts no publish after
 * its claim has ended, because the next claim takes its rows. A fresh row is
 * due at its `next_attempt_at` deadline. Claims stay proportional to the batch, whatever the
 * table's statistics say, with an index on the `where` columns and `sequence`,
 * and one on the `where` columns and `orderBy` limited to
 * `claimed_until IS NOT NULL OR attempts > 0`.
 *
 * While the process is quiesced (maintenance stage „Ruhe“) no pass starts and
 * a pass in flight ends after its batch; rows wait in the table. A started
 * outbox runs one pass on resume. Otherwise quiesce changes nothing: `notify()`
 * and `reconcile()` work before `start()` and after `stop()`.
 *
 * Required columns: `id uuid`, `attempts int`, `next_attempt_at timestamptz`,
 * `claimed_until timestamptz`, `last_error text`, and the `orderBy` and
 * `sequence` columns.
 */

const DEFAULT_CLAIM_MS = 30_000;
const DEFAULT_BATCH_SIZE = 100;
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

export type OutboxRow = {
  id: string;
  attempts: number;
};

/** Work is healthy but must wait for another durable operation. Retry at the ordinary safety-scan interval. */
export class PgOutboxDeferred extends Error {}

export type PgOutboxConfig<Row extends OutboxRow> = {
  /** Schema-qualified table, e.g. `events.outbox`. */
  table: string;
  /** Log source. */
  name: string;
  publish: (row: Row) => Promise<unknown>;
  /** Atomic, idempotent batch publisher, in sequence order. On failure the whole batch retries.
   * Use for set-based durable writes; do not perform a separate SQL write per row. */
  publishBatch?: (rows: readonly Row[]) => Promise<void | { deferred: readonly string[] }>;
  /** Safety scan for missed hints; known retry and claim deadlines wake independently. */
  reconcileIntervalMs: number;
  /**
   * Column whose rows are published in `sequence` order. A value waits while
   * any of its rows is claimed or waits for a retry.
   */
  orderBy: Extract<keyof Row, string>;
  /** Insertion-order column that orders claims. */
  sequence: string;
  /** Fixed column values every claimed row matches, e.g. `{ kind: "live", app_id: "contacts" }`. */
  where?: Readonly<Record<string, string>>;
  claimMs?: number;
  batchSize?: number;
};

export type PgOutbox<Row extends OutboxRow> = {
  /** @internal Test seam; applications use `reconcile`, `notify`, `start`, and `stop`. */
  claim(limit?: number): Promise<Row[]>;
  /** @internal Test seam; it publishes one row outside the order of its key. */
  dispatch(row: Row, publish?: (row: Row) => Promise<unknown>): Promise<void>;
  /** Drain every claimable row; concurrent calls join the active pass. */
  reconcile(): Promise<number>;
  /** Call after commit: signal other instances and reconcile locally, logging failures. */
  notify(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
};

const identifier = (name: string, label: string) => {
  if (!name.split(".").every((part) => IDENTIFIER.test(part))) throw new Error(`Invalid outbox ${label}: ${name}`);
  return name;
};

export const createPgOutbox = <Row extends OutboxRow>(config: PgOutboxConfig<Row>): PgOutbox<Row> => {
  const table = identifier(config.table, "table");
  const runKey = config.orderBy;
  const runColumn = identifier(runKey, "ordering column");
  const sequence = identifier(config.sequence, "sequence column");
  const claimMs = config.claimMs ?? DEFAULT_CLAIM_MS;
  const batchSize = config.batchSize ?? DEFAULT_BATCH_SIZE;
  const log = logger(config.name);
  const filters = Object.entries(config.where ?? {}).map(([column, value]) => ({ column: identifier(column, "filter column"), value }));
  const matches = (alias: "current" | "busy") =>
    filters.reduce((fragment, { column, value }) => sql`${fragment} AND ${sql.unsafe(alias)}.${sql.unsafe(column)} = ${value}`, sql``);
  // A distinct expression keeps the wake index out of the busy-key probe's
  // candidate plans, including after ANALYZE of an empty/churned outbox.
  const wakeFilters = [...filters].sort((a, b) => a.column.localeCompare(b.column));
  const wakeMatches = () =>
    wakeFilters.length
      ? sql`AND ARRAY[${sql.unsafe(wakeFilters.map(({ column }) => `current.${column}::text`).join(", "))}] = ${sql.array(
          wakeFilters.map(({ value }) => value),
          "text",
        )}`
      : sql``;
  // Sorted, so the order of the `where` entries cannot give one outbox two locks. Descending keeps the
  // lock that live outboxes (`kind`, `app_id`) always took, so replicas of two releases share it.
  const claimLock = pgOutboxKey(config.table, config.where);

  let running = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let unregisterQuiesce: (() => void) | undefined;
  let dueTimer: ReturnType<typeof setTimeout> | undefined;
  let dueDeadline = Infinity;
  let unsubscribe: (() => void) | undefined;

  const wakeAfter = (delayMs: number | null) => {
    if (!running || delayMs === null) return;
    const delay = Math.max(0, delayMs);
    const deadline = performance.now() + delay;
    if (deadline >= dueDeadline) return;
    clearTimeout(dueTimer);
    dueDeadline = deadline;
    dueTimer = withoutRequestSql(() =>
      setTimeout(
        () => {
          dueTimer = undefined;
          dueDeadline = Infinity;
          if (running) void run();
        },
        Math.min(2_147_483_647, Math.ceil(delay)),
      ),
    );
    dueTimer.unref();
  };

  /**
   * Claims rows in sequence order, several per key, and never a row of a key
   * that has a claimed row or one waiting for a retry. Fresh deadline rows
   * wait until next_attempt_at too; their ordering keys are independent of
   * immediate mutations.
   */
  const claim: PgOutbox<Row>["claim"] = (limit = batchSize) =>
    sql.begin(async (tx) => {
      const cap = Math.min(Math.max(limit, 1), batchSize);
      // Claims take turns: a concurrent claim would skip this one's locked rows and take later rows of the same keys.
      // A claim that outlives its claim period is worthless, so neither a slow statement nor a vanished client holds the turn longer.
      // Without sequential and bitmap scans, statistics of an empty or claimed outbox cannot make a claim scan and sort
      // the whole backlog instead of walking the sequence index up to the batch. A disabled scan still counts as very
      // expensive, which would compile every claim (JIT, ~0.4 s), so JIT stays off.
      await tx`
        SELECT set_config('statement_timeout', ${String(claimMs)}, true),
               set_config('idle_in_transaction_session_timeout', ${String(claimMs)}, true),
               set_config('enable_seqscan', 'off', true),
               set_config('enable_bitmapscan', 'off', true),
               set_config('jit', 'off', true),
               pg_advisory_xact_lock(hashtextextended(${claimLock}, 0))
      `;
      // Plan after the settings apply, and read a fresh snapshot after waiting for the claim lock.
      const [schedule] = await tx<{ wake_after_ms: number | null }[]>`
        SELECT extract(epoch FROM (min(GREATEST(
          current.claimed_until,
          current.next_attempt_at
        )) - clock_timestamp()))::double precision * 1000 AS wake_after_ms
        FROM ${sql.unsafe(table)} current
        WHERE GREATEST(current.claimed_until, current.next_attempt_at) > now()
          ${wakeMatches()}
      `;
      wakeAfter(schedule?.wake_after_ms ?? null);
      // The busy probe runs per candidate (OFFSET 0 keeps the planner from turning it into a join, which
      // stale statistics can make quadratic), against an index of claimed and retried rows per key. The update looks
      // its rows up by id for the same reason: as a join, it scanned the whole table per claim.
      return tx<Row[]>`
        WITH candidates AS MATERIALIZED (
          SELECT current.id
          FROM ${sql.unsafe(table)} current
          WHERE current.next_attempt_at <= now()
            AND (current.claimed_until IS NULL OR current.claimed_until <= now())
            ${matches("current")}
            AND NOT EXISTS (
              SELECT
              FROM ${sql.unsafe(table)} busy
              WHERE busy.${sql.unsafe(runColumn)} = current.${sql.unsafe(runColumn)}
                AND (busy.claimed_until > now() OR (busy.attempts > 0 AND busy.next_attempt_at > now()))
                ${matches("busy")}
              OFFSET 0
            )
          ORDER BY current.${sql.unsafe(sequence)}
          LIMIT ${cap}
          FOR UPDATE SKIP LOCKED
        ), claimed AS (
          UPDATE ${sql.unsafe(table)} outbox
          SET claimed_until = now() + (${claimMs} * interval '1 millisecond')
          WHERE outbox.id = ANY(ARRAY(SELECT id FROM candidates))
          RETURNING outbox.*
        )
        SELECT * FROM claimed ORDER BY ${sql.unsafe(sequence)}
      `;
    });

  const retryLater = async (rows: readonly Row[], error: unknown) => {
    const deferred = error instanceof PgOutboxDeferred;
    const message = error instanceof Error ? error.message : String(error);
    const [schedule] = await sql<{ wake_after_ms: number }[]>`
      WITH retry AS (
        SELECT * FROM jsonb_to_recordset(${JSON.stringify(
          rows.map((row) => ({
            id: row.id,
            previous: row.attempts,
            attempts: row.attempts + (deferred ? 0 : 1),
            delay: deferred ? config.reconcileIntervalMs / 1000 : Math.min(300, 2 ** Math.min(row.attempts + 1, 8)),
          })),
        )}::text::jsonb)
          AS r(id uuid,previous int,attempts int,delay double precision)
      ), updated AS (
      UPDATE ${sql.unsafe(table)} o
      SET attempts = r.attempts,
          next_attempt_at = now() + (r.delay * interval '1 second'),
          claimed_until = CASE WHEN ${deferred} THEN now() + (r.delay * interval '1 second') ELSE NULL END,
          last_error = ${message.slice(0, 1_000)}
      FROM retry r WHERE o.id = r.id AND o.attempts = r.previous
      RETURNING o.next_attempt_at
      ) SELECT extract(epoch FROM (min(next_attempt_at) - clock_timestamp()))::double precision * 1000 AS wake_after_ms FROM updated
    `;
    wakeAfter(schedule?.wake_after_ms ?? null);
    if (!deferred) log.warn("Outbox delivery failed", { outboxIds: rows.map((row) => row.id), error: message });
  };

  const dispatch: PgOutbox<Row>["dispatch"] = async (row, publish = config.publish) => {
    try {
      await publish(row);
      await sql`DELETE FROM ${sql.unsafe(table)} WHERE id = ${row.id}::uuid AND attempts = ${row.attempts}`;
    } catch (error) {
      await retryLater([row], error);
    }
  };

  /**
   * Publishes a claimed batch: keys concurrently, the rows of one key in order. A failed row releases the rest of its key.
   * A run starts no publish once the claim has ended (`claimEnds`, monotonic): another replica may own the rest by then.
   */
  const dispatchBatch = async (rows: Row[], claimEnds: number) => {
    if (config.publishBatch) {
      if (!rows.length || performance.now() >= claimEnds) return;
      try {
        const result = await config.publishBatch(rows);
        const deferred = new Set(result?.deferred ?? []);
        const completed = rows.filter((row) => !deferred.has(row.id));
        if (completed.length)
          await sql`DELETE FROM ${sql.unsafe(table)} o USING jsonb_to_recordset(${JSON.stringify(completed.map((row) => ({ id: row.id, attempts: row.attempts })))}::text::jsonb)
          AS r(id uuid,attempts int) WHERE o.id=r.id AND o.attempts=r.attempts`;
        if (deferred.size)
          await retryLater(
            rows.filter((row) => deferred.has(row.id)),
            new PgOutboxDeferred("Waiting for durable work"),
          );
      } catch (error) {
        await retryLater(rows, error);
      }
      return;
    }
    const delivered: string[] = [];
    const runs = Map.groupBy(rows, (row) => row[runKey]);
    const results = await Promise.allSettled(
      [...runs.values()].map(async (run) => {
        for (const [index, row] of run.entries()) {
          if (performance.now() >= claimEnds) return;
          try {
            await config.publish(row);
          } catch (error) {
            await retryLater([row], error);
            const rest = run.slice(index + 1).map((later) => later.id);
            // Past the claim, the rest is free already, and releasing it could end another replica's claim.
            if (rest.length > 0 && performance.now() < claimEnds) {
              await sql`UPDATE ${sql.unsafe(table)} SET claimed_until = NULL WHERE id = ANY(${sql.array(rest, "uuid")})`;
            }
            return;
          }
          delivered.push(row.id);
        }
      }),
    );
    if (delivered.length > 0) await sql`DELETE FROM ${sql.unsafe(table)} WHERE id = ANY(${sql.array(delivered, "uuid")})`;
    for (const result of results) if (result.status === "rejected") throw result.reason;
  };

  let activeReconcile: Promise<number> | null = null;
  let reconcileRequested = false;

  const reconcile: PgOutbox<Row>["reconcile"] = () => {
    reconcileRequested = true;
    if (activeReconcile) return activeReconcile;
    activeReconcile = withoutRequestSql(async () => {
      let processed = 0;
      let rows: Row[];
      do {
        reconcileRequested = false;
        // Taken before the claim, so it ends no later than the `claimed_until` the claim sets.
        const claimEnds = performance.now() + claimMs;
        rows = await claim();
        await dispatchBatch(rows, claimEnds);
        processed += rows.length;
        // Maintenance quiesce ends the pass after its batch; the rest waits in the table until resume.
      } while (!processQuiesce.quiesced && (reconcileRequested || rows.length > 0));
      return processed;
    }).finally(() => {
      activeReconcile = null;
    });
    return activeReconcile;
  };

  /** A pass from a hint, a deadline or the safety scan; none starts while the process is quiesced. */
  const run = async () => {
    if (processQuiesce.quiesced) return;
    await reconcile().catch((error) => {
      log.warn("Outbox reconcile failed", { error: error instanceof Error ? error.message : String(error) });
    });
  };

  // While started, maintenance quiesce waits for the pass in flight and resume runs the passes it skipped once.
  const participant: QuiesceParticipant = {
    layer: "work",
    quiesce: async (timeoutMs) => {
      const pass = activeReconcile;
      if (!pass) return;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          pass.then(
            () => undefined,
            () => undefined,
          ),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error(`Outbox ${config.name} did not drain within ${timeoutMs}ms`)), timeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
    },
    resume: async () => {
      if (running) void run();
    },
    inFlight: () => (activeReconcile ? 1 : 0),
  };

  const notify: PgOutbox<Row>["notify"] = async () => {
    const local = run();
    notifyPgOutbox(config.table, config.where);
    await local;
  };

  const start: PgOutbox<Row>["start"] = () => {
    if (running) return;
    running = true;
    unregisterQuiesce = processQuiesce.register(participant);
    try {
      unsubscribe = subscribeWorkWake(claimLock, () => {
        if (running) void run();
      });
    } catch (error) {
      log.warn("Outbox wake subscription failed; safety scan will recover", { error: String(error) });
    }
    // runtime-timer: run() starts no pass while quiesced; resume runs one.
    timer = setInterval(() => {
      if (running) void run();
    }, config.reconcileIntervalMs);
    if (typeof timer === "object" && "unref" in timer) timer.unref();
    void run();
  };

  const stop: PgOutbox<Row>["stop"] = async () => {
    running = false;
    unregisterQuiesce?.();
    unregisterQuiesce = undefined;
    if (timer) clearInterval(timer);
    timer = null;
    clearTimeout(dueTimer);
    dueTimer = undefined;
    dueDeadline = Infinity;
    unsubscribe?.();
    unsubscribe = undefined;
    await activeReconcile;
  };

  return { claim, dispatch, reconcile, notify, start, stop };
};
