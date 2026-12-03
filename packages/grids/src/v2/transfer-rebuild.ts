import { appAssetPath } from "@k2b/cloud/server";
import { z } from "zod";
import { GridsDbError } from "../engine/store";
import { GRIDS_RSQL_BUDGETS } from "./platform-store";

/** Rebuild gets the same two-minute operational budget as a snapshot request. */
export const REBUILD_MS = GRIDS_RSQL_BUDGETS.exportMs;
const Output = z.discriminatedUnion("ok", [z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), code: z.string() })]);

/** The worker reads and writes caller-owned files. Termination interrupts synchronous SQLite work. */
export async function rebuildTransferFile(input: string, output: string, maxBytes: number, signal: AbortSignal): Promise<void> {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(REBUILD_MS)]);
  bounded.throwIfAborted();
  const worker = new Worker(appAssetPath("transfer-rebuild.worker.js"));
  try {
    return await new Promise<void>((resolve, reject) => {
      const stop = () => {
        bounded.removeEventListener("abort", stop);
        reject(bounded.reason);
      };
      bounded.addEventListener("abort", stop, { once: true });
      const done = () => bounded.removeEventListener("abort", stop);
      worker.onmessage = (event: MessageEvent<unknown>) => {
        done();
        const output = Output.safeParse(event.data);
        if (!output.success) reject(new GridsDbError("Invalid rebuild result.", "import"));
        else if (!output.data.ok) reject(new GridsDbError("The imported base failed its checks.", output.data.code));
        else resolve();
      };
      worker.onerror = (event) => {
        done();
        reject(new GridsDbError(event.message, "import"));
      };
      try {
        worker.postMessage({ input, output, maxBytes });
      } catch (error) {
        done();
        reject(error);
      }
      if (bounded.aborted) {
        done();
        stop();
      }
    });
  } finally {
    await worker.terminate();
  }
}
