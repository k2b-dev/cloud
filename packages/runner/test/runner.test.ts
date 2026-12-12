import { expect, jest, spyOn, test } from "bun:test";
import { CODE_CHECK_LIMITS, type CodeCheckResult } from "@k2b/cloud/code";
import type { RunnerBridge, RunnerCompleteRequest, RunnerJobLease, RunnerLease, RunnerLeaseProof } from "@k2b/cloud/code/runner";
import { BundleCache, bundleHash } from "../src/cache";
import type { RunnerEngine } from "../src/engine";
import { reserveJobIdentities } from "../src/identities";
import { executeRunnerJob } from "../src/jobs";
import { Runner } from "../src/runner";
import { config, lease, source } from "./fixtures";

const NOW = Date.UTC(2030, 0, 2);
const waitFor = async (predicate: () => boolean) => {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await Bun.sleep(2);
  }
  throw new Error("Expected runner state was not reached");
};
function mockBridge(runs: RunnerLease[]) {
  const completions: RunnerCompleteRequest[] = [];
  const fetched: number[] = [];
  const beats: RunnerLeaseProof[] = [];
  let bundles = 0;
  const bridge: RunnerBridge = {
    configure: async () => config,
    fetch: async ({ freeSlots }, signal) => {
      fetched.push(freeSlots);
      if (runs.length) return { runs: runs.splice(0, freeSlots) };
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return { runs: [] };
    },
    bundle: async () => {
      bundles++;
      return source;
    },
    heartbeat: async (request) => {
      beats.push(request);
      return { leaseExpiresAt: NOW + 5000 };
    },
    complete: async (request) => {
      completions.push(request);
    },
    call: async () => ({ ok: true, data: null }),
  };
  return { bridge, completions, fetched, beats, bundles: () => bundles };
}

test("an idle file source fails within the per-chunk transport budget", async () => {
  jest.setSystemTime(NOW);
  const mock = mockBridge([lease({ kind: "request" })]);
  mock.bridge.configure = async () => ({ ...config, transportMs: 100 });
  mock.bridge.file = async () => {};
  let cancelled = false;
  let sourceController: ReadableStreamDefaultController<Uint8Array>;
  const file = new ReadableStream<Uint8Array>({
    start(controller) {
      sourceController = controller;
    },
    cancel() {
      cancelled = true;
    },
  });
  const engine: RunnerEngine = {
    load: async () => {},
    run: async () => ({
      outcome: "succeeded",
      response: { kind: "file", status: 200, name: "idle.csv", type: "text/csv", body: "" },
      file,
    }),
    kill: async () => {},
    close: async () => {},
  };
  const runner = new Runner(mock.bridge, engine);
  const running = runner.start();
  try {
    await waitFor(() => mock.completions.length > 0);
    expect(mock.completions[0]?.outcome).toBe("failed");
    expect(cancelled).toBe(true);
  } finally {
    if (!cancelled) sourceController!.close();
    runner.stop();
    await running;
    jest.useRealTimers();
  }
});

test("free slots bound admission, heartbeat carries the lease, stop drains without fetching", async () => {
  jest.setSystemTime(NOW);
  const mock = mockBridge([lease({ runId: "a", heartbeatMs: 5 }), lease({ runId: "b" }), lease({ runId: "c" })]);
  const finish = Promise.withResolvers<void>();
  const started: string[] = [];
  const engine: RunnerEngine = {
    load: async () => {},
    run: async (run) => {
      started.push(run.runId);
      await finish.promise;
      return "succeeded";
    },
    kill: async () => {},
    close: async () => {},
  };
  const runner = new Runner(mock.bridge, engine);
  const running = runner.start();
  try {
    await waitFor(() => started.length === 2 && mock.beats.length > 0);
    expect(mock.fetched).toEqual([2]);
    expect(mock.bundles()).toBe(2);
    expect(mock.beats[0]).toEqual({ runId: "a", generation: 1, token: "opaque-run-token" });
    runner.stop();
    expect(mock.completions).toHaveLength(0);
    finish.resolve();
    await running;
    expect(mock.fetched).toEqual([2]);
    expect(mock.completions.map(({ outcome }) => outcome)).toEqual(["succeeded", "succeeded"]);
    expect(started).toEqual(["a", "b"]);
  } finally {
    runner.stop();
    finish.resolve();
    await running;
    jest.useRealTimers();
  }
});

