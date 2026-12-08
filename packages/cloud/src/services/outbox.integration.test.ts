import { afterAll, beforeAll, expect, test } from "bun:test";
import { createSync } from "@k2b/sync";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { connectTestNats, suiteFor, testFor, testSyncNamespace } from "../../../../scripts/fixtures/test-infra";
import { bindProcessSync, unbindProcessSync } from "../_internal/process-sync";
import { notifyPgOutbox, pgOutboxKey, subscribeWorkWake } from "../_internal/work-wake";
import { bindPlatformClients, createSql, redis, sql } from "../runtime/clients";
import { connections } from "../runtime/connections";
import { withRequestSql } from "../runtime/request-sql";
import { createPgOutbox, PgOutboxDeferred } from "./outbox";
import { processQuiesce } from "./runtime-quiesce";

// The contract an application relies on with a table of its own, shaped as in "Migrations and transactions".
const schema = `outbox_contract_${crypto.randomUUID().replaceAll("-", "_")}`;
const table = `${schema}.stock_reports`;

type StockReport = { id: string; attempts: number; item_id: string; delta: number };

const reports = (publish: (row: StockReport) => Promise<unknown>, claimMs?: number) =>
  createPgOutbox<StockReport>({
    table,
    name: "outbox-contract",
    orderBy: "item_id",
    sequence: "seq",
    reconcileIntervalMs: 60_000,
    claimMs,
    publish,
  });

const pending = () =>
  sql<{ item_id: string; delta: number; attempts: number; last_error: string | null }[]>`
    SELECT item_id, delta, attempts, last_error FROM ${sql.unsafe(table)} ORDER BY seq
  `;

const gate = () => {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
};

const report = (db: typeof sql, itemId: string, delta: number) =>
  db`INSERT INTO ${sql.unsafe(table)} (item_id, delta) VALUES (${itemId}::uuid, ${delta})`;

const itemA = crypto.randomUUID();
const itemB = crypto.randomUUID();

