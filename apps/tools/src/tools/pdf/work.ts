import type { PdfFile, PdfInfo, PdfResult } from "@k2b/stdlib/pdf";
import { workerSource } from "./bundle" with { type: "macro" };
import type { Plan } from "./compose";

/** The page's side of the PDF worker. */

export type Request = { type: "inspect"; bytes: Uint8Array<ArrayBuffer> } | { type: "compose"; bytes: Uint8Array<ArrayBuffer>; plan: Plan };

export type Reply =
  | { type: "inspected"; result: PdfResult<PdfInfo> }
  | { type: "step"; done: number; total: number }
  | { type: "composed"; result: PdfResult<PdfFile> }
  | { type: "failed" };

export type Done = Extract<Reply, { type: "inspected" | "composed" }>;

const source = workerSource();

/**
 * Runs one job in a worker of its own and ends that worker with the answer, a failure or a cancel, which also ends a
 * function that hangs. So no worker and no copy of a file stays behind.
 */
export const runPdf = (request: Request, signal: AbortSignal, onStep?: (done: number, total: number) => void) =>
  new Promise<Done>((resolve, reject) => {
    signal.throwIfAborted();
    const address = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    const worker = new Worker(address, { type: "module" });
    const end = () => {
      worker.terminate();
      URL.revokeObjectURL(address);
      signal.removeEventListener("abort", cancelled);
    };
    const cancelled = () => {
      end();
      reject(signal.reason);
    };
    // the worker broke, such as out of memory
    const failed = () => {
      end();
      reject(new Error("The PDF worker failed"));
    };
    signal.addEventListener("abort", cancelled);
    worker.onerror = failed;
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.type === "step") return onStep?.(data.done, data.total);
      if (data.type === "failed") return failed();
      end();
      resolve(data);
    };
    worker.postMessage(request);
  });