test("stop cancels an outstanding long-poll and ignores leases racing its cancellation", async () => {
  jest.setSystemTime(NOW);
  const mock = mockBridge([]);
  let polling = false;
  mock.bridge.fetch = async (_, signal) => {
    polling = true;
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    return { runs: [lease()] };
  };
  let loaded = false;
  const engine: RunnerEngine = {
    load: async () => {
      loaded = true;
    },
    run: async () => "succeeded",
    kill: async () => {},
    close: async () => {},
  };
  const runner = new Runner(mock.bridge, engine);
  const running = runner.start();
  try {
    await waitFor(() => polling);
    runner.stop();
    await running;
    expect(loaded).toBe(false);
  } finally {
    runner.stop();
    await running;
    jest.useRealTimers();
  }
});

for (const cause of ["wall_clock_limit", "lease_lost"] as const) {
  test(`an uncompleted run stops at ${cause} without resetting its budget`, async () => {
    jest.setSystemTime(NOW);
    const mock = mockBridge([lease({ deadlineAt: NOW + (cause === "wall_clock_limit" ? 20 : 5000), leaseExpiresAt: NOW + 30 })]);
    const engine: RunnerEngine = {
      load: async () => {},
      run: async (_, signal) => {
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
        throw new Error("aborted");
      },
      kill: async () => {},
      close: async () => {},
    };
    const runner = new Runner(mock.bridge, engine);
    const running = runner.start();
    try {
      await waitFor(() => mock.completions.length > 0);
      runner.stop();
      await running;
      expect(mock.completions[0]?.outcome).toBe(cause);
    } finally {
      runner.stop();
      await running;
      jest.useRealTimers();
    }
  });
}

test("bundle cache rejects hash mismatch, bounds memory and evicts least recently used modules", async () => {
  const cache = new BundleCache(2, 2);
  let reads = 0;
  const read = async (text: string) => {
    reads++;
    return text;
  };
  for (const text of ["a", "b", "a", "c", "b"]) await cache.get(bundleHash(text), () => read(text));
  expect(reads).toBe(4);
  await expect(cache.get(bundleHash("x"), () => read("z"))).rejects.toThrow("runner_invalid_bundle");
  await expect(cache.get(bundleHash("long"), () => read("long"))).rejects.toThrow("runner_invalid_bundle");
});

test("a fenced heartbeat immediately ends its attempt before the previous lease expires", async () => {
  const { RunnerLeaseLostError } = await import("@k2b/cloud/code/runner");
  jest.setSystemTime(NOW);
  const mock = mockBridge([lease({ heartbeatMs: 5 })]);
  mock.bridge.heartbeat = async () => {
    throw new RunnerLeaseLostError();
  };
  const engine: RunnerEngine = {
    load: async () => {},
    run: async (_, signal) => {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      return "failed";
    },
    kill: async () => {},
    close: async () => {},
  };
  const runner = new Runner(mock.bridge, engine);
  const running = runner.start();
  try {
    await waitFor(() => mock.completions.length > 0);
    runner.stop();
    await running;
    expect(mock.completions[0]?.outcome).toBe("lease_lost");
  } finally {
    runner.stop();
    await running;
    jest.useRealTimers();
  }
});

test("a fenced bundle download reports lease_lost without executing code", async () => {
  const { RunnerLeaseLostError } = await import("@k2b/cloud/code/runner");
  jest.setSystemTime(NOW);
  const mock = mockBridge([lease()]);
  mock.bridge.bundle = async () => {
    throw new RunnerLeaseLostError();
  };
  let executed = false;
  const runner = new Runner(mock.bridge, {
    load: async () => {
      executed = true;
    },
    run: async () => "succeeded",
    kill: async () => {},
    close: async () => {},
  });
  const running = runner.start();
  try {
    await waitFor(() => mock.completions.length > 0);
    runner.stop();
    await running;
    expect(mock.completions[0]?.outcome).toBe("lease_lost");
    expect(executed).toBe(false);
  } finally {
    runner.stop();
    await running;
    jest.useRealTimers();
  }
});

