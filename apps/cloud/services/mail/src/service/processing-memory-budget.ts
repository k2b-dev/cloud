import { logger } from "@k2b/cloud/services";

// Estimated working set for background MIME parsing, sanitizing and attachment extraction,
// beside the ~250–450 MiB process baseline and API traffic. #1549 measured +650 MiB
// with four hydration workers and extraction; count limits alone did not bound memory.
export const MAIL_PROCESSING_MEMORY_BUDGET_BYTES = 256 * 1024 * 1024;

export const estimateHydrationWorkingSet = ({ sourceBytes, htmlBytes }: { sourceBytes: number; htmlBytes: number }): number =>
  // 30 MiB source with little HTML: ~4.3–6.2x source after the blob-copy fixes.
  // HTML sanitizing alone: ~30–38x HTML bytes (4 MiB added 120–150 MiB RSS).
  Math.ceil(6 * sourceBytes + 40 * htmlBytes);

export const estimateExtractionWorkingSet = (inputBytes: number): number =>
  // 18 MiB CSV: +355 MiB RSS (~19.7x); anydoc builds Markdown before truncating.
  Math.ceil(20 * inputBytes);

type MemoryRoom = {
  run: <T>(params: { weightBytes: number; label: string; signal?: AbortSignal }, work: () => Promise<T>) => Promise<T>;
  state: () => { inFlightBytes: number; inFlightCount: number; waiting: number; highWaterBytes: number; largestAloneBytes: number };
  resetHighWater: () => void;
};

/** Memory that all mailboxes of this process share, in order of arrival. Work above `budgetBytes` runs alone. */
const memoryRoom = (budgetBytes: number): MemoryRoom => {
  const queue: { weightBytes: number; start: () => void }[] = [];
  let inFlightBytes = 0;
  let inFlightCount = 0;
  let highWaterBytes = 0;
  let largestAloneBytes = 0;

  const drain = (): void => {
    while (queue.length > 0) {
      const first = queue[0]!;
      if (inFlightCount > 0 && inFlightBytes + first.weightBytes > budgetBytes) return;
      queue.shift();
      inFlightBytes += first.weightBytes;
      inFlightCount += 1;
      highWaterBytes = Math.max(highWaterBytes, inFlightBytes);
      if (inFlightCount === 1) largestAloneBytes = Math.max(largestAloneBytes, first.weightBytes);
      first.start();
    }
  };

  const run: MemoryRoom["run"] = async (params, work) => {
    if (!Number.isFinite(params.weightBytes) || params.weightBytes <= 0) {
      throw new RangeError("Processing memory weight must be a positive finite byte count");
    }
    const weightBytes = Math.ceil(params.weightBytes);
    const { signal } = params;
    const cancelled = () => signal?.reason ?? Object.assign(new Error("Mail processing was cancelled"), { code: "PROCESSING_CANCELLED" });
    if (signal?.aborted) throw cancelled();
    const queuedAt = performance.now();
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        const index = queue.indexOf(waiter);
        if (index < 0) return;
        queue.splice(index, 1);
        signal?.removeEventListener("abort", abort);
        reject(cancelled());
        drain();
      };
      const waiter = {
        weightBytes,
        start: () => {
          signal?.removeEventListener("abort", abort);
          resolve();
        },
      };
      queue.push(waiter);
      signal?.addEventListener("abort", abort, { once: true });
      drain();
    });
    try {
      const waitedMs = performance.now() - queuedAt;
      if (waitedMs > 1000 || weightBytes > budgetBytes) {
        logger("mail:processing-memory").info("Mail processing memory reservation", { label: params.label, weightBytes, waitedMs });
      }
      signal?.throwIfAborted();
      return await work();
    } finally {
      inFlightBytes -= weightBytes;
      inFlightCount -= 1;
      drain();
    }
  };

  return {
    run,
    state: () => ({ inFlightBytes, inFlightCount, waiting: queue.length, highWaterBytes, largestAloneBytes }),
    resetHighWater: () => {
      highWaterBytes = inFlightBytes;
      largestAloneBytes = inFlightCount === 1 ? inFlightBytes : 0;
    },
  };
};

const processing = memoryRoom(MAIL_PROCESSING_MEMORY_BUDGET_BYTES);
export const withProcessingMemory = processing.run;
export const processingMemoryState = processing.state;
export const resetProcessingMemoryHighWater = processing.resetHighWater;

// A room of its own: a download waits for the network, and must not wait for the parser of another
// mailbox's message, nor keep that one waiting.
export const MAIL_DOWNLOAD_MEMORY_BUDGET_BYTES = 32 * 1024 * 1024;
const downloads = memoryRoom(MAIL_DOWNLOAD_MEMORY_BUDGET_BYTES);
export const withDownloadMemory = downloads.run;
export const downloadMemoryState = downloads.state;
