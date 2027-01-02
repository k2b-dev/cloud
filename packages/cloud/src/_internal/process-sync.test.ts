import { afterEach, expect, spyOn, test } from "bun:test";
import { createServer, type Socket, connect as tcpConnect } from "node:net";
import * as syncModule from "@k2b/sync";
import { initializeTestPlatform, natsServers, natsSuite, testSyncNamespace } from "../../../../scripts/fixtures/test-infra";
import { env } from "../config/env";
import * as logging from "../services/logging";
import * as quiesce from "../services/runtime-quiesce";
import * as nats from "./nats-connection";
import { getProcessSync, lazySync, startProcessSync, waitForNats } from "./process-sync";

const suite = natsSuite();
const originalNamespace = process.env.SYNC_NAMESPACE;
const natsServersConfigured = () => Boolean(process.env.CLOUD_TEST_NATS_SERVERS);
afterEach(async () => {
  if (originalNamespace === undefined) delete process.env.SYNC_NAMESPACE;
  else process.env.SYNC_NAMESPACE = originalNamespace;
  if (natsServersConfigured()) await initializeTestPlatform();
});
const isolate = async () => {
  process.env.SYNC_NAMESPACE = testSyncNamespace("process");
  await initializeTestPlatform();
};

/**
 * A loopback port that resets every connection until `open()`, then forwards
 * each one to the test NATS server: NATS that becomes reachable only after the
 * process started, as after a restart of the whole stack. It listens all along,
 * so no other program can take the number in between.
 */