test("identical bundles retain independent lease failures across organizations", async () => {
  const { RunnerLeaseLostError } = await import("@k2b/cloud/code/runner");
  jest.setSystemTime(NOW);
  const mock = mockBridge([lease({ runId: "a" }), lease({ runId: "b", organizationId: "other-org" })]);
  mock.bridge.bundle = async ({ runId }) => {
    if (runId === "a") throw new RunnerLeaseLostError();
    return source;
  };
  const runner = new Runner(mock.bridge, {
    load: async () => {},
    run: async () => "succeeded",
    kill: async () => {},
    close: async () => {},
  });
  const running = runner.start();
  try {
    await waitFor(() => mock.completions.length === 2);
    runner.stop();
    await running;
    expect(mock.completions.find(({ runId }) => runId === "a")?.outcome).toBe("lease_lost");
    expect(mock.completions.find(({ runId }) => runId === "b")?.outcome).toBe("succeeded");
  } finally {
    runner.stop();
    await running;
    jest.useRealTimers();
  }
});

test("C13b jobs and runs consume one shared advertised slot budget", async () => {
  jest.setSystemTime(NOW);
  const mock = mockBridge([]);
  let polls = 0;
  const started: string[] = [];
  const finish = Promise.withResolvers<void>();
  const bridge: RunnerBridge = {
    ...mock.bridge,
    fetch: async ({ freeSlots }, signal) => {
      polls++;
      expect(freeSlots).toBe(2);
      if (polls === 1)
        return {
          runs: [lease()],
          jobs: [
            {
              kind: "check",
              jobId: "11111111-1111-4111-8111-111111111111",
              generation: 1,
              leaseKey: "a".repeat(64),
              deadlineAt: NOW + 5000,
              leaseExpiresAt: NOW + 5000,
              heartbeatMs: 100,
              inputBytes: 2,
              outputBytes: 1000,
            },
          ],
        };
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      return { runs: [] };
    },
    jobInput: async () => "{}",
    jobHeartbeat: async () => ({ leaseExpiresAt: NOW + 5000 }),
    jobComplete: async () => {},
  };
  const engine: RunnerEngine = {
    load: async () => {},
    run: async () => {
      started.push("run");
      await finish.promise;
      return "succeeded";
    },
    kill: async () => {},
    close: async () => {},
  };
  const runner = new Runner(
    bridge,
    engine,
    () => {},
    async () => {
      started.push("check");
      await finish.promise;
      return { kind: "check", result: { ok: false, diagnostics: [] } };
    },
  );
  const running = runner.start();
  try {
    await waitFor(() => started.length === 2);
    expect(polls).toBe(1);
    runner.stop();
    finish.resolve();
    await running;
    expect(started.sort()).toEqual(["check", "run"]);
  } finally {
    runner.stop();
    finish.resolve();
    await running;
    jest.useRealTimers();
  }
});

test("C13b successfully reaped job ranges are reused without consuming production identities", () => {
  const first = reserveJobIdentities();
  const expected = first.first;
  first.release();
  for (let index = 0; index < 40000; index++) {
    const next = reserveJobIdentities();
    expect(next.first).toBe(expected);
    next.release();
  }
});

test("checker jobs preserve Core's memory limit independently of the runtime process budget", async () => {
  const request = { files: { "code.ts": "export {};" }, entry: "code.ts", limits: CODE_CHECK_LIMITS };
  const input = JSON.stringify({ kind: "check", request });
  const job: RunnerJobLease = {
    kind: "check",
    jobId: "11111111-1111-4111-8111-111111111111",
    generation: 1,
    leaseKey: "a".repeat(64),
    deadlineAt: NOW + 30000,
    leaseExpiresAt: NOW + 15000,
    heartbeatMs: 5000,
    inputBytes: Buffer.byteLength(input),
    outputBytes: CODE_CHECK_LIMITS.outputBytes,
  };
  expect(config.processMemoryBytes).toBeLessThan(CODE_CHECK_LIMITS.memoryBytes);
  const result = await executeRunnerJob(job, input, config, AbortSignal.timeout(5000), (command, stderr) => {
    expect(command.at(-1)).toBe("/app/checker.js");
    expect(stderr).toBe("pipe");
    return Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        "-e",
        `const input = await Bun.stdin.json();
         if (input.limits.memoryBytes !== ${CODE_CHECK_LIMITS.memoryBytes} || "config" in input) process.exit(1);
         console.log(JSON.stringify({ ok: false, diagnostics: [] }));`,
      ],
      { env: {}, stdin: "pipe", stdout: "pipe", stderr },
    );
  });
  expect(result).toEqual({ kind: "check", result: { ok: false, diagnostics: [] } });
});

