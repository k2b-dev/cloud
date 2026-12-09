import { afterAll, expect, test } from "bun:test";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import "../../../../scripts/fixtures/authorization-preload";
import { sql } from "../runtime/clients";
import { APP_ACCESS_RECHECK_MS } from "../server/middleware/app-access";
import { IDENTITY_SILENCE_MS, setIdentitySilenceForTest, subscribeIdentityAccessChanged } from "./app-access";
import {
  IDENTITY_HEARTBEAT_KEY,
  IDENTITY_HEARTBEAT_MS,
  liveOutbox,
  liveTopic,
  RECONCILE_INTERVAL_MS,
  writeIdentityHeartbeat,
} from "./live-delivery";

suiteFor(
  "database",
  "nats",
  "valkey",
)("Core's identity heartbeat", () => {
  const outbox = liveOutbox("core", (row) =>
    liveTopic("core").publish({ data: row.payload, orderingKey: row.ordering_key, idempotencyKey: row.id }),
  );
  const pending = async () =>
    (
      await sql<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM events.outbox
        WHERE app_id = 'core' AND kind = 'live' AND ordering_key = ${IDENTITY_HEARTBEAT_KEY}`
    )[0]!.count;

  afterAll(async () => {
    await outbox.stop();
  });

  test("one statement writes it, the outbox holds at most one, and delivery adds a known cost to the safety scan", async () => {
    await outbox.reconcile();
    const meter = await meterSql();
    try {
      const idle = await meter.during(() => outbox.reconcile());
      const first = await meter.during(() => writeIdentityHeartbeat());
      expect(await pending()).toBe(1);
      const again = await meter.during(() => writeIdentityHeartbeat());
      expect(await pending()).toBe(1);
      const delivery = await meter.during(() => outbox.reconcile());
      expect(await pending()).toBe(0);
      // Per heartbeat: one write, then the safety scan that runs anyway deletes it and scans once more.
      expect(first).toEqual([expect.stringMatching(/^SELECT events\.enqueue\(/)]);
      expect(again).toEqual(first);
      expect(idle).toHaveLength(5);
      expect(delivery).toEqual([...idle, "DELETE FROM events.outbox WHERE id = ANY($1::UUID[] )", ...idle]);
    } finally {
      await meter.close();
    }
  });

  test("the silence budget is the guard's recheck, and two heartbeats with one safety scan each fit into it", () => {
    expect(IDENTITY_SILENCE_MS).toBe(APP_ACCESS_RECHECK_MS);
    expect(2 * IDENTITY_HEARTBEAT_MS + RECONCILE_INTERVAL_MS).toBeLessThanOrEqual(IDENTITY_SILENCE_MS);
  });

  test("a silent topic makes every listener check again; heartbeats keep it quiet", async () => {
    setIdentitySilenceForTest(400);
    let calls = 0;
    const stop = subscribeIdentityAccessChanged(() => calls++);
    const beat = () =>
      liveTopic("core").publish({
        data: { v: 1, k: IDENTITY_HEARTBEAT_KEY, d: { type: "identity.heartbeat" } },
        orderingKey: IDENTITY_HEARTBEAT_KEY,
      });
    try {
      // The follower checks once when it starts.
      for (let waited = 0; calls === 0 && waited < 5_000; waited += 20) await Bun.sleep(20);
      expect(calls).toBe(1);
      for (let round = 0; round < 12; round++) {
        await beat();
        await Bun.sleep(100);
      }
      expect(calls).toBe(1);
      const silentSince = Date.now();
      for (let waited = 0; calls === 1 && waited < 5_000; waited += 20) await Bun.sleep(20);
      expect(calls).toBeGreaterThan(1);
      expect(Date.now() - silentSince).toBeLessThan(400 + 1_000);
    } finally {
      stop();
      setIdentitySilenceForTest();
    }
  });
});