const delayedNats = async () => {
  const upstream = new URL(natsServers()[0]!);
  const sockets = new Set<Socket>();
  let open = false;
  const server = createServer((client) => {
    if (!open) return void client.resetAndDestroy();
    const broker = tcpConnect(Number(upstream.port || 4222), upstream.hostname);
    for (const socket of [client, broker]) {
      sockets.add(socket);
      socket.on("error", () => {
        client.destroy();
        broker.destroy();
      });
      socket.on("close", () => sockets.delete(socket));
    }
    client.pipe(broker).pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `nats://127.0.0.1:${port}`,
    open: () => {
      open = true;
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
};

suite("process Sync lifecycle", () => {
  test("binds one instance, declares lazily, pins replication and drains once", async () => {
    await isolate();
    let calls = 0;
    const primitive = lazySync((sync) => {
      calls++;
      return sync.mutex({ id: "lazy" });
    });
    const create = syncModule.createSync;
    let config: Parameters<typeof create>[0] | undefined;
    const createSpy = spyOn(syncModule, "createSync").mockImplementation((input) => {
      config = input;
      return create(input);
    });
    const runtime = await startProcessSync({ application: "test-app" });
    const drainSpy = spyOn(runtime.sync, "drain");
    try {
      expect(config?.defaults?.replicas).toBe(env.SYNC_REPLICAS);
      expect(calls).toBe(0);
      expect(primitive()).toBe(primitive());
      expect(calls).toBe(1);
      expect(getProcessSync()).toBe(runtime.sync);
      await expect(startProcessSync({ application: "second" })).rejects.toThrow("already");
      const first = runtime.stop();
      expect(runtime.stop()).toBe(first);
      await first;
      expect(drainSpy).toHaveBeenCalledTimes(1);
      expect(() => getProcessSync()).toThrow("not available");
    } finally {
      await runtime.stop();
      drainSpy.mockRestore();
      createSpy.mockRestore();
    }
  });

  test("reports a process drain timeout even when no user handler was aborted", async () => {
    await isolate();
    const errors: Array<{ message: string; metadata?: Record<string, unknown> }> = [];
    const report = spyOn(logging, "logger").mockImplementation(() => ({
      debug() {},
      info() {},
      warn() {},
      error: (message, metadata) => {
        errors.push({ message, metadata });
      },
    }));
    let runtime: Awaited<ReturnType<typeof startProcessSync>> | undefined;
    let restoreDrain: (() => void) | undefined;
    try {
      runtime = await startProcessSync({ application: "test-app" });
      const drain = runtime.sync.drain.bind(runtime.sync);
      const draining = spyOn(runtime.sync, "drain").mockImplementation(async () => ({ ...(await drain()), timedOut: true, aborted: 0 }));
      restoreDrain = () => draining.mockRestore();
      await runtime.stop();
      expect(errors).toContainEqual({
        message: "Sync drain exceeded its shutdown budget",
        metadata: { application: "test-app", completed: 0, aborted: 0, timedOut: true, workers: [] },
      });
      expect(() => getProcessSync()).toThrow("not available");
    } finally {
      try {
        await runtime?.stop();
      } finally {
        restoreDrain?.();
        report.mockRestore();
      }
    }
  });

  test("names the worker that outlives the drain, also when the drain never ends, and stops anyway", async () => {
    await isolate();
    const errors: Array<{ message: string; metadata?: Record<string, unknown> }> = [];
    const report = spyOn(logging, "logger").mockImplementation(() => ({
      debug() {},
      info() {},
      warn() {},
      error: (message, metadata) => {
        errors.push({ message, metadata });
      },
    }));
    const limit = quiesce.withDeadline;
    // Only the drain of the whole process gets this short limit.
    const deadline = spyOn(quiesce, "withDeadline").mockImplementation((work, _timeoutMs, message) => limit(work, 50, message));
    const begun = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let runtime: Awaited<ReturnType<typeof startProcessSync>> | undefined;
    let draining: { mockRestore(): void } | undefined;
    try {
      runtime = await startProcessSync({ application: "test-app" });
      const job = runtime.sync.job<string>({ id: "stuck" });
      await job.process({}, async () => {
        begun.resolve();
        await release.promise;
      });
      await job.submit({ key: "one", input: "one" });
      await begun.promise;
      draining = spyOn(runtime.sync, "drain").mockImplementation(() => new Promise(() => {}));
      await runtime.stop();
      expect(errors.map((error) => error.message)).toEqual([
        "Sync drain did not end; the process stops without it",
        "Sync drain exceeded its shutdown budget",
      ]);
      expect(errors[1]?.metadata).toEqual({ application: "test-app", timedOut: true, workers: ["job stuck"] });
      expect(() => getProcessSync()).toThrow("not available");
    } finally {
      release.resolve();
      await runtime?.stop();
      draining?.mockRestore();
      deadline.mockRestore();
      report.mockRestore();
    }
  });

  for (const mode of ["drain", "stop"]) {
    test(`a process whose handler never ends still ends by itself after its stop (the owner calls ${mode})`, async () => {
      await isolate();
      const child = Bun.spawn([process.execPath, "--no-env-file", `${import.meta.dir}/process-sync-exit.test-fixture.ts`, mode], {
        env: process.env,
        stdout: "pipe",
        stderr: "pipe",
        // Far beyond the second and a half that the stop takes: only a process that hangs is killed.
        timeout: 20_000,
      });
      const [, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect(stdout, stderr).toContain("stopped");
      expect({ code: child.exitCode, signal: child.signalCode }).toEqual({ code: 0, signal: null });
    }, 30_000);
  }

  test("reports startup subject-index overflow without logging unrelated handler errors", async () => {
    await isolate();
    const error = spyOn(console, "error");
    const report = spyOn(logging, "logger").mockReturnValue({ debug: () => {}, info: () => {}, warn: () => {}, error });
    const create = syncModule.createSync;
    const at = new Date("2026-11-18T12:00:00Z");
    const createSpy = spyOn(syncModule, "createSync").mockImplementation((input) => {
      const detail = { phase: "startup_reconcile", code: "SubjectIndexOverflowError", bucket: "KV_runs", total: 100_001, limit: 100_000 };
      input.observe?.({ at, type: "handler_error", kind: "pump", resource: "catchup", error: "Index overflow", detail });
      input.observe?.({ at, type: "handler_error", kind: "pump", resource: "catchup", detail: { code: "SubjectIndexOverflowError" } });
      input.observe?.({ at, type: "handler_error", kind: "pump", resource: "catchup", detail: { phase: "startup_reconcile" } });
      input.observe?.({ at, type: "handler_error", kind: "pump", resource: "catchup", error: "Other handler failure" });
      input.observe?.({ at, type: "worker_started", kind: "pump", resource: "catchup", detail });
      return create(input);
    });
    let runtime: Awaited<ReturnType<typeof startProcessSync>> | undefined;
    try {
      runtime = await startProcessSync({ application: "test-app" });
      expect(error).toHaveBeenCalledTimes(3);
      expect(error).toHaveBeenCalledWith("Index overflow", {
        application: "test-app",
        resource: "catchup",
        kind: "pump",
        phase: "startup_reconcile",
        code: "SubjectIndexOverflowError",
        bucket: "KV_runs",
        total: 100_001,
        limit: 100_000,
      });
    } finally {
      await runtime?.stop();
      createSpy.mockRestore();
      report.mockRestore();
      error.mockRestore();
    }
  });

  test("retries a failed start with a fresh connection, fails at once on a Sync error, and starts cleanly later", async () => {
    await isolate();
    const connect = nats.connectNats;
    const connections: Array<Awaited<ReturnType<typeof connect>>> = [];
    const connectSpy = spyOn(nats, "connectNats").mockImplementation(async (input) => {
      const connection = await connect(input);
      connections.push(connection);
      return connection;
    });
    const failures: Error[] = [];
    const create = syncModule.createSync;
    const createSpy = spyOn(syncModule, "createSync").mockImplementation((input) => {
      const sync = create(input);
      const failure = failures.shift();
      if (failure) spyOn(sync, "ready").mockRejectedValue(failure);
      return sync;
    });
    try {
      // JetStream that does not answer yet heals by waiting: the next attempt gets its own connection.
      failures.push(new Error("JetStream system temporarily unavailable"));
      const runtime = await startProcessSync({ application: "test-app" });
      expect(connections).toHaveLength(2);
      expect(connections[0]!.isClosed()).toBe(true);
      expect(getProcessSync()).toBe(runtime.sync);
      await runtime.stop();

      // A Sync error describes the server or declarations; waiting does not change it.
      connections.length = 0;
      failures.push(new syncModule.UnsupportedServerError("server fixture"));
      await expect(startProcessSync({ application: "test-app" })).rejects.toThrow("server fixture");
      expect(connections).toHaveLength(1);
      expect(connections[0]!.isClosed()).toBe(true);
      expect(() => getProcessSync()).toThrow("not available");
    } finally {
      createSpy.mockRestore();
      connectSpy.mockRestore();
    }
    const runtime = await startProcessSync({ application: "test-app" });
    await runtime.stop();
  });

  test("waits for NATS that becomes reachable after the process started", async () => {
    await isolate();
    const proxy = await delayedNats();
    const servers = process.env.NATS_SERVERS;
    process.env.NATS_SERVERS = proxy.url;
    await initializeTestPlatform();
    const delayMs = 1_500;
    const opening = setTimeout(proxy.open, delayMs);
    try {
      const startedAt = Date.now();
      const runtime = await startProcessSync({ application: "test-delayed" });
      try {
        expect(Date.now() - startedAt).toBeGreaterThanOrEqual(delayMs);
        expect(runtime.sync.health()).toMatchObject({ state: "ready", connection: "connected" });
      } finally {
        await runtime.stop();
      }
    } finally {
      clearTimeout(opening);
      if (servers === undefined) delete process.env.NATS_SERVERS;
      else process.env.NATS_SERVERS = servers;
      await proxy.close();
      await initializeTestPlatform();
    }
  }, 20_000);
});

test("exits the process once NATS does not answer within the startup budget", async () => {
  const exit = spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as typeof process.exit);
  let attempts = 0;
  try {
    const waiting = waitForNats(
      async () => {
        attempts++;
        throw new Error("connection refused");
      },
      { application: "test-budget", budgetMs: 1_500 },
    );
    await expect(waiting).rejects.toThrow("exit 1");
    expect(attempts).toBeGreaterThanOrEqual(2);
    expect(exit).toHaveBeenCalledWith(1);
  } finally {
    exit.mockRestore();
  }
});

// Stopping a NATS node needs a multi-node cluster and Docker control, which the shared test infrastructure does not provide.
test.skip("retains accepted topic events during one explicitly selected node outage", async () => {
  await isolate();
  const container = "sync-test-nats-2";
  const docker = async (action: "stop" | "start") => {
    const child = Bun.spawn(["docker", action, container], { stdout: "pipe", stderr: "pipe" });
    const status = await child.exited;
    if (status !== 0) throw new Error(`docker ${action} ${container}: ${await new Response(child.stderr).text()}`);
  };
  const create = syncModule.createSync;
  let connection: Parameters<typeof create>[0]["connection"] | undefined;
  const createSpy = spyOn(syncModule, "createSync").mockImplementation((config) => {
    connection = config.connection;
    return create(config);
  });
  const runtime = await startProcessSync({ application: "test-failover" });
  let outageStarted = false;
  try {
    const topic = runtime.sync.topic<{ sequence: number }>({
      id: "continuity",
      retention: { maxAgeMs: 60_000, maxBytes: 1_048_576 },
      dedupeWindowMs: 60_000,
      maxPayloadBytes: 1024,
    });
    await runtime.sync.ready();
    await topic.publish({ data: { sequence: 1 } });
    outageStarted = true;
    await docker("stop");
    const second = await topic.publish({ data: { sequence: 2 } });
    const seen: number[] = [];
    for await (const event of topic.replay({ after: topic.cursorAt(0), until: second.cursor })) seen.push(event.data.sequence);
    expect(seen).toEqual([1, 2]);
    await docker("start");
    outageStarted = false;
    expect(runtime.sync.health().connection).toBe("connected");
  } finally {
    try {
      if (outageStarted) await docker("start");
      // Delete only stream names declared in this test's isolated namespace.
      for (const resource of await runtime.sync.resources()) {
        for (const name of resource.natsNames) {
          const response = await connection!.request(`$JS.API.STREAM.DELETE.${name}`, new Uint8Array(), { timeout: 10_000 });
          expect(JSON.parse(new TextDecoder().decode(response.data))).toMatchObject({ success: true });
        }
      }
    } finally {
      await runtime.stop();
      createSpy.mockRestore();
    }
  }
}, 60_000);
