import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { isPromise } from "node:util/types";
import { SQL } from "bun";
import { Hono } from "hono";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { initializeTestPlatform, suiteFor } from "../../../../scripts/fixtures/test-infra";
import { SignerRefreshes } from "../services/identity/signer-refresh";
import { createRuntimeTaskTracker, startRuntimeHeartbeat, startRuntimeInterval } from "../services/runtime-lifecycle";
import { createQuiesceController } from "../services/runtime-quiesce";
import { bindPlatformClients, createSql, redis, sql } from "./clients";
import { connections } from "./connections";
import { withoutRequestSql, withRequestSql } from "./request-sql";
import { requestSqlPool } from "./request-sql-pool";

const ACQUIRE_MS = 100;
const call = (app: Hono, signal?: AbortSignal) => {
  const request = new Request("http://localhost/", { signal });
  return withRequestSql(request, () => app.fetch(request));
};

suiteFor("database")("request SQL pool acquisition", () => {
  const previousTimeout = process.env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS;
  beforeAll(async () => {
    process.env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS = String(ACQUIRE_MS);
    await initializeTestPlatform("request-pool-test");
  });
  afterAll(() => {
    if (previousTimeout === undefined) delete process.env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS;
    else process.env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS = previousTimeout;
  });

  for (const kind of ["shared", "owned", "unsafe", "begin", "reserve", "connect", "notify"] as const)
    test(`${kind}: bounded 503 through nested error handling, no late write, and recovery after release`, async () => {
      const pool = createSql({ max: 1 });
      const lease = await pool.reserve();
      const restore = kind === "shared" ? bindPlatformClients({ sql: pool, redis }) : () => {};
      await lease`CREATE TEMP TABLE request_pool_probe (value integer)`;
      const app = new Hono()
        .onError(() => new Response("nested error", { status: 500 }))
        .get("/", async (c) => {
          if (kind === "shared") await sql`INSERT INTO request_pool_probe VALUES (1)`;
          else if (kind === "unsafe") await pool.unsafe("INSERT INTO request_pool_probe VALUES (1)");
          else if (kind === "begin") await pool.begin(async (tx) => tx`INSERT INTO request_pool_probe VALUES (1)`);
          else if (kind === "reserve") (await pool.reserve()).release();
          else if (kind === "connect") await pool.connect();
          else if (kind === "notify") await pool.notify("request_pool_probe", "waiting");
          else await pool`INSERT INTO request_pool_probe VALUES (1)`;
          return c.text("done");
        });
      let held = true;
      try {
        const start = performance.now();
        const response = await call(app);
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ code: "database_pool_busy" });
        expect(performance.now() - start).toBeLessThan(ACQUIRE_MS + 1_000);
        lease.release();
        held = false;
        // A queue barrier runs after any waiter that incorrectly survived cancellation.
        expect(await pool<{ count: number }[]>`SELECT count(*)::integer AS count FROM request_pool_probe`).toEqual([{ count: 0 }]);
        expect((await call(app)).status).toBe(200);
      } finally {
        if (held) lease.release();
        restore();
        await pool.close({ timeout: 0 });
      }
    });

  test("client disconnect removes the waiting write without aborting an already executing statement", async () => {
    const pool = createSql({ max: 1 });
    const lease = await pool.reserve();
    await lease`CREATE TEMP TABLE request_pool_probe (value integer)`;
    const abort = new AbortController();
    let entered = () => {};
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const app = new Hono()
      .onError(() => new Response("cancelled", { status: 499 }))
      .get("/", async (c) => {
        const pending = pool`INSERT INTO request_pool_probe VALUES (1)`.execute();
        entered();
        await pending;
        return c.text("done");
      });
    let held = true;
    const response = call(app, abort.signal);
    try {
      await waiting;
      abort.abort(new Error("disconnected"));
      expect((await response).status).toBe(499);
      lease.release();
      held = false;
      expect(await pool<{ count: number }[]>`SELECT count(*)::integer AS count FROM request_pool_probe`).toEqual([{ count: 0 }]);

      const runningAbort = new AbortController();
      let running: SQL.Query<unknown> | undefined;
      const slow = new Hono().get("/", async (c) => {
        running = pool`SELECT pg_sleep(0.25)`;
        await running;
        return c.text("completed");
      });
      const completion = call(slow, runningAbort.signal);
      while (!running?.active) await Bun.sleep(1);
      runningAbort.abort(new Error("disconnected after acquisition"));
      expect(await (await completion).text()).toBe("completed");
    } finally {
      if (held) lease.release();
      await response;
      await pool.close({ timeout: 0 });
    }
  });

  test("native helpers, lazy fragments, query modifiers, file queries and explicit cancellation retain their behavior", async () => {
    const pool = createSql({ max: 1 });
    try {
      expect(await pool.connect()).toBe(pool);
      const app = new Hono().get("/", async (c) => {
        const fragment = pool`SELECT ${42}::integer AS answer`;
        expect(await pool<{ answer: number }[]>`${fragment}`).toEqual([{ answer: 42 }]);
        expect(await pool<{ values: Int32Array }[]>`SELECT ${pool.array([1, 2], "INT")} AS values`).toEqual([
          { values: new Int32Array([1, 2]) },
        ]);
        expect(await pool<{ document: { answer: number } }[]>`SELECT ${{ answer: 42 }}::jsonb AS document`).toEqual([
          { document: { answer: 42 } },
        ]);
        expect(await pool`SELECT 42 AS answer`.values()).toEqual([[42]]);
        expect(await pool.unsafe("SELECT 42 AS answer").simple().raw()).toEqual([[Buffer.from("42")]]);
        expect(await pool.file<{ answer: number }[]>(new URL("./request-sql-query.test-fixture.sql", import.meta.url).pathname)).toEqual([
          { answer: 42 },
        ]);
        const query = pool`SELECT 42 AS answer`;
        expect(isPromise(query)).toBe(true);
        expect(query.active).toBe(false);
        expect(await query.execute()).toEqual([{ answer: 42 }]);
        expect(await query).toEqual([{ answer: 42 }]);
        return c.text("done");
      });
      expect((await call(app)).status).toBe(200);
      const lease = await pool.reserve();
      try {
        const cancellation = new Hono().get("/", async (c) => {
          const query = pool`SELECT 42`.execute();
          query.cancel();
          await expect(query).rejects.toThrow("Query cancelled");
          expect(query.cancelled).toBe(true);
          return c.text("cancelled");
        });
        expect((await call(cancellation)).status).toBe(200);
      } finally {
        lease.release();
      }
    } finally {
      await pool.close({ timeout: 0 });
    }
  });

  test("pool methods have stable identity and replacements can delegate to the saved method", async () => {
    const pool = createSql({ max: 1 });
    for (const method of ["begin", "transaction", "reserve", "connect", "unsafe", "file", "notify"] as const)
      expect(pool[method]).toBe(pool[method]);
    const original = pool.begin.bind(pool);
    let calls = 0;
    const begin = spyOn(pool, "begin").mockImplementation(async (run) => {
      if (typeof run !== "function") throw new Error("Expected transaction callback");
      calls++;
      return original(run);
    });
    try {
      const read = () => pool.begin((tx) => tx`SELECT 42 AS answer`);
      expect(await read()).toEqual([{ answer: 42 }]);
      const response = await withRequestSql(new Request("https://example.test/"), async () => Response.json(await read()));
      expect(await response.json()).toEqual([{ answer: 42 }]);
      expect(calls).toBe(2);
      begin.mockRestore();
      expect(await read()).toEqual([{ answer: 42 }]);
      expect(calls).toBe(2);
    } finally {
      begin.mockRestore();
      await pool.close({ timeout: 0 });
    }
  });

  for (const kind of ["query", "reserve", "begin"] as const)
    test(`after disconnect a later ${kind} can finalize work, while its pool wait remains bounded`, async () => {
      const pool = createSql({ max: 1 });
      const write = async () => {
        if (kind === "begin") await pool.begin((tx) => tx`INSERT INTO request_pool_finalize VALUES (1)`);
        else if (kind === "reserve") {
          const lease = await pool.reserve();
          try {
            await lease`INSERT INTO request_pool_finalize VALUES (1)`;
          } finally {
            lease.release();
          }
        } else await pool`INSERT INTO request_pool_finalize VALUES (1)`;
      };
      const abort = new AbortController();
      const app = new Hono().get("/", async (c) => {
        abort.abort(new Error("the effect finishes after disconnect"));
        await write();
        return c.text("finalized");
      });
      let held: Awaited<ReturnType<typeof pool.reserve>> | undefined;
      try {
        await pool`CREATE TEMP TABLE request_pool_finalize (value integer)`;
        expect(await (await call(app, abort.signal)).text()).toBe("finalized");
        held = await pool.reserve();
        // Even a request which was already disconnected gets a finite acquire
        // timeout for subsequent cleanup; it must not skip the guard entirely.
        expect((await call(app, abort.signal)).status).toBe(503);
        held.release();
        held = undefined;
        expect(await pool<{ count: number }[]>`SELECT count(*)::integer AS count FROM request_pool_finalize`).toEqual([{ count: 1 }]);
      } finally {
        held?.release();
        await pool.close({ timeout: 0 });
      }
    });

  for (const end of ["disconnect", "overload"] as const)
    test(`a shared signer refresh survives its first caller's ${end}`, async () => {
      const pool = createSql({ max: 1 });
      let held: Awaited<ReturnType<typeof pool.reserve>> | undefined = await pool.reserve();
      const refreshes = new SignerRefreshes<string, unknown>();
      const started = Promise.withResolvers<void>();
      const abort = new AbortController();
      const failures: unknown[] = [];
      let calls = 0;
      const refresh = () =>
        refreshes.run(
          "invocation",
          async () => {
            calls++;
            const query = pool`SELECT 42 AS answer`.execute();
            started.resolve();
            return await query;
          },
          () => {},
        );
      const firstApp = new Hono().get("/", async (c) => {
        const flight = refresh();
        void flight.catch((error) => failures.push(error));
        await started.promise;
        if (end === "overload") await pool`SELECT 1`;
        return c.json(await flight);
      });
      const secondApp = new Hono().get("/", async (c) => c.json(await refresh()));
      const first = call(firstApp, abort.signal);
      let second: Promise<Response> | undefined;
      try {
        await started.promise;
        second = call(secondApp);
        if (end === "disconnect") abort.abort(new Error("first caller disconnected"));
        else expect((await first).status).toBe(503);
        await Bun.sleep(ACQUIRE_MS * 2);
        expect(failures).toEqual([]);
        expect(calls).toBe(1);
        held.release();
        held = undefined;
        expect(await (await second).json()).toEqual([{ answer: 42 }]);
        if (end === "disconnect") expect((await first).status).toBe(200);
      } finally {
        held?.release();
        await Promise.allSettled([first, second]);
        await pool.close({ timeout: 0 });
      }
    });

  for (const mode of ["task", "interval", "heartbeat", "detached timeout"] as const)
    test(`a ${mode} started in a request inherits neither its acquire timeout nor its disconnect`, async () => {
      const pool = createSql({ max: 1 });
      const lease = await pool.reserve();
      const controller = createQuiesceController();
      const tracker = createRuntimeTaskTracker({ controller });
      tracker.open();
      let task: Promise<unknown> | null = null;
      let interval: { stop(): void | Promise<void> } | undefined;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let finish = (_value: unknown) => {};
      const completed = new Promise((resolve) => {
        finish = resolve;
      });
      const failures: unknown[] = [];
      const abort = new AbortController();
      const app = new Hono().get("/", (c) => {
        const run = async () => {
          try {
            finish(await pool`SELECT 42 AS answer`);
          } catch (error) {
            failures.push(error);
            finish(null);
          }
        };
        if (mode === "task") task = tracker.run(run);
        else if (mode === "interval")
          interval = startRuntimeInterval({ intervalMs: 60_000, run, onError: (error) => failures.push(error), controller });
        else if (mode === "heartbeat") interval = startRuntimeHeartbeat({ intervalMs: 10, run, onError: (error) => failures.push(error) });
        else
          timeout = withoutRequestSql(() =>
            setTimeout(() => {
              task = run();
            }, 0),
          );
        return c.text("started");
      });
      let held = true;
      try {
        expect((await call(app, abort.signal)).status).toBe(200);
        abort.abort(new Error("request ended"));
        await Bun.sleep(ACQUIRE_MS * 2);
        expect(failures).toEqual([]);
        lease.release();
        held = false;
        expect(await completed).toEqual([{ answer: 42 }]);
      } finally {
        if (held) lease.release();
        clearTimeout(timeout);
        await task;
        await interval?.stop();
        await tracker.drain();
        tracker.close();
        await pool.close({ timeout: 0 });
      }
    });

  test("streamed requests get an independent bound for later acquisitions", async () => {
    const pool = createSql({ max: 1 });
    let resume = () => {};
    const later = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const app = new Hono().get(
      "/",
      () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(new TextEncoder().encode("first\n"));
              await later;
              await pool`SELECT 42`;
              controller.enqueue(new TextEncoder().encode("second\n"));
              controller.close();
            },
          }),
        ),
    );
    try {
      const reader = (await call(app)).body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe("first\n");
      // The response's age does not spend the budget of a later acquire.
      await Bun.sleep(ACQUIRE_MS * 2);
      resume();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe("second\n");
      expect((await reader.read()).done).toBe(true);
    } finally {
      resume();
      await pool.close({ timeout: 0 });
    }
  });

  test("a healthy request adds no SQL statements", async () => {
    const meter = await meterSql();
    try {
      const app = new Hono().get("/", async (c) => c.json(await sql`SELECT 42 AS answer`));
      const statements = await meter.during(async () => {
        for (let index = 0; index < 5; index++) expect((await call(app)).status).toBe(200);
      });
      expect(statements).toEqual(Array(5).fill("SELECT 42 AS answer"));
    } finally {
      await meter.close();
    }
  });

  test("measures 1000 native and final-adapter SELECT requests with the same max-10 pool", async () => {
    process.env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS = "5000";
    const native = new SQL({ url: connections().database.url, max: 10 });
    const bounded = requestSqlPool(native);
    const app = new Hono()
      .get("/native", async (c) => c.json(await native`SELECT 42 AS answer`))
      .get("/bounded", async (c) => c.json(await bounded`SELECT 42 AS answer`));
    const timings = { native: [] as number[], bounded: [] as number[] };
    const run = async (path: "native" | "bounded") => {
      const request = new Request(`http://localhost/${path}`);
      const start = performance.now();
      const response = path === "native" ? await app.fetch(request) : await withRequestSql(request, () => app.fetch(request));
      expect(await response.json()).toEqual([{ answer: 42 }]);
      return (performance.now() - start) * 1_000;
    };
    try {
      for (let index = 0; index < 100; index++) {
        await run("native");
        await run("bounded");
      }
      for (let index = 0; index < 1_000; index++)
        for (const path of index % 2 ? (["bounded", "native"] as const) : (["native", "bounded"] as const))
          timings[path].push(await run(path));
      const distribution = (values: number[]) => {
        values.sort((a, b) => a - b);
        return { count: values.length, p50us: values[499], p95us: values[949] };
      };
      console.info(
        JSON.stringify({ poolMax: native.options.max, native: distribution(timings.native), bounded: distribution(timings.bounded) }),
      );
    } finally {
      process.env.CLOUD_DATABASE_ACQUIRE_TIMEOUT_MS = String(ACQUIRE_MS);
      await native.close({ timeout: 0 });
    }
  }, 30_000);
});
