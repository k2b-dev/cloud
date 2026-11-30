import { redis } from "@k2b/cloud";
import { CODE_REQUEST_LIMITS, CodeRouteResponseSchema } from "@k2b/cloud/code";
import { type RunnerFileRequest, RunnerFileRequestSchema, RunnerLeaseLostError } from "@k2b/cloud/code/runner";
import { z } from "zod";
import { requireCodeOutputLease } from "./output";

const key = (id: string) => `core:code-file:${id}`;
export const CodeFileTransferSchema = z.object({
  runId: z.uuid(),
  deadlineAt: z.number().int().positive(),
  calls: z.number().int().nonnegative(),
});
export type CodeFileTransfer = z.infer<typeof CodeFileTransferSchema>;
const HeaderSchema = z.object({ head: CodeRouteResponseSchema, calls: z.number().int().nonnegative() });
const PartSchema = z.object({
  seq: z.number().int().positive(),
  calls: z.number().int().nonnegative(),
  chunk: z.string().optional(),
  end: z.literal(true).optional(),
});

/** A single transient slot per admitted request, shared across Core replicas. No file is retained. */
export async function openCodeFile(runId: string, deadlineAt: number, limit: number) {
  await redis.send("HSET", [key(runId), "deadline", String(deadlineAt), "limit", String(limit), "bytes", "0", "seq", "0", "ack", "0"]);
  await redis.send("PEXPIREAT", [key(runId), String(deadlineAt)]);
}
export async function closeCodeFile(runId: string) {
  await redis.del(key(runId));
}
export async function codeFileHeader(runId: string) {
  const raw = await redis.send("HGET", [key(runId), "head"]);
  return typeof raw === "string" ? HeaderSchema.parse(JSON.parse(raw)) : null;
}

/** Abortable polling never blocks the shared Redis connection or holds an unbounded waiter queue. */
export async function filePause(signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, 10);
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });
  signal.throwIfAborted();
}

export async function receiveCodeFile(raw: RunnerFileRequest, signal: AbortSignal) {
  const part = RunnerFileRequestSchema.parse(raw);
  await requireCodeOutputLease(part);
  if (part.seq === 0) {
    if (!part.head || part.head.kind !== "file" || part.head.body !== "" || part.chunk !== undefined || part.end)
      throw new Error("code_invalid_file");
    const accepted = await redis.send("EVAL", [
      `if redis.call('EXISTS',KEYS[1])==0 or redis.call('HEXISTS',KEYS[1],'head')==1 then return 0 end
       redis.call('HSET',KEYS[1],'head',ARGV[1]); return 1`,
      "1",
      key(part.runId),
      JSON.stringify({ head: part.head, calls: part.calls }),
    ]);
    if (accepted !== 1) throw new RunnerLeaseLostError();
    return;
  }
  if (part.head || (part.chunk === undefined) === (part.end === undefined)) throw new Error("code_invalid_file");
  const size = part.chunk === undefined ? 0 : Buffer.from(part.chunk, "base64").byteLength;
  if (size > CODE_REQUEST_LIMITS.fileChunkBytes) throw new Error("code_invalid_file");
  const accepted = await redis.send("EVAL", [
    `if redis.call('EXISTS',KEYS[1])==0 then return 0 end
     local seq=tonumber(redis.call('HGET',KEYS[1],'seq'))
     if seq+1~=tonumber(ARGV[1]) or redis.call('HEXISTS',KEYS[1],'slot')==1 then return 0 end
     local size=tonumber(redis.call('HGET',KEYS[1],'bytes'))+tonumber(ARGV[2])
     if size>tonumber(redis.call('HGET',KEYS[1],'limit')) then return -1 end
     redis.call('HSET',KEYS[1],'seq',ARGV[1],'bytes',size,'slot',ARGV[3]); return 1`,
    "1",
    key(part.runId),
    String(part.seq),
    String(size),
    JSON.stringify({ seq: part.seq, calls: part.calls, chunk: part.chunk, end: part.end }),
  ]);
  if (accepted === -1) throw new Error("code_file_size_limit");
  if (accepted !== 1) throw new RunnerLeaseLostError();
  // EOF does not wait: Runner must settle the run before the consumer closes its HTTP response.
  if (part.end) return;
  const waiting = Date.now();
  while (!signal.aborted) {
    const ack = await redis.send("HGET", [key(part.runId), "ack"]);
    if (ack === null) throw new RunnerLeaseLostError();
    if (Number(ack) >= part.seq) return;
    if (part.seq === 1 && Date.now() - waiting >= CODE_REQUEST_LIMITS.timeoutMs) throw new Error("code_download_expired");
    await filePause(signal);
  }
  signal.throwIfAborted();
}

/** Pull/ack bounds buffering to one 64-KiB slot. New SDK reads are authorized before the next bytes leave. */
export function codeFileBody(input: {
  file: CodeFileTransfer;
  signal: AbortSignal;
  authorize: (calls: number) => Promise<void>;
  settled: () => Promise<void>;
  finish: (cancelled: boolean) => Promise<void>;
}) {
  const stop = new AbortController();
  const signal = AbortSignal.any([input.signal, stop.signal, AbortSignal.timeout(Math.max(1, input.file.deadlineAt - Date.now()))]);
  let done = false;
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const finish = async (cancelled: boolean) => {
    if (done) return;
    done = true;
    signal.removeEventListener("abort", aborted);
    stop.abort();
    await closeCodeFile(input.file.runId);
    await input.finish(cancelled);
  };
  const aborted = () => {
    if (done) return;
    controller.error(new Error("code_file_cancelled"));
    void finish(true).catch(() => undefined);
  };
  return new ReadableStream<Uint8Array>(
    {
      start(value) {
        controller = value;
        signal.addEventListener("abort", aborted, { once: true });
        if (signal.aborted) aborted();
      },
      async pull(controller) {
        try {
          while (!done) {
            signal.throwIfAborted();
            const values = await redis.send("HMGET", [key(input.file.runId), "slot", "deadline"]);
            if (!Array.isArray(values) || !values[1]) throw new Error("code_file_transfer_failed");
            const raw = values[0];
            if (typeof raw !== "string") {
              await filePause(signal);
              continue;
            }
            const part = PartSchema.parse(JSON.parse(raw));
            await input.authorize(part.calls);
            signal.throwIfAborted();
            if (part.end) {
              await input.settled();
              await finish(false);
              controller.close();
              return;
            }
            if (part.chunk === undefined) throw new Error("code_invalid_file");
            controller.enqueue(Buffer.from(part.chunk, "base64"));
            await redis.send("HDEL", [key(input.file.runId), "slot"]);
            await redis.send("HSET", [key(input.file.runId), "ack", String(part.seq)]);
            return;
          }
        } catch (error) {
          if (!done) {
            try {
              await finish(true);
            } finally {
              controller.error(error);
            }
          }
        }
      },
      cancel: () => finish(true),
    },
    { highWaterMark: 0 },
  );
}
