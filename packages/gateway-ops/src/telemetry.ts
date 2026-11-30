import { sql } from "@k2b/cloud";
import { GATEWAY_TELEMETRY_TENANT, type GatewayTelemetryEvent, gatewayTelemetryTopic } from "@k2b/cloud/services";
import { readQuery } from "@k2b/cloud/services/logging/read";
import type { TopicEvent } from "@k2b/sync";
import type { TransactionSQL } from "bun";

const WORKER_GROUP = "postgres-writer";
/** Duration at which a request is counted as slow, in ingest and in the UI. */
export const SLOW_REQUEST_MS = 800;

export type TelemetrySummary = {
  requests: number;
  errors: number;
  slowRequests: number;
  avgDurationMs: number | null;
  p95DurationMs: number | null;
};

export type TelemetryEventFilter = {
  search?: string;
  appId?: string;
  routePrefix?: string;
  slowOnly?: boolean;
  errorsOnly?: boolean;
  hours?: number;
  page?: number;
  perPage?: number;
};

export type TelemetryEventRow = {
  id: number;
  appId: string;
  routePrefix: string;
  method: string;
  status: number;
  durationMs: number;
  errorKind: string | null;
  occurredAt: string;
};

export type TelemetryEventList = {
  items: TelemetryEventRow[];
  total: number;
};

const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (match) => `\\${match}`);

const persistDelivery = async (delivery: TopicEvent<GatewayTelemetryEvent>): Promise<void> => {
  const event = delivery.data;
  const statusClass = Math.floor(event.status / 100) * 100;
  const isError = event.status >= 500 || event.errorKind !== null;
  const isSlow = event.durationMs >= SLOW_REQUEST_MS;
  // The rollup key cannot hold NULL; events keep it nullable so pre-existing
  // rows and future non-reporting sources stay distinguishable from "unknown".
  const rollupTemplate = event.pathTemplate ?? "";

  await sql`
    WITH inserted AS (
      INSERT INTO gateway.telemetry_events (
        event_id, cursor, kind, app_id, route_prefix, path_template, method, status_code,
        status_class, duration_ms, error_kind, occurred_at
      )
      VALUES (
        ${delivery.eventId},
        ${delivery.cursor},
        ${event.kind},
        ${event.appId},
        ${event.routePrefix},
        ${event.pathTemplate},
        ${event.method},
        ${event.status},
        ${statusClass},
        ${event.durationMs},
        ${event.errorKind},
        ${event.occurredAt}::timestamptz
      )
      ON CONFLICT (event_id) DO NOTHING
      RETURNING 1
    )
    INSERT INTO gateway.telemetry_rollups_minute (
      bucket, app_id, route_prefix, path_template, method, status_code, request_count,
      error_count, slow_count, total_duration_ms, max_duration_ms
    )
    SELECT
      date_trunc('minute', ${event.occurredAt}::timestamptz),
      ${event.appId},
      ${event.routePrefix},
      ${rollupTemplate},
      ${event.method},
      ${event.status},
      1,
      ${isError ? 1 : 0},
      ${isSlow ? 1 : 0},
      ${event.durationMs},
      ${event.durationMs}
    WHERE EXISTS (SELECT 1 FROM inserted)
    ON CONFLICT (bucket, app_id, route_prefix, path_template, method, status_code) DO UPDATE SET
      request_count = gateway.telemetry_rollups_minute.request_count + EXCLUDED.request_count,
      error_count = gateway.telemetry_rollups_minute.error_count + EXCLUDED.error_count,
      slow_count = gateway.telemetry_rollups_minute.slow_count + EXCLUDED.slow_count,
      total_duration_ms = gateway.telemetry_rollups_minute.total_duration_ms + EXCLUDED.total_duration_ms,
      max_duration_ms = GREATEST(gateway.telemetry_rollups_minute.max_duration_ms, EXCLUDED.max_duration_ms)
  `;
};

export const consumeTelemetry = async (signal: AbortSignal): Promise<void> => {
  const worker = await gatewayTelemetryTopic().process(
    {
      consumer: WORKER_GROUP,
      recoverDeadLetters: true,
      tenantId: GATEWAY_TELEMETRY_TENANT,
      start: "earliest",
      concurrency: 1,
      signal,
      delivery: { maxAttempts: 5, ackWaitMs: 30_000, backoffMs: [1_000, 5_000, 15_000, 30_000] },
    },
    persistDelivery,
  );
  try {
    if (!signal.aborted)
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
        if (signal.aborted) resolve();
      });
  } finally {
    await worker.drain();
  }
};

export type TelemetryCleanupResult = { events: number; rollups: number; total: number; complete: boolean };

const CLEANUP_BATCH_SIZE = 10_000;

