import { tmpdir } from "node:os";
import { appAssetPath } from "@k2b/cloud/server";
import { z } from "zod";
import { GridsDbError } from "../engine/store";
import { GRIDS_RSQL_BUDGETS } from "./platform-store";

/** Rebuild gets the same two-minute operational budget as a snapshot request. */
export const REBUILD_MS = GRIDS_RSQL_BUDGETS.exportMs;
const Output = z.discriminatedUnion("ok", [z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), code: z.string() })]);

/** SIGKILL stops even a synchronous SQLite statement; the caller retains its lease until the child exits. */
export async function rebuildTransferFile(input: string, output: string, maxBytes: number, signal: AbortSignal): Promise<void> {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(REBUILD_MS)]);
  bounded.throwIfAborted();
  const child = Bun.spawn(
    [process.execPath, "--no-env-file", appAssetPath("transfer-rebuild.worker.js"), JSON.stringify({ input, output, maxBytes })],
    { stdin: "ignore", stdout: "pipe", stderr: "ignore", env: { TMPDIR: tmpdir() } },
  );
  const stop = () => child.kill("SIGKILL");
  bounded.addEventListener("abort", stop, { once: true });
  if (bounded.aborted) stop();
  try {
    const status = await child.exited;
    bounded.throwIfAborted();
    if (status !== 0) throw new GridsDbError("Rebuild process failed.", "import");
    const result = Output.safeParse(await new Response(child.stdout).json().catch(() => undefined));
    if (!result.success) throw new GridsDbError("Invalid rebuild result.", "import");
    if (!result.data.ok) throw new GridsDbError("The imported base failed its checks.", result.data.code);
  } finally {
    bounded.removeEventListener("abort", stop);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await child.exited;
  }
}
