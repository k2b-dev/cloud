import type { PdfInfo, PdfResult } from "@k2b/stdlib/pdf";
import { workerSource } from "./bundle" with { type: "macro" };
import type { Composed } from "./compose";
import type { Plan } from "./document";

/** The page's side of the PDF worker: one job at a time, and a cancel that also ends a hanging function. */

export type Request =
  | { type: "inspect"; bytes: Uint8Array<ArrayBuffer> }
  | { type: "compose"; files: Uint8Array<ArrayBuffer>[]; plan: Plan };

export type Reply =
  | { type: "inspected"; result: PdfResult<PdfInfo> }
  | { type: "step"; done: number; total: number }
  | { type: "composed"; result: Composed }
  | { type: "failed" };

export type Done = Extract<Reply, { type: "inspected" | "composed" }>;

const source = workerSource();

export const createPdfWorker = () => {
  let worker: Worker | undefined;
  let address: string | undefined;
  const end = () => {
    worker?.terminate();
    worker = undefined;
    if (address) URL.revokeObjectURL(address);
    address = undefined;
  };
  const start = () => {
    address = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    return new Worker(address, { type: "module" });
  };
  let queue: Promise<unknown> = Promise.resolve();
  const send = (request: Request, signal: AbortSignal, onStep?: (done: number, total: number) => void) =>
    new Promise<Done>((resolve, reject) => {
      signal.throwIfAborted();
      worker ??= start();
      const current = worker;
      const stop = () => {
        end();
        reject(signal.reason);
      };
      const finish = () => {
        signal.removeEventListener("abort", stop);
        current.onmessage = current.onerror = null;
      };
      // a worker that broke, such as out of memory, is replaced by the next job
      const broken = () => {
        finish();
        end();
        reject(new Error("The PDF worker failed"));
      };
      signal.addEventListener("abort", stop, { once: true });
      current.onerror = broken;
      current.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (data.type === "step") return onStep?.(data.done, data.total);
        if (data.type === "failed") return broken();
        finish();
        resolve(data);
      };
      current.postMessage(request);
    });
  return {
    run: (request: Request, signal: AbortSignal, onStep?: (done: number, total: number) => void): Promise<Done> => {
      const next = queue.then(() => send(request, signal, onStep));
      queue = next.catch(() => {});
      return next;
    },
    dispose: end,
  };
};

export type PdfWorker = ReturnType<typeof createPdfWorker>;