suiteFor("database")("Postgres outbox on an application table", () => {
  beforeAll(async () => {
    await sql.unsafe(`CREATE SCHEMA ${schema}`);
    await sql.unsafe(`
      CREATE TABLE ${table} (
        seq             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        id              UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
        item_id         UUID NOT NULL,
        delta           INT NOT NULL,
        attempts        INT NOT NULL DEFAULT 0,
        next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        claimed_until   TIMESTAMPTZ,
        last_error      TEXT
      )
    `);
    await sql.unsafe(`CREATE INDEX ON ${table} (item_id) WHERE claimed_until IS NOT NULL OR attempts > 0`);
    await sql.unsafe(`CREATE TABLE ${schema}.items (id UUID PRIMARY KEY, quantity INT NOT NULL)`);
    await sql.unsafe(`INSERT INTO ${schema}.items VALUES ('${itemA}', 0)`);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  });

  for (const phase of ["claim", "delete"] as const)
    for (const end of ["disconnect", "overload"] as const)
      test(`a shared outbox ${phase} survives the first waker's ${end} without duplicate delivery`, async () => {
        const previous = process.env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS;
        process.env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS = "50";
        const pool = createSql({ max: 1 });
        const restore = bindPlatformClients({ sql: pool, redis });
        const started = Promise.withResolvers<void>();
        const publishing = Promise.withResolvers<void>();
        const abort = new AbortController();
        let held: Awaited<ReturnType<typeof pool.reserve>> | undefined;
        let deliveries = 0;
        const outbox = reports(async () => {
          deliveries++;
          if (phase === "delete") held = await pool.reserve();
          publishing.resolve();
        });
        let wake: Promise<void> | undefined;
        let request: Promise<Response> | undefined;
        let joined: Promise<number> | undefined;
        let settled = false;
        try {
          await report(sql, itemA, 81);
          if (phase === "claim") held = await pool.reserve();
          request = withRequestSql(new Request("https://example.test/", { signal: abort.signal }), async () => {
            wake = outbox.notify().then(() => {
              settled = true;
            });
            if (phase === "delete") await publishing.promise;
            started.resolve();
            if (end === "overload") await pool`SELECT 1`;
            await wake;
            return new Response("delivered");
          });
          await started.promise;
          joined = outbox.reconcile();
          if (end === "disconnect") abort.abort(new Error("first waker disconnected"));
          else expect((await request).status).toBe(503);
          await Bun.sleep(100);
          expect(settled).toBe(false);
          expect(deliveries).toBe(phase === "claim" ? 0 : 1);
          held!.release();
          held = undefined;
          await Promise.all([wake, joined]);
          if (end === "disconnect") expect((await request).status).toBe(200);
          expect(await pending()).toEqual([]);
          expect(await outbox.reconcile()).toBe(0);
          expect(deliveries).toBe(1);
        } finally {
          held?.release();
          await Promise.allSettled([request, wake, joined]);
          await outbox.stop();
          restore();
          await pool.close({ timeout: 0 });
          if (previous === undefined) delete process.env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS;
          else process.env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS = previous;
        }
      });

  test("a rollback leaves nothing; a commit publishes every column once, in order per key, and deletes the row", async () => {
    await sql
      .begin(async (tx) => {
        await report(tx, itemA, 1);
        throw new Error("domain write failed");
      })
      .catch(() => undefined);
    expect(await pending()).toEqual([]);

    await sql.begin(async (tx) => {
      await report(tx, itemA, 2);
      await report(tx, itemB, 3);
      await report(tx, itemA, 4);
    });
    const published: Array<Pick<StockReport, "item_id" | "delta">> = [];
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        expect(await reports(async (row) => published.push({ item_id: row.item_id, delta: row.delta })).reconcile()).toBe(3);
      });
      // Two five-statement claims (one batch, one empty) and one batched DELETE.
      expect(statements).toHaveLength(11);
    } finally {
      await meter.close();
    }
    expect(published.filter((row) => row.item_id === itemA).map((row) => row.delta)).toEqual([2, 4]);
    expect(published).toContainEqual({ item_id: itemB, delta: 3 });
    expect(await pending()).toEqual([]);
  });

  test("a partial batch acknowledges free keys and defers busy keys without consuming error attempts", async () => {
    await report(sql, itemA, 51);
    await report(sql, itemB, 52);
    const batch = createPgOutbox<StockReport>({
      table,
      name: "outbox-batch-contract",
      orderBy: "item_id",
      sequence: "seq",
      reconcileIntervalMs: 60000,
      publish: async () => {
        throw new Error("batch only");
      },
      publishBatch: async (rows) => ({ deferred: rows.filter((row) => row.item_id === itemA).map((row) => row.id) }),
    });
    await batch.reconcile();
    const waiting = await pending();
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ item_id: itemA, delta: 51, attempts: 0, last_error: "Waiting for durable work" });
    await report(sql, itemA, 53);
    expect(await batch.reconcile()).toBe(0);
    expect(await pending()).toHaveLength(2);
    const [remaining] = await sql<StockReport[]>`SELECT * FROM ${sql.unsafe(table)} WHERE delta=51`;
    await batch.dispatch(remaining!, async () => {
      throw new PgOutboxDeferred("Still busy");
    });
    expect((await pending())[0]?.attempts).toBe(0);
    await sql`DELETE FROM ${sql.unsafe(table)}`;
  });

  test("a failed publish keeps its row for a retry, holds back its key, and lets other keys through", async () => {
    await sql.begin(async (tx) => {
      await report(tx, itemA, 5);
      await report(tx, itemA, 6);
      await report(tx, itemB, 7);
    });
    const published: number[] = [];
    let failing = true;
    const outbox = reports(async (row) => {
      if (failing && row.item_id === itemA) throw new Error("ERP answered 503");
      published.push(row.delta);
    });

    const [before] = await sql<{ at: Date }[]>`SELECT clock_timestamp() AS at`;
    await outbox.reconcile();
    expect(published).toEqual([7]);
    const [failed, held] = await pending();
    expect(failed).toMatchObject({ delta: 5, attempts: 1, last_error: "ERP answered 503" });
    expect(held).toMatchObject({ delta: 6, attempts: 0 });
    const [retry] = await sql<{ backed_off: boolean }[]>`
      SELECT next_attempt_at >= ${before?.at}::timestamptz + interval '2 seconds' AS backed_off
      FROM ${sql.unsafe(table)} WHERE attempts = 1
    `;
    expect(retry?.backed_off).toBe(true);

    // Nothing of the key is due before its retry, however long this test takes to get here.
    await sql`UPDATE ${sql.unsafe(table)} SET next_attempt_at = now() + interval '1 hour' WHERE attempts = 1`;
    await outbox.reconcile();
    expect(published).toEqual([7]);

    failing = false;
    await sql`UPDATE ${sql.unsafe(table)} SET next_attempt_at = now()`;
    await outbox.reconcile();
    expect(published).toEqual([7, 5, 6]);
    expect(await pending()).toEqual([]);
  });

  test("rows of one key follow commit order when their writers lock the same row first, and only then", async () => {
    const published: number[] = [];
    const outbox = reports(async (row) => {
      published.push(row.delta);
    });
    // Writer 1 inserts first but commits last; the dispatcher runs in between.
    const interleave = async (lockItem: boolean) => {
      const inserted = gate();
      const commit = gate();
      const changeItem = async (db: typeof sql, delta: number) => {
        if (lockItem) await db`UPDATE ${sql.unsafe(schema)}.items SET quantity = quantity + ${delta} WHERE id = ${itemA}::uuid`;
      };
      const first = sql.begin(async (tx) => {
        await changeItem(tx, 1);
        await report(tx, itemA, 1);
        inserted.open();
        await commit.opened;
      });
      await inserted.opened;
      const second = sql.begin(async (tx) => {
        await changeItem(tx, 2);
        await report(tx, itemA, 2);
      });
      if (!lockItem) await second;
      await outbox.reconcile();
      commit.open();
      await Promise.all([first, second]);
      await outbox.reconcile();
      return published.splice(0);
    };

    // The lock makes the second writer wait, so its row gets the later sequence.
    expect(await interleave(true)).toEqual([1, 2]);
    // Without it, the dispatcher publishes the committed later row before the earlier one exists for it.
    expect(await interleave(false)).toEqual([2, 1]);
    expect(await pending()).toEqual([]);
  });

  test("a batch that outlives its claim starts no further publish and leaves the rest of its key to the next claim", async () => {
    await sql.begin(async (tx) => {
      await report(tx, itemA, 1);
      await report(tx, itemA, 2);
      await report(tx, itemB, 3);
      await report(tx, itemB, 4);
    });
    const log: string[] = [];
    const firstStarted = gate();
    const firstFinishes = gate();
    let firstStarts = 2;
    // Replica 1 publishes the first row of each key past its claim: item A arrives, item B fails.
    const first = reports(async (row) => {
      log.push(`1:${row.delta}`);
      if (--firstStarts === 0) firstStarted.open();
      await firstFinishes.opened;
      if (row.item_id === itemB) throw new Error("ERP timed out");
    }, 200);
    const secondStarted = gate();
    const secondFinishes = gate();
    let secondStarts = 2;
    const second = reports(async (row) => {
      log.push(`2:${row.delta}`);
      if (row.delta === 1 || row.delta === 3) {
        if (--secondStarts === 0) secondStarted.open();
        await secondFinishes.opened;
      }
    });

    const firstPass = first.reconcile();
    let secondPass = Promise.resolve(0);
    try {
      await firstStarted.opened;
      while ((await sql`SELECT FROM ${sql.unsafe(table)} WHERE claimed_until > now()`).length > 0) await Bun.sleep(20);
      secondPass = second.reconcile();
      await secondStarted.opened;
      firstFinishes.open();
      await firstPass;

      // Replica 1 published nothing more, and its failure did not release what replica 2 claimed.
      expect(log.filter((entry) => entry.startsWith("1:")).sort()).toEqual(["1:1", "1:3"]);
      const claimed = await sql<{ delta: number }[]>`SELECT delta FROM ${sql.unsafe(table)} WHERE claimed_until > now() ORDER BY seq`;
      expect(claimed.map((row) => row.delta)).toEqual([2, 4]);
    } finally {
      firstFinishes.open();
      secondFinishes.open();
      await Promise.all([firstPass, secondPass]);
    }
    const byReplica2 = log.filter((entry) => entry.startsWith("2:")).map((entry) => Number(entry.slice(2)));
    expect(byReplica2.filter((delta) => delta <= 2)).toEqual([1, 2]);
    expect(byReplica2.filter((delta) => delta >= 3)).toEqual([3, 4]);
    expect(await pending()).toEqual([]);
  });

  testFor("nats")("a committed row from another OS process wakes delivery without a safety poll", async () => {
    const connection = await connectTestNats({ ignoreClusterUpdates: true });
    const sync = createSync({
      connection,
      namespace: testSyncNamespace("outbox-wake"),
      application: "outbox-worker",
      defaults: { replicas: 1 },
    });
    bindProcessSync(sync, connection);
    const delivered = Promise.withResolvers<void>();
    let count = 0;
    const outbox = reports(async (row) => {
      expect(row.delta).toBe(99);
      count++;
      delivered.resolve();
    });
    let terminate: (() => Promise<void>) | undefined;
    let unsubscribe: (() => void) | undefined;
    let remoteHints = 0;
    try {
      outbox.start();
      await outbox.reconcile();
      unsubscribe = subscribeWorkWake(pgOutboxKey(table), () => remoteHints++);
      await connection.flush(); // The subscription is active before the remote writer starts.
      notifyPgOutbox(table);
      await connection.flush();
      expect(remoteHints).toBe(0); // Local work already woke in-process; ignore its NATS echo.
      const child = Bun.spawn(
        [
          process.execPath,
          "--no-env-file",
          `${import.meta.dir}/../../test/integration/outbox-writer.test-fixture.ts`,
          table,
          connections().nats.namespace,
          itemB,
        ],
        {
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      terminate = async () => {
        if (child.exitCode === null) {
          child.kill();
          await child.exited;
        }
      };
      const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
      await delivered.promise;
      await outbox.stop();
      expect(count).toBe(1);
      expect(remoteHints).toBe(1);
      expect(await pending()).toEqual([]);
    } finally {
      await terminate?.();
      unsubscribe?.();
      await outbox.stop();
      await sync.drain();
      unbindProcessSync();
      await connection.drain();
    }
  });

  test("known retry deadlines wake before the safety scan, including after a restart", async () => {
    await report(sql, itemB, 80);
    const delivered = Promise.withResolvers<void>();
    let attempts = 0;
    const outbox = reports(async () => {
      if (++attempts === 1) throw new Error("Transient delivery failure");
      delivered.resolve();
    });
    try {
      outbox.start();
      await delivered.promise;
      await outbox.stop();
      expect(attempts).toBe(2);
      expect(await pending()).toEqual([]);

      await report(sql, itemB, 81);
      await sql`UPDATE ${sql.unsafe(table)} SET attempts = 1, next_attempt_at = clock_timestamp() + interval '100 milliseconds'`;
      const resumed = Promise.withResolvers<void>();
      const restarted = reports(async () => {
        const [row] = await sql<{ due: boolean }[]>`SELECT next_attempt_at <= clock_timestamp() AS due FROM ${sql.unsafe(table)}`;
        expect(row?.due).toBe(true);
        resumed.resolve();
      });
      try {
        restarted.start();
        await resumed.promise;
      } finally {
        await restarted.stop();
      }
      expect(await pending()).toEqual([]);
    } finally {
      await outbox.stop();
    }
  });

  test("deadline discovery observes retries committed while awaiting the claim lock", async () => {
    const delivered = Promise.withResolvers<void>();
    const outbox = reports(async () => delivered.resolve());
    try {
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${pgOutboxKey(table)}, 0))`;
        outbox.start();
        const lockWait = AbortSignal.timeout(2_000);
        for (;;) {
          lockWait.throwIfAborted();
          const [waiting] = await sql<{ locked: boolean }[]>`
            SELECT EXISTS(SELECT 1 FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event = 'advisory'
                AND query LIKE '%pg_advisory_xact_lock%' AND query LIKE '%set_config%') AS locked`;
          if (waiting?.locked) break;
          await Bun.sleep(10);
        }
        await report(tx, itemB, 82);
        await tx`UPDATE ${sql.unsafe(table)} SET attempts = 1, next_attempt_at = clock_timestamp() + interval '1 second'`;
      });
      await delivered.promise;
      await outbox.stop();
      expect(await pending()).toEqual([]);
    } finally {
      await outbox.stop();
    }
  });

  test("notify() publishes without start, and stop() waits for the pass in flight", async () => {
    await report(sql, itemB, 8);
    let release = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const published: number[] = [];
    const outbox = reports(async (row) => {
      await blocked;
      published.push(row.delta);
    });
    expect(published).toEqual([]);
    expect(await pending()).toHaveLength(1);
    outbox.start();
    const stopped = outbox.stop();
    release();
    await stopped;
    expect(published).toEqual([8]);
    expect(await pending()).toEqual([]);
    await report(sql, itemB, 9);
    await outbox.notify();
    expect(published).toEqual([8, 9]);
    expect(await pending()).toEqual([]);

    const broken = createPgOutbox<StockReport>({
      table: `${schema}.missing`,
      name: "outbox-contract",
      orderBy: "item_id",
      sequence: "seq",
      reconcileIntervalMs: 60_000,
      publish: async () => {},
    });
    await expect(broken.reconcile()).rejects.toThrow();
    await expect(broken.notify()).resolves.toBeUndefined();
  });

  test("maintenance quiesce waits for the pass in flight, publishes nothing while quiet, and resume publishes once", async () => {
    const blocked = gate();
    const entered = gate();
    const resumed = gate();
    const published: number[] = [];
    const outbox = reports(async (row) => {
      if (row.delta === 20) {
        entered.open();
        await blocked.opened;
      }
      published.push(row.delta);
      if (row.delta === 21) resumed.open();
    });
    try {
      outbox.start();
      await report(sql, itemB, 20);
      const inFlight = outbox.notify();
      // Quiesce once the pass holds row 20; a quiesce before the pass reads its batch would rightly publish nothing.
      await entered.opened;
      const quiescing = processQuiesce.quiesce();
      // The pass that holds row 20 counts as work in flight until it ends.
      expect(processQuiesce.inFlight()).toBe(1);
      blocked.open();
      await inFlight;
      expect(await quiescing).toEqual([]);
      expect(processQuiesce.inFlight()).toBe(0);
      expect(published).toEqual([20]);

      await report(sql, itemB, 21);
      await outbox.notify();
      expect(published).toEqual([20]);
      expect((await pending()).map((row) => row.delta)).toEqual([21]);

      await processQuiesce.resume();
      await resumed.opened;
      expect(published).toEqual([20, 21]);
    } finally {
      await processQuiesce.resume();
      await outbox.stop();
    }
    expect(await pending()).toEqual([]);
  });
});