const deleteExpiredEventsBatch = async (tx: TransactionSQL, eventsDays: number): Promise<number> => {
  const result = await tx`
    WITH expired AS (
      SELECT ctid
      FROM gateway.telemetry_events
      WHERE occurred_at < now() - (${eventsDays}::int * INTERVAL '1 day')
      LIMIT ${CLEANUP_BATCH_SIZE}
      FOR UPDATE SKIP LOCKED
    )
    DELETE FROM gateway.telemetry_events event
    USING expired
    WHERE event.ctid = expired.ctid
  `;
  return result.count;
};

const deleteExpiredRollupsBatch = async (tx: TransactionSQL, rollupsDays: number): Promise<number> => {
  const result = await tx`
    WITH expired AS (
      SELECT ctid
      FROM gateway.telemetry_rollups_minute
      WHERE bucket < date_trunc('minute', now() - (${rollupsDays}::int * INTERVAL '1 day'))
      LIMIT ${CLEANUP_BATCH_SIZE}
      FOR UPDATE SKIP LOCKED
    )
    DELETE FROM gateway.telemetry_rollups_minute rollup
    USING expired
    WHERE rollup.ctid = expired.ctid
  `;
  return result.count;
};

/** Deletes in bounded batches; `heartbeat` runs after each batch so a long cleanup keeps its scheduler lease. */
export const cleanupTelemetry = async (
  retention: { eventsDays?: number; rollupsDays?: number; heartbeat?: () => Promise<void>; signal?: AbortSignal } = {},
): Promise<TelemetryCleanupResult> => {
  const eventsDays = Math.max(1, Math.trunc(retention.eventsDays ?? 14));
  const rollupsDays = Math.max(eventsDays, Math.trunc(retention.rollupsDays ?? 90));
  const drain = async (deleteBatch: (tx: TransactionSQL) => Promise<number>): Promise<{ total: number; complete: boolean }> => {
    const deadline = performance.now() + 15_000;
    let total = 0;
    let deleted: number;
    do {
      retention.signal?.throwIfAborted();
      deleted = await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout = '1s'`;
        await tx`SET LOCAL statement_timeout = '10s'`;
        return deleteBatch(tx);
      });
      total += deleted;
      await retention.heartbeat?.();
    } while (deleted === CLEANUP_BATCH_SIZE && performance.now() < deadline);
    return { total, complete: deleted < CLEANUP_BATCH_SIZE };
  };
  const events = await drain((tx) => deleteExpiredEventsBatch(tx, eventsDays));
  const rollups = await drain((tx) => deleteExpiredRollupsBatch(tx, rollupsDays));
  return {
    events: events.total,
    rollups: rollups.total,
    total: events.total + rollups.total,
    complete: events.complete && rollups.complete,
  };
};

export const getTelemetrySummary = async (hours = 24): Promise<TelemetrySummary> => {
  const [row] = await readQuery(
    (db) => db<
      {
        requests: number;
        errors: number;
        slow_requests: number;
        avg_duration_ms: number | null;
        p95_duration_ms: number | null;
      }[]
    >`
    SELECT
      COUNT(*)::int AS requests,
      COUNT(*) FILTER (WHERE status_code >= 500 OR error_kind IS NOT NULL)::int AS errors,
      COUNT(*) FILTER (WHERE duration_ms >= ${SLOW_REQUEST_MS})::int AS slow_requests,
      AVG(duration_ms)::float AS avg_duration_ms,
      percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::float AS p95_duration_ms
    FROM gateway.telemetry_events
    WHERE occurred_at >= now() - (${hours}::int * INTERVAL '1 hour')
  `,
  );
  return {
    requests: row?.requests ?? 0,
    errors: row?.errors ?? 0,
    slowRequests: row?.slow_requests ?? 0,
    avgDurationMs: row?.avg_duration_ms ?? null,
    p95DurationMs: row?.p95_duration_ms ?? null,
  };
};

export const listTelemetryApps = async (hours = 24): Promise<string[]> => {
  const rows = await readQuery(
    (db) => db<{ app_id: string }[]>`
    SELECT DISTINCT app_id
    FROM gateway.telemetry_events
    WHERE occurred_at >= now() - (${hours}::int * INTERVAL '1 hour')
    ORDER BY app_id ASC
  `,
  );
  return rows.map((row) => row.app_id);
};

export const listTelemetryEvents = async (filter: TelemetryEventFilter = {}): Promise<TelemetryEventList> => {
  const page = Math.max(1, Math.floor(filter.page ?? 1));
  const perPage = Math.max(1, Math.min(200, Math.floor(filter.perPage ?? 100)));
  const offset = (page - 1) * perPage;
  const searchPattern = filter.search?.trim() ? `%${escapeLike(filter.search.trim())}%` : null;
  const appId = filter.appId?.trim() || null;
  const routePrefix = filter.routePrefix?.trim() || null;
  const slowOnly = filter.slowOnly === true;
  const errorsOnly = filter.errorsOnly === true;
  const hours = Number.isFinite(filter.hours) && filter.hours && filter.hours > 0 ? Math.min(Math.trunc(filter.hours), 24 * 31) : 24;

  const [countRow] = await readQuery(
    (db) => db<{ count: number }[]>`
    SELECT COUNT(*)::int AS count
    FROM gateway.telemetry_events
    WHERE (${searchPattern}::text IS NULL OR app_id ILIKE ${searchPattern} ESCAPE '\' OR route_prefix ILIKE ${searchPattern} ESCAPE '\' OR method ILIKE ${searchPattern} ESCAPE '\' OR error_kind ILIKE ${searchPattern} ESCAPE '\')
      AND (${appId}::text IS NULL OR app_id = ${appId})
      AND (${routePrefix}::text IS NULL OR route_prefix = ${routePrefix})
      AND (${hours}::int IS NULL OR occurred_at >= now() - (${hours}::int * INTERVAL '1 hour'))
      AND (${slowOnly}::boolean IS FALSE OR duration_ms >= ${SLOW_REQUEST_MS})
      AND (${errorsOnly}::boolean IS FALSE OR status_code >= 500 OR error_kind IS NOT NULL)
  `,
  );

  const rows = await readQuery(
    (db) => db<
      {
        id: number;
        app_id: string;
        route_prefix: string;
        method: string;
        status_code: number;
        duration_ms: number;
        error_kind: string | null;
        occurred_at: string;
      }[]
    >`
    SELECT id, app_id, route_prefix, method, status_code, duration_ms, error_kind, occurred_at::text
    FROM gateway.telemetry_events
    WHERE (${searchPattern}::text IS NULL OR app_id ILIKE ${searchPattern} ESCAPE '\' OR route_prefix ILIKE ${searchPattern} ESCAPE '\' OR method ILIKE ${searchPattern} ESCAPE '\' OR error_kind ILIKE ${searchPattern} ESCAPE '\')
      AND (${appId}::text IS NULL OR app_id = ${appId})
      AND (${routePrefix}::text IS NULL OR route_prefix = ${routePrefix})
      AND (${hours}::int IS NULL OR occurred_at >= now() - (${hours}::int * INTERVAL '1 hour'))
      AND (${slowOnly}::boolean IS FALSE OR duration_ms >= ${SLOW_REQUEST_MS})
      AND (${errorsOnly}::boolean IS FALSE OR status_code >= 500 OR error_kind IS NOT NULL)
    ORDER BY occurred_at DESC, id DESC
    LIMIT ${perPage} OFFSET ${offset}
  `,
  );

  return {
    total: countRow?.count ?? 0,
    items: rows.map((row) => ({
      id: row.id,
      appId: row.app_id,
      routePrefix: row.route_prefix,
      method: row.method,
      status: row.status_code,
      durationMs: row.duration_ms,
      errorKind: row.error_kind,
      occurredAt: row.occurred_at,
    })),
  };
};

/** How one hour of traffic went: in order, slow (warn), failing (bad), quiet (none). */
export type GatewayHour = "ok" | "warn" | "bad" | "none";

/**
 * The last 24 hours of all apps' traffic, oldest first, one state per hour from the minute rollups: `bad` when at least
 * 5 % of the hour's requests failed, `warn` when 1 % failed or 10 % were slow, `none` without requests. One bounded
 * statement (24 groups) on the rollups' bucket index.
 */
export const gatewayLastDay = async (now = new Date()): Promise<GatewayHour[]> => {
  const end = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000 + 3_600_000);
  const start = new Date(end.getTime() - 24 * 3_600_000);
  const rows = await sql<{ hour: Date; requests: string; errors: string; slow: string }[]>`
    SELECT date_trunc('hour', bucket) AS hour, sum(request_count) AS requests, sum(error_count) AS errors, sum(slow_count) AS slow
    FROM gateway.telemetry_rollups_minute
    WHERE bucket >= ${start} AND bucket < ${end}
    GROUP BY 1
  `;
  const byHour = new Map(rows.map((row) => [new Date(row.hour).getTime(), row]));
  return Array.from({ length: 24 }, (_, index) => {
    const row = byHour.get(start.getTime() + index * 3_600_000);
    const requests = Number(row?.requests ?? 0);
    if (!row || requests === 0) return "none";
    const errors = Number(row.errors) / requests;
    const slow = Number(row.slow) / requests;
    return errors >= 0.05 ? "bad" : errors >= 0.01 || slow >= 0.1 ? "warn" : "ok";
  });
};
