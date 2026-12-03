import { appAssetPath } from "@k2b/cloud/server";
import { z } from "zod";
import { GridsDbError } from "../engine/store";
import { GRIDS_RSQL_BUDGETS } from "./platform-store";

/** Rebuild gets the same two-minute operational budget as a snapshot request. */
export const REBUILD_MS = GRIDS_RSQL_BUDGETS.exportMs;
const Output = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), file: z.instanceof(Uint8Array) }),
  z.object({ ok: z.literal(false), code: z.string() }),
]);

/** Transfers both buffers, rather than copying them. Termination also interrupts synchronous SQLite work. */
export async function rebuildTransferFile(file: Uint8Array, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(REBUILD_MS)]);
  bounded.throwIfAborted();
  if (!(file.buffer instanceof ArrayBuffer)) throw new GridsDbError("The upload needs a transferable buffer.", "import");
  const buffer = file.buffer;
  const worker = new Worker(appAssetPath("transfer-rebuild.worker.js"));
  try {
    return await new Promise<Uint8Array>((resolve, reject) => {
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
        else resolve(output.data.file);
      };
      worker.onerror = (event) => {
        done();
        reject(new GridsDbError(event.message, "import"));
      };
      try {
        worker.postMessage({ file, maxBytes }, [buffer]);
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
