import { afterEach, beforeEach, expect, jest, test as nativeTest, onTestFinished, spyOn } from "bun:test";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudCliContext } from "@k2b/cloud/cli";
import { createLocalCallRecovery, LOCAL_CALL_UNKNOWN, redeliveredLocalResult } from "./local-call-recovery";
import { traceLocalCliTests } from "./local-cli-trace.test-fixture";
import { CLIENT_CALL_RECEIPTS_MAX, type ClientCallReceipts, keepClientCallReceipt, streamAssistantTurn } from "./stream";

// Keep process-wide filesystem instrumentation out of the shared package suite.
if (process.env.ASSISTANT_LOCAL_CLI_CHILD !== "1") {
  nativeTest(
    "local-call-recovery diagnostic suite runs in its own process",
    async () => {
      const child = Bun.spawn([process.execPath, "--no-env-file", "test", import.meta.path], {
        env: { ...process.env, ASSISTANT_LOCAL_CLI_CHILD: "1" },
        stdout: "pipe",
        stderr: "pipe",
      });
      onTestFinished(async () => {
        if (child.exitCode === null) child.kill();
        await child.exited;
      });
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect({ code, output: code === 0 ? "passed" : stdout + stderr }).toEqual({ code: 0, output: "passed" });
    },
    60_000,
  );
} else {
  const diagnostic = traceLocalCliTests("local-call-recovery");
  const test = diagnostic.test;

  const NOW = Date.parse("2026-01-01T00:00:00Z");
  const call = { conversationId: "chat", turnId: "turn", callId: "call", name: "local_write" };
  const result = { status: "completed", path: "notes.md", mode: "append", size: 1 };
  let root: string;
  let directory: string;
  let clock: number;
  let timer: ReturnType<typeof spyOn<typeof Date, "now">>;
  let effects: number;
  let queries: number;
  let isPending: boolean;
  let notices: string[];
  let ctx: CloudCliContext;
  const signal = () => new AbortController().signal;
  beforeEach(() =>
    diagnostic.setup(async () => {
      root = await fs.mkdtemp(join(tmpdir(), "local-call-recovery-"));
      directory = join(root, "claims");
      clock = NOW;
      timer = spyOn(Date, "now").mockImplementation(() => clock);
      effects = 0;
      queries = 0;
      isPending = true;
      notices = [];
      ctx = {
        args: [],
        flags: {},
        options: { server: "https://cloud.test", profile: "test", token: "fixture-token", output: "text" },
        getDefault: async () => undefined,
        setDefault: async () => {},
        createApiClient: () => {
          throw new Error("Unused");
        },
        fetch: async () => {
          queries++;
          return Response.json(isPending ? [{ type: "frontend_tool", name: call.name, callId: call.callId }] : []);
        },
        readJson: async (response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.json();
        },
        print: () => {},
        write: async () => {},
        error: () => {},
        json: () => {},
        jsonLine: () => {},
        table: () => {},
      };
    }),
  );
  afterEach(() =>
    diagnostic.cleanup(async () => {
      timer.mockRestore();
      await fs.rm(root, { recursive: true, force: true });
    }),
  );
  const recovery = () => createLocalCallRecovery(ctx.options, directory);
  const notice = async (value: string) => {
    notices.push(value);
  };
  const execute = async (beforeEffect: (signal: AbortSignal) => Promise<boolean>) => {
    if (!(await beforeEffect(signal()))) return;
    effects++;
    return result;
  };
  const run = (store = recovery(), extra: Partial<Parameters<typeof store.run>[0]> = {}) =>
    store.run({ ctx, call, signal: signal(), execute, notice, ...extra });
  const entries = async () => fs.readdir(directory).catch(() => []);
  const entry = async () => join(directory, (await entries()).find((name) => name.endsWith(".json"))!);

  test("claim follows approval, precedes the pending check, and stores the result privately", async () => {
    const store = recovery();
    await run(store, { execute: async () => ({ status: "denied", error: "Declined" }) });
    expect(await entries()).toEqual([]);
    ctx.fetch = async () => {
      const stored = JSON.parse(await fs.readFile(await entry(), "utf8"));
      expect(stored).toMatchObject({ state: "running", pid: process.pid, at: NOW });
      expect(stored).not.toHaveProperty("token");
      expect(stored).not.toHaveProperty("args");
      return Response.json([{ type: "frontend_tool", name: call.name, callId: call.callId }]);
    };
    expect(await run(store)).toEqual({ result, tracked: true });
    expect(JSON.parse(await fs.readFile(await entry(), "utf8"))).toMatchObject({ state: "result", result });
    expect((await fs.stat(directory)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(await entry())).mode & 0o777).toBe(0o600);
  });

  test("a stored result is reused across instances and profiles", async () => {
    await run();
    const otherOptions = { ...ctx.options, profile: "another" };
    expect(await run(createLocalCallRecovery(otherOptions, directory))).toEqual({ result, tracked: true });
    expect(effects).toBe(1);
    expect(queries).toBe(1);
  });

  test("a settled call releases a new claim and never executes a stale snapshot", async () => {
    isPending = false;
    expect(await run()).toBeUndefined();
    expect(effects).toBe(0);
    expect(await entries()).toEqual([]);
    expect(await run()).toBeUndefined();
    expect(effects).toBe(0);
  });

  test("a call settled elsewhere during approval does not execute", async () => {
    expect(
      await run(recovery(), {
        execute: async (beforeEffect) => {
          // Another editor declines while this editor's question remains open.
          isPending = false;
          if (!(await beforeEffect(signal()))) return;
          effects++;
          return result;
        },
      }),
    ).toBeUndefined();
    expect(effects).toBe(0);
    expect(await entries()).toEqual([]);
  });

  test("simultaneous claim attempts execute the effect only once", async () => {
    const release = Promise.withResolvers<void>();
    let arrived = 0;
    const attempt = () =>
      run(recovery(), {
        execute: async (beforeEffect) => {
          // Both initial reads see no claim; then both try wx.
          if (++arrived === 2) release.resolve();
          await release.promise;
          return execute(beforeEffect);
        },
      });
    const outcomes = await Promise.all([attempt(), attempt()]);
    expect(outcomes.filter((outcome) => outcome?.result && JSON.stringify(outcome.result) === JSON.stringify(result))).toHaveLength(1);
    expect(outcomes.every((outcome) => outcome === undefined || JSON.stringify(outcome.result) === JSON.stringify(result))).toBe(true);
    expect(effects).toBe(1);
    expect(queries).toBe(1);
  });

  test.each(["other-host", "EPERM"])("%s ownership waits before reporting unknown", async (kind) => {
    await run();
    const path = await entry();
    await fs.writeFile(
      path,
      JSON.stringify({ ...call, server: ctx.options.server, state: "running", at: NOW, pid: process.pid, host: "other-host" }),
    );
    const kill =
      kind === "EPERM"
        ? spyOn(process, "kill").mockImplementation(() => {
            throw Object.assign(new Error("Denied"), { code: "EPERM" });
          })
        : undefined;
    try {
      if (kind === "EPERM") {
        const { hostname } = await import("node:os");
        const record = JSON.parse(await fs.readFile(path, "utf8"));
        await fs.writeFile(path, JSON.stringify({ ...record, host: hostname() }));
      }
      expect(await run()).toBeUndefined();
      clock += 150_000;
      expect(await run()).toMatchObject({ result: { status: "failed", error: LOCAL_CALL_UNKNOWN } });
      expect(effects).toBe(1);
    } finally {
      kill?.mockRestore();
    }
  });

  test("failure to write a claim fails closed and names its path", async () => {
    await fs.writeFile(directory, "not a directory");
    expect(await run()).toMatchObject({ result: { status: "failed", error: expect.stringContaining(directory) }, tracked: false });
    expect(effects).toBe(0);
  });

  test("claim sync failure removes its incomplete file without running the effect", async () => {
    const open = fs.open;
    const mocked = spyOn(fs, "open").mockImplementation(async (...args) => {
      const file = await open(...args);
      if (args[1] === "wx") spyOn(file, "sync").mockRejectedValue(new Error("Disk full"));
      return file;
    });
    try {
      expect(await run()).toMatchObject({ result: { status: "failed", error: expect.stringContaining(directory) }, tracked: false });
      expect(effects).toBe(0);
      expect(await entries()).toEqual([]);
    } finally {
      mocked.mockRestore();
    }
  });

  test("Stop preserves the known partial move list while reporting unknown", async () => {
    const abort = new AbortController();
    ctx.fetch = async () => Response.json([{ type: "frontend_tool", name: "local_move", callId: call.callId }]);
    const moved = [{ from: "one", to: "two" }];
    expect(
      await run(recovery(), {
        call: { ...call, name: "local_move" },
        signal: abort.signal,
        execute: async (beforeEffect) => {
          await beforeEffect(signal());
          abort.abort();
          return { status: "failed", moved, conflicts: [], error: "Aborted" };
        },
      }),
    ).toMatchObject({ result: { status: "failed", moved, error: LOCAL_CALL_UNKNOWN } });
  });

  test("a result storage failure still returns the result from memory and removes its staging file", async () => {
    const rename = spyOn(fs, "rename").mockRejectedValue(Object.assign(new Error("Disk full"), { code: "ENOSPC" }));
    try {
      expect(await run()).toEqual({ result, tracked: true });
      expect(effects).toBe(1);
      expect(notices.join("\n")).toContain("sending it from memory");
      expect((await entries()).every((name) => name.endsWith(".json"))).toBe(true);
    } finally {
      rename.mockRestore();
    }
  });

  test("Stop before the claim leaves no receipt; Stop after the claim records an unknown outcome", async () => {
    const abort = new AbortController();
    abort.abort();
    expect(
      await run(recovery(), {
        signal: abort.signal,
        execute: async () => {
          throw abort.signal.reason;
        },
      }),
    ).toBeUndefined();
    expect(await entries()).toEqual([]);
    const later = new AbortController();
    expect(
      await run(recovery(), {
        signal: later.signal,
        execute: async (beforeEffect) => {
          await beforeEffect(later.signal);
          later.abort();
          throw later.signal.reason;
        },
      }),
    ).toMatchObject({ result: { status: "failed", error: LOCAL_CALL_UNKNOWN }, tracked: true });
    expect(notices.join("\n")).toContain(LOCAL_CALL_UNKNOWN);
    expect(await run()).toMatchObject({ result: { status: "failed", error: LOCAL_CALL_UNKNOWN } });
    expect(effects).toBe(0);
  });

  test("a malformed claim fails closed as an unknown outcome", async () => {
    await run();
    await fs.writeFile(await entry(), "{");
    await fs.utimes(await entry(), NOW / 1000, NOW / 1000);
    clock += 150_000;
    expect(await run()).toMatchObject({ result: { status: "failed", error: LOCAL_CALL_UNKNOWN } });
    expect(effects).toBe(1);
  });

  test("an empty claim being published waits for its owner", async () => {
    await run();
    await fs.writeFile(await entry(), "");
    await fs.utimes(await entry(), NOW / 1000, NOW / 1000);
    expect(await run()).toBeUndefined();
    expect(notices).toEqual([]);
  });

  test("a transient claim read error preserves the result instead of reporting unknown", async () => {
    await run();
    const read = spyOn(fs, "readFile").mockRejectedValue(Object.assign(new Error("Too many files"), { code: "EMFILE" }));
    try {
      expect(await run()).toBeUndefined();
      expect(notices.join("\n")).not.toContain(LOCAL_CALL_UNKNOWN);
      expect(await entries()).toHaveLength(1);
    } finally {
      read.mockRestore();
    }
  });

  test.each([false, true])("pending check failure before the effect releases its own claim, stop=%s", async (stop) => {
    const abort = new AbortController();
    ctx.fetch = async () => {
      if (stop) abort.abort();
      throw new Error("Unavailable");
    };
    expect(await run(recovery(), { signal: abort.signal })).toBeUndefined();
    expect(effects).toBe(0);
    expect(await entries()).toEqual([]);
  });

  test("the pre-effect pending GET has a 30 second deadline even for Bash", async () => {
    jest.useFakeTimers();
    const ready = Promise.withResolvers<void>();
    ctx.fetch = async (_path, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        ready.resolve();
      });
    try {
      const pendingRun = run(recovery(), { call: { ...call, name: "local_bash" } });
      await ready.promise;
      jest.advanceTimersByTime(30_001);
      expect(await pendingRun).toBeUndefined();
      expect(await entries()).toEqual([]);
      expect(effects).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test("a disconnected notice cannot discard the stored unknown outcome", async () => {
    const abort = new AbortController();
    expect(
      await run(recovery(), {
        signal: abort.signal,
        execute: async (beforeEffect) => {
          await beforeEffect(signal());
          abort.abort();
          throw abort.signal.reason;
        },
        notice: async () => {
          throw new Error("Editor closed");
        },
      }),
    ).toMatchObject({ result: { status: "failed", error: LOCAL_CALL_UNKNOWN } });
    expect(JSON.parse(await fs.readFile(await entry(), "utf8"))).toMatchObject({ state: "result", result: { error: LOCAL_CALL_UNKNOWN } });
  });

  test("result storage and notice failures still return the actual in-memory result", async () => {
    const rename = spyOn(fs, "rename").mockRejectedValue(Object.assign(new Error("Disk full"), { code: "ENOSPC" }));
    try {
      expect(
        await run(recovery(), {
          notice: async () => {
            throw new Error("Editor closed");
          },
        }),
      ).toEqual({ result, tracked: true });
    } finally {
      rename.mockRestore();
    }
  });

  test("delivery cleans a result staging file left by a killed process", async () => {
    const store = recovery();
    await run(store);
    const name = (await entries())[0]!.slice(0, -5);
    await fs.writeFile(join(directory, `.${name}.orphan.tmp`), "command output");
    await store.remove(call);
    expect(await entries()).toEqual([]);
  });

  test("sweep keeps another account's inaccessible result on HTTP 404", async () => {
    const store = recovery();
    await run(store);
    clock += 150_001;
    ctx.fetch = async () => new Response(null, { status: 404 });
    await store.sweep(ctx, signal());
    expect(await entries()).toHaveLength(1);
  });

  test("old entries are removed only after Cloud proves the call is no longer pending", async () => {
    const store = recovery();
    await run(store);
    clock += 150_001;
    await store.sweep(ctx, signal());
    expect(await entries()).toHaveLength(1);
    isPending = false;
    await recovery().sweep(ctx, signal());
    expect(await entries()).toEqual([]);
  });

  test("Bash redelivery omits the deleted session output path everywhere", () => {
    const previous = {
      status: "completed",
      exitCode: 0,
      stdout: "full output: /old/output.txt",
      stderr: "",
      truncated: true,
      outputPath: "/old/output.txt",
    };
    const resent = redeliveredLocalResult("local_bash", previous);
    expect(resent).not.toHaveProperty("outputPath");
    expect(JSON.stringify(resent)).not.toContain("/old/output.txt");
    expect(resent).toMatchObject({ stderr: expect.stringContaining("no longer available") });
  });

  test("evicting a delivered in-memory receipt cannot execute an old stream snapshot again", async () => {
    const receipts: ClientCallReceipts = new Map();
    const store = recovery();
    const block = { id: "block", kind: "tool", status: "awaiting_client", name: call.name, callId: call.callId, args: {} };
    ctx.fetch = async (path, init) => {
      if (path.includes("/pending-actions/"))
        return Response.json(isPending ? [{ type: "frontend_tool", name: call.name, callId: call.callId }] : []);
      if (init?.method === "POST") {
        isPending = false;
        return Response.json({});
      }
      return new Response(
        [
          { type: "block_set", conversationId: "chat", turnId: "turn", block },
          { type: "turn_finished", conversationId: "chat", turnId: "turn", status: "completed", error: null, messages: [] },
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(""),
      );
    };
    const follow = () =>
      streamAssistantTurn({
        ctx,
        conversationId: "chat",
        turnId: "turn",
        signal: signal(),
        clientTools: {
          names: new Set([call.name]),
          receipts,
          recovery: store,
          run: async (_call, workSignal, beforeEffect) => {
            if (!(await beforeEffect?.(workSignal))) return;
            effects++;
            return result;
          },
        },
      });
    await follow();
    for (let i = 0; i <= CLIENT_CALL_RECEIPTS_MAX; i++) keepClientCallReceipt(receipts, `other-${i}`, { state: "delivered" });
    expect(receipts.has("chat:turn:call")).toBe(false);
    await follow();
    expect(effects).toBe(1);
    expect(await entries()).toEqual([]);
  });

  const child = async (phase: string) => {
    const source = join(root, "call-child.ts");
    await fs.writeFile(
      source,
      `
    import { appendFile, writeFile } from "node:fs/promises";
    import { createLocalCallRecovery } from ${JSON.stringify(new URL("./local-call-recovery.ts", import.meta.url).href)};
    Date.now = () => ${NOW};
    const [directory, phase, output, ready] = process.argv.slice(2);
    const call = ${JSON.stringify(call)};
    const signal = new AbortController().signal;
    const ctx = { fetch: async () => Response.json([{ type: "frontend_tool", name: call.name, callId: call.callId }]), readJson: r => r.json() };
    await createLocalCallRecovery({ server: "https://cloud.test" }, directory).run({ ctx, call, signal, notice: async () => {}, execute: async beforeEffect => {
      if (phase === "before") process.exit(0);
      if (!(await beforeEffect(signal))) throw new Error("Did not claim");
      await writeFile(ready, "ready");
      if (phase === "intent") process.exit(0);
      if (phase === "wait") await new Response(Bun.stdin.stream()).text();
      await appendFile(output, "X");
      if (phase === "effect") process.exit(0);
      return ${JSON.stringify(result)};
    } });
  `,
    );
    const proc = Bun.spawn({
      cmd: [process.execPath, source, directory, phase, join(root, "effect.txt"), join(root, "ready")],
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { proc, output };
  };
  for (const phase of ["before", "intent", "effect", "result"])
    test(`a process crash at ${phase} never repeats a claimed effect`, async () => {
      const { proc, output } = await child(phase);
      try {
        const [exit, , stderr] = await output;
        expect(exit, stderr).toBe(0);
        const recovered = await run();
        if (phase === "intent" || phase === "effect") {
          expect(recovered).toMatchObject({ result: { status: "failed", error: LOCAL_CALL_UNKNOWN } });
          expect(effects).toBe(0);
        } else expect(recovered).toEqual({ result, tracked: true });
        if (phase !== "before") expect(effects).toBe(0);
        expect(await fs.readFile(join(root, "effect.txt"), "utf8").catch(() => "")).toBe(["effect", "result"].includes(phase) ? "X" : "");
      } finally {
        if (proc.exitCode === null) proc.kill();
        await output;
      }
    });

  test("another process waits for a live owner, then reports unknown after 150 seconds without taking over", async () => {
    const { proc, output } = await child("wait");
    try {
      const deadline = AbortSignal.timeout(3_000);
      while (!(await Bun.file(join(root, "ready")).exists())) {
        deadline.throwIfAborted();
        await Bun.sleep(10);
      }
      expect(await run()).toBeUndefined();
      expect(effects).toBe(0);
      clock += 150_000;
      expect(await run()).toMatchObject({ result: { status: "failed", error: LOCAL_CALL_UNKNOWN } });
      expect(effects).toBe(0);
      proc.stdin.end();
      const [exit, , stderr] = await output;
      expect(exit, stderr).toBe(0);
      expect(await fs.readFile(join(root, "effect.txt"), "utf8")).toBe("X");
    } finally {
      if (proc.exitCode === null) proc.kill();
      await output;
    }
  });
}
