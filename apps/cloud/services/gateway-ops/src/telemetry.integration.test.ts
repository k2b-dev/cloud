import { expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { collectPages } from "../../../../../scripts/fixtures/stable-paging";
import { testFor } from "../../../../../scripts/fixtures/test-infra";

const dbTest = testFor("database");

dbTest("cleanupTelemetry deletes expired rows in bounded batches and heartbeats after each batch", async () => {
  const { cleanupTelemetry } = await import("./telemetry");
  const appId = `test-${crypto.randomUUID()}`;
  try {
    await sql`
      INSERT INTO gateway.telemetry_events (event_id, cursor, kind, app_id, route_prefix, method, status_code, status_class, duration_ms, occurred_at)
      SELECT ${appId} || ':' || n, 'c' || n, 'request', ${appId}, '/x', 'GET', 200, 2, 1, now() - interval '30 days'
      FROM generate_series(1, 10001) AS n
    `;
    await sql`
      INSERT INTO gateway.telemetry_rollups_minute (bucket, app_id, route_prefix, method, status_code)
      VALUES (date_trunc('minute', now() - interval '400 days'), ${appId}, '/x', 'GET', 200)
    `;
    let heartbeats = 0;
    const result = await cleanupTelemetry({
      eventsDays: 14,
      rollupsDays: 90,
      heartbeat: async () => {
        heartbeats += 1;
      },
    });
    expect(result.events).toBeGreaterThanOrEqual(10_001);
    expect(result.rollups).toBeGreaterThanOrEqual(1);
    // Two event batches (10 000 + 1) and one rollup batch, plus whatever else was stale.
    expect(heartbeats).toBeGreaterThanOrEqual(3);
    const [events] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM gateway.telemetry_events WHERE app_id = ${appId}`;
    const [rollups] = await sql<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM gateway.telemetry_rollups_minute WHERE app_id = ${appId}`;
    expect(events?.count).toBe(0);
    expect(rollups?.count).toBe(0);
  } finally {
    await sql`DELETE FROM gateway.telemetry_events WHERE app_id = ${appId}`;
    await sql`DELETE FROM gateway.telemetry_rollups_minute WHERE app_id = ${appId}`;
  }
});

dbTest("listTelemetryEvents pages events that share one timestamp exactly once, newest id first", async () => {
  const { listTelemetryEvents } = await import("./telemetry");
  const appId = `test-${crypto.randomUUID()}`;
  try {
    // One statement shares one now(): every event ties on occurred_at.
    const inserted = await sql<{ id: number }[]>`
      INSERT INTO gateway.telemetry_events (event_id, cursor, kind, app_id, route_prefix, method, status_code, status_class, duration_ms, occurred_at)
      SELECT ${appId} || ':' || n, 'c' || n, 'request', ${appId}, '/x', 'GET', 200, 2, 1, now()
      FROM generate_series(1, 12) AS n
      RETURNING id
    `;
    const seen = await collectPages(async ({ page, limit }) => {
      const result = await listTelemetryEvents({ appId, page, perPage: limit });
      return result.items.map((item) => Number(item.id));
    });
    expect(seen).toEqual(inserted.map((row) => Number(row.id)).sort((left, right) => right - left));
  } finally {
    await sql`DELETE FROM gateway.telemetry_events WHERE app_id = ${appId}`;
  }
});

dbTest("gatewayLastDay reads one state per hour of the last 24 from the rollups: failing, slow or erring, fine, quiet", async () => {
  const { gatewayLastDay } = await import("./telemetry");
  const appId = `test-${crypto.randomUUID()}`;
  // a day long past, so the rows of other tests stand outside its window
  const now = new Date("2001-01-01T12:30:00Z");
  try {
    await sql`
      INSERT INTO gateway.telemetry_rollups_minute (bucket, app_id, route_prefix, method, status_code, request_count, error_count, slow_count)
      VALUES
        ('2001-01-01T09:00:00Z', ${appId}, '/x', 'GET', 200, 100, 2, 0),
        ('2001-01-01T10:05:00Z', ${appId}, '/x', 'GET', 500, 100, 10, 0),
        ('2001-01-01T11:10:00Z', ${appId}, '/x', 'GET', 200, 100, 0, 0),
        ('2000-12-31T12:59:00Z', ${appId}, '/x', 'GET', 500, 100, 100, 0)
    `;
    const day = await gatewayLastDay(now);
    expect(day).toHaveLength(24);
    // the window ends with the current hour (12:00–13:00) and starts 24 hours before; the failing minute before it is out
    expect(day.slice(20)).toEqual(["warn", "bad", "ok", "none"]);
    expect(day.slice(0, 20).every((hour) => hour === "none")).toBe(true);
  } finally {
    await sql`DELETE FROM gateway.telemetry_rollups_minute WHERE app_id = ${appId}`;
  }
});
