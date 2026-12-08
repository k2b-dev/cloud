import { tmpdir } from "node:os";
import { appAssetPath } from "@k2b/cloud/server";
import { z } from "zod";
import { GridsDbError } from "../engine/store";
import { GRIDS_RSQL_BUDGETS } from "./platform-store";

/** Rebuild gets the same two-minute operational budget as a snapshot request. */
export const REBUILD_MS = GRIDS_RSQL_BUDGETS.exportMs;
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const Output = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), tables: count, records: count, searchRecords: count }),
  z.object({
    ok: z.literal(false),
    code: z.string(),
    details: z.object({ record: z.string(), field: z.string(), list: z.string(), records: count, tables: count }).optional(),
  }),
]);

export class TransferRebuildError extends GridsDbError {
  constructor(
    code: "rebuild_timeout" | "rebuild_killed",
    readonly diagnostics: { exitCode: number | null; signalCode: Bun.Subprocess["signalCode"]; stderr: string },
  ) {
    super(code === "rebuild_timeout" ? "Rebuild exceeded its time budget." : "Rebuild process failed.", code);
  }
}

/** Drain while the child runs, retaining only the last 4 KiB even for a noisy crash. */
async function stderrTail(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const tail = new Uint8Array(4096);
  let filled = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return new TextDecoder().decode(tail.subarray(0, filled));
      if (value.byteLength >= tail.byteLength) {
        tail.set(value.subarray(-tail.byteLength));
        filled = tail.byteLength;
      } else {
        const kept = Math.min(filled, tail.byteLength - value.byteLength);
        tail.copyWithin(0, filled - kept, filled);
        tail.set(value, kept);
        filled = kept + value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** SIGKILL stops even a synchronous SQLite statement; the caller retains its lease until the child exits. */
export async function rebuildTransferFile(
  input: string,
  output: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ tables: number; records: number; searchRecords: number }> {
  const deadline = AbortSignal.timeout(REBUILD_MS);
  const bounded = AbortSignal.any([signal, deadline]);
  bounded.throwIfAborted();
  const child = Bun.spawn(
    [process.execPath, "--no-env-file", appAssetPath("transfer-rebuild.worker.js"), JSON.stringify({ input, output, maxBytes })],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { TMPDIR: tmpdir() } },
  );
  const stderr = stderrTail(child.stderr).catch(() => "[stderr unavailable]");
  const stop = () => child.kill("SIGKILL");
  bounded.addEventListener("abort", stop, { once: true });
  if (bounded.aborted) stop();
  try {
    const status = await child.exited;
    const diagnostics = { exitCode: child.exitCode, signalCode: child.signalCode, stderr: await stderr };
    signal.throwIfAborted();
    if (deadline.aborted) throw new TransferRebuildError("rebuild_timeout", diagnostics);
    if (status !== 0) throw new TransferRebuildError("rebuild_killed", diagnostics);
    const result = Output.safeParse(await new Response(child.stdout).json().catch(() => undefined));
    if (!result.success) throw new TransferRebuildError("rebuild_killed", diagnostics);
    if (!result.data.ok) throw new GridsDbError("The imported base failed its checks.", result.data.code, undefined, result.data.details);
    return { tables: result.data.tables, records: result.data.records, searchRecords: result.data.searchRecords };
  } finally {
    bounded.removeEventListener("abort", stop);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await child.exited;
    await stderr;
  }
}
