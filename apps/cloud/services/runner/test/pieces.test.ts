import { expect, test } from "bun:test";
import { CODE_FILE_PIECES_OPERATION, type CodeFilePieces } from "@k2b/cloud/code";
import { type RunnerBridge, RunnerLeaseLostError } from "@k2b/cloud/code/runner";
import type { RunnerEngine } from "../src/engine";
import { createRunnerPieces } from "../src/pieces";
import { Runner } from "../src/runner";
import { config, lease, source } from "./fixtures";

const id = "66666666-6666-4666-8666-666666666666";
const proof = { runId: "run-a", generation: 1, token: "opaque-run-token" };
const append = (piece: number): CodeFilePieces => ({ op: "append", id, piece, chunk: "eA==" });

test("pieces are neither calls of the run nor sent with its calls, and a refusal reaches the script", async () => {
  const run = lease({ deadlineAt: Date.now() + 5000, leaseExpiresAt: Date.now() + 5000, heartbeatMs: 1000 });
  const steps: unknown[] = [];
  const calls: unknown[] = [];
  const completed = Promise.withResolvers<unknown>();
  let refusal: unknown;
  let fetched = false;
  const bridge: RunnerBridge = {
    configure: async () => config,
    fetch: async (_, signal) => {
      if (!fetched) {
        fetched = true;
        return { runs: [run] };
      }
      if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      return { runs: [] };
    },
    bundle: async () => source,
    heartbeat: async () => ({ leaseExpiresAt: Date.now() + 5000 }),
    complete: async (request) => completed.resolve(request),
    call: async (request) => {
      calls.push(request);
      return { ok: true, data: null };
    },
    pieces: async (request) => {
      steps.push(request);
      return steps.length > 300
        ? { ok: false, error: { code: "code_file_size_limit", status: 413, message: "Too large." } }
        : { ok: true, data: null };
    },
  };
  let send: (operation: string, input: CodeFilePieces) => Promise<unknown>;
  const engine: RunnerEngine = {
    load: async (_lease, _source, _config, call) => {
      send = call;
    },
    run: async () => {
      // More pieces than a run may have calls.
      for (let piece = 0; piece < 300; piece++) await send(CODE_FILE_PIECES_OPERATION, append(piece));
      refusal = await send(CODE_FILE_PIECES_OPERATION, append(300)).catch((error: unknown) => error);
      return "succeeded";
    },
    kill: async () => {},
    close: async () => {},
  };
  const runner = new Runner(bridge, engine);
  const running = runner.start();
  try {
    expect(await completed.promise).toMatchObject({ outcome: "succeeded" });
    expect(calls).toEqual([]);
    expect(steps).toHaveLength(301);
    expect(steps[0]).toEqual({ proof: { runId: run.runId, generation: run.generation, token: run.token }, step: append(0) });
    expect(refusal).toMatchObject({ code: "code_file_size_limit", status: 413, displayMessage: "Too large." });
  } finally {
    runner.stop();
    await running;
  }
});

test("giving up a file answers at once and is repeated until Core has heard it", async () => {
  let attempts = 0;
  const heard = Promise.withResolvers<void>();
  const pieces = createRunnerPieces(
    {
      pieces: async () => {
        if (++attempts < 3) throw new Error("connection lost");
        heard.resolve();
        return { ok: true, data: null };
      },
    },
    proof,
    new AbortController().signal,
    1,
  );
  expect(await pieces({ op: "abort", id })).toBeNull();
  await heard.promise;
  expect(attempts).toBe(3);
});

test("a lost attempt and a broken connection end the step, and a malformed step never leaves the runner", async () => {
  let attempts = 0;
  let error: Error = new RunnerLeaseLostError();
  const pieces = createRunnerPieces(
    {
      pieces: async () => {
        attempts++;
        throw error;
      },
    },
    proof,
    new AbortController().signal,
    1,
  );
  await expect(pieces({ ...append(0) })).rejects.toBeInstanceOf(RunnerLeaseLostError);
  await pieces({ op: "abort", id });
  await Bun.sleep(20);
  expect(attempts).toBe(2);
  error = new Error("connection lost");
  // A piece is never sent again: after a lost answer nobody knows whether it was stored.
  await expect(pieces({ ...append(0) })).rejects.toThrow("connection lost");
  await expect(pieces({ op: "append", id, piece: 0, chunk: "x".repeat(100_000) })).rejects.toMatchObject({ code: "code_invalid_call" });
  expect(attempts).toBe(3);
});