test.each(["maximum-record", "ascii-overflow", "utf8-overflow", "invalid-utf8-overflow"] as const)(
  "checker stderr is bounded and drained without changing stdout: %s",
  async (kind) => {
    const phases = [
      "write-inputs",
      "analyze:spawn",
      "analyze:run",
      "analyze:response",
      "write-tsconfig",
      "typecheck:spawn",
      "typecheck:run",
      "typecheck:response",
      "bundle:spawn",
      "bundle:run",
      "bundle:response",
    ].map((phase) => ({
      phase,
      elapsedMs: Number.MAX_SAFE_INTEGER,
      ...(phase.endsWith(":run") || phase.endsWith(":response") ? { pid: Number.MAX_SAFE_INTEGER } : {}),
    }));
    const record = `${JSON.stringify({
      code: "code_check_time_limit",
      phase: "bundle:response",
      pid: Number.MAX_SAFE_INTEGER,
      elapsedMs: Number.MAX_SAFE_INTEGER,
      phases,
    })}\n`;
    expect(phases).toHaveLength(11);
    expect(Buffer.byteLength(record)).toBeLessThan(11 * 128 + 256);
    const payload =
      kind === "maximum-record"
        ? JSON.stringify(record)
        : kind === "ascii-overflow"
          ? '"x".repeat(1024 * 1024)'
          : kind === "utf8-overflow"
            ? '"😀".repeat(256 * 1024)'
            : "Buffer.alloc(1024 * 1024, 255)";
    const input = JSON.stringify({ kind: "check", request: {} });
    const checked = {
      ok: false,
      diagnostics: [{ code: "code_check_time_limit", message: "unchanged", file: "code.ts", line: 1, column: 1 }],
    } satisfies CodeCheckResult;
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await executeRunnerJob(
        {
          kind: "check",
          jobId: "11111111-1111-4111-8111-111111111111",
          generation: 1,
          leaseKey: "a".repeat(64),
          deadlineAt: NOW + 30000,
          leaseExpiresAt: NOW + 15000,
          heartbeatMs: 5000,
          inputBytes: Buffer.byteLength(input),
          outputBytes: CODE_CHECK_LIMITS.outputBytes,
        },
        input,
        config,
        AbortSignal.timeout(5000),
        (_command, stderr) =>
          Bun.spawn(
            [
              process.execPath,
              "--no-env-file",
              "-e",
              `await Bun.stdin.json();
           await Bun.write(Bun.stderr, ${payload});
           console.log(${JSON.stringify(JSON.stringify(checked))});`,
            ],
            { env: {}, stdin: "pipe", stdout: "pipe", stderr },
          ),
      );
      expect(result).toEqual({ kind: "check", result: checked });
      expect(log).toHaveBeenCalledTimes(1);
      const [line] = log.mock.calls[0]!;
      if (typeof line !== "string") throw new Error("Expected a bounded checker log");
      expect(Buffer.byteLength(line)).toBeLessThanOrEqual(2 * 1024);
      if (kind === "maximum-record") expect(line).toBe(record);
      else {
        expect(line.endsWith("\n[checker stderr truncated]")).toBe(true);
        if (kind !== "invalid-utf8-overflow") expect(line).not.toContain("\uFFFD");
      }
    } finally {
      log.mockRestore();
    }
  },
);

test.each(["test", "simulate"] as const)("%s jobs keep untrusted stderr out of the server log", async (kind) => {
  const input = JSON.stringify({ kind, execution: {}, limits: {} });
  const result = await executeRunnerJob(
    {
      kind,
      jobId: "11111111-1111-4111-8111-111111111111",
      generation: 1,
      leaseKey: "a".repeat(64),
      deadlineAt: NOW + 30000,
      leaseExpiresAt: NOW + 15000,
      heartbeatMs: 5000,
      inputBytes: Buffer.byteLength(input),
      outputBytes: CODE_CHECK_LIMITS.outputBytes,
    },
    input,
    config,
    AbortSignal.timeout(5000),
    (_command, stderr) => {
      expect(stderr).toBe("ignore");
      return Bun.spawn(
        [
          process.execPath,
          "--no-env-file",
          "-e",
          `await Bun.stdin.json(); console.error("untrusted stderr");
           console.log(JSON.stringify({version: 1, mode: ${JSON.stringify(kind)}, ok: true, error: null, diagnostics: [], cases: []}));`,
        ],
        { env: {}, stdin: "pipe", stdout: "pipe", stderr },
      );
    },
  );
  expect(result).toMatchObject({ kind, result: { ok: true } });
});

for (const cooperative of [true, false])
  test(`C13b cancellation recycles only a reaped launcher receipt (cooperative: ${cooperative})`, async () => {
    const cancel = new AbortController();
    const input = JSON.stringify({ kind: "check", request: {} });
    let started = false;
    let first = 0;
    const work = executeRunnerJob(
      {
        kind: "check",
        jobId: "11111111-1111-4111-8111-111111111111",
        generation: 1,
        leaseKey: "a".repeat(64),
        deadlineAt: NOW + 30000,
        leaseExpiresAt: NOW + 15000,
        heartbeatMs: 5000,
        inputBytes: Buffer.byteLength(input),
        outputBytes: 1000,
      },
      input,
      config,
      cancel.signal,
      (command) => {
        first = Number(command[1]);
        return Bun.spawn(
          [
            process.execPath,
            "--no-env-file",
            "-e",
            `process.on("SIGTERM", () => { ${cooperative ? "process.exit(124);" : ""} }); process.send("ready"); setInterval(() => {}, 1000);`,
          ],
          {
            env: {},
            stdin: "pipe",
            stdout: "pipe",
            stderr: "ignore",
            ipc: () => {
              started = true;
            },
          },
        );
      },
    ).catch((error: unknown) => error);
    try {
      await waitFor(() => started);
      cancel.abort();
      expect(await work).toBeInstanceOf(Error);
      expect(first).toBeGreaterThan(0);
      const next = reserveJobIdentities();
      try {
        if (cooperative) expect(next.first).toBe(first);
        else expect(next.first).not.toBe(first);
      } finally {
        next.release();
      }
    } finally {
      cancel.abort();
      await work;
    }
  }, 10000);

test("request leases return the checked response through completion; background runs carry no response", async () => {
  jest.setSystemTime(NOW);
  const mock = mockBridge([lease({ runId: "request", kind: "request" }), lease({ runId: "background" })]);
  const response = { kind: "json" as const, status: 201, body: '{"created":true}' };
  const engine: RunnerEngine = {
    load: async () => {},
    run: async () => ({ outcome: "succeeded", response }),
    kill: async () => {},
    close: async () => {},
  };
  const runner = new Runner(mock.bridge, engine);
  const running = runner.start();
  try {
    await waitFor(() => mock.completions.length === 2);
    expect(mock.completions.find((value) => value.runId === "request")).toMatchObject({ outcome: "succeeded", response });
    expect(mock.completions.find((value) => value.runId === "background")).not.toHaveProperty("response");
  } finally {
    runner.stop();
    await running;
    jest.useRealTimers();
  }
});

test("harden direct output submissions through the trusted runner transport", async () => {
  const { CODE_OUTPUT_OPERATION, CODE_OUTPUT_INTERVAL_MS } = await import("@k2b/cloud/code");
  jest.setSystemTime(NOW);
  const mock = mockBridge([lease()]);
  const sent: { at: number; dropped: number }[] = [];
  mock.bridge.output = async ({ batch }) => {
    sent.push({ at: Date.now(), dropped: batch.droppedLines });
  };
  let call: Parameters<RunnerEngine["load"]>[3] | undefined;
  const runner = new Runner(mock.bridge, {
    load: async (_lease, _source, _config, submit) => {
      call = submit;
    },
    run: async () => {
      if (!call) throw new Error("Missing bridge");
      for (let seq = 1; seq <= 100; seq++)
        await call(CODE_OUTPUT_OPERATION, {
          seq,
          entries: [{ kind: "log", at: new Date().toISOString(), level: "log", text: "fixture" }],
          droppedLines: 0,
          droppedBytes: 0,
        });
      jest.setSystemTime(NOW + CODE_OUTPUT_INTERVAL_MS);
      return "succeeded";
    },
    kill: async () => {},
    close: async () => {},
  });
  const running = runner.start();
  try {
    await waitFor(() => mock.completions.length === 1);
    expect(sent).toEqual([
      { at: NOW, dropped: 0 },
      { at: NOW + CODE_OUTPUT_INTERVAL_MS, dropped: 99 },
    ]);
  } finally {
    runner.stop();
    await running;
    jest.useRealTimers();
  }
});
