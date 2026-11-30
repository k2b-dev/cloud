import { CODE_REQUEST_LIMITS, CodeRouteResponseSchema } from "@k2b/cloud/code";
import { closeCodeFileTransport, requestCodeFile, subscribeCodeFile } from "@k2b/cloud/code/file-transport";
import { type RunnerFileRequest, RunnerFileRequestSchema } from "@k2b/cloud/code/runner";
import { z } from "zod";
import { requireCodeOutputLease } from "./output";

export const CodeFileTransferSchema = z.object({
  runId: z.uuid(),
  deadlineAt: z.number().int().positive(),
  calls: z.number().int().nonnegative(),
});
export type CodeFileTransfer = z.infer<typeof CodeFileTransferSchema>;
const HeaderSchema = z.object({ head: CodeRouteResponseSchema, calls: z.number().int().nonnegative() });
const PartSchema = RunnerFileRequestSchema.omit({ runId: true, token: true, generation: true }).strip();
type Part = z.infer<typeof PartSchema>;
type Reply = (value: unknown) => void;
const MessageSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("ready") }),
  z.object({ op: z.literal("part"), part: PartSchema }),
  z.object({ op: z.literal("pull") }),
  z.object({ op: z.literal("close") }),
]);
const ResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), part: PartSchema.optional() }),
  z.object({ ok: z.literal(false), code: z.string() }),
]);
const owners = new Map<string, { head?: z.infer<typeof HeaderSchema>; close: () => void }>();

/** The admitting replica owns one ephemeral chunk. NATS request/reply crosses replicas; replies acknowledge consumption. */
export async function openCodeFile(runId: string, deadlineAt: number, limit: number, signal?: AbortSignal) {
  const lifetime = AbortSignal.timeout(Math.max(1, deadlineAt - Date.now()));
  let pending: { part: Part; reply: Reply } | undefined;
  let waiting: Reply | undefined;
  let bytes = 0,
    seq = -1;
  let unsubscribe = () => {};
  const owner: { head?: z.infer<typeof HeaderSchema>; close: () => void } = {
    close() {
      if (owners.get(runId) !== owner) return;
      owners.delete(runId);
      const producer = pending?.reply,
        consumer = waiting;
      pending = undefined;
      waiting = undefined;
      unsubscribe();
      try {
        producer?.({ ok: false, code: "code_file_transfer_failed" });
        consumer?.({ ok: false, code: "code_file_transfer_failed" });
      } catch {
        /* Broker loss also fails the waiting request at its deadline. State is already released. */
      }
    },
  };
  const deliver = () => {
    if (!pending || !waiting) return;
    const part = pending;
    const reply = waiting;
    pending = undefined;
    waiting = undefined;
    reply({ ok: true, part: part.part });
    // EOF was already acknowledged, allowing the runner to settle before the browser closes successfully.
    if (!part.part.end) part.reply({ ok: true });
  };
  owners.set(runId, owner);
  try {
    unsubscribe = subscribeCodeFile(
      runId,
      (raw, reply) => {
        try {
          const message = MessageSchema.parse(raw);
          if (message.op === "ready") return reply({ ok: true });
          if (message.op === "close") {
            reply({ ok: true });
            owner.close();
            return;
          }
          if (message.op === "pull") {
            if (waiting) throw new Error("code_invalid_file");
            waiting = reply;
            deliver();
            return;
          }
          const part = message.part;
          if (pending || part.seq !== seq + 1) throw new Error("code_invalid_file");
          if (part.seq === 0) {
            if (!part.head || part.head.kind !== "file" || part.head.body !== "" || part.chunk !== undefined || part.end)
              throw new Error("code_invalid_file");
            owner.head = HeaderSchema.parse({ head: part.head, calls: part.calls });
            seq = 0;
            reply({ ok: true });
            return;
          }
          if (part.head || (part.chunk === undefined) === (part.end === undefined)) throw new Error("code_invalid_file");
          const size = part.chunk === undefined ? 0 : Buffer.from(part.chunk, "base64").byteLength;
          if (size > CODE_REQUEST_LIMITS.fileChunkBytes) throw new Error("code_invalid_file");
          if (bytes + size > limit) throw new Error("code_file_size_limit");
          bytes += size;
          seq = part.seq;
          pending = { part, reply };
          if (part.end) reply({ ok: true });
          deliver();
        } catch (error) {
          reply({ ok: false, code: error instanceof Error ? error.message : "code_invalid_file" });
          owner.close();
        }
      },
      lifetime,
      owner.close,
    );
    // A broker round trip makes the subscription ready before admission commits on another replica.
    const result = ResultSchema.parse(
      await requestCodeFile(runId, { op: "ready" }, signal ? AbortSignal.any([signal, lifetime]) : lifetime),
    );
    if (!result.ok) throw new Error(result.code);
  } catch (error) {
    owner.close();
    throw error;
  }
}

export async function closeCodeFile(runId: string) {
  const owner = owners.get(runId);
  if (owner) owner.close();
  else closeCodeFileTransport(runId);
}
export async function codeFileHeader(runId: string) {
  return owners.get(runId)?.head ?? null;
}

export async function receiveCodeFile(raw: RunnerFileRequest, signal: AbortSignal) {
  const part = RunnerFileRequestSchema.parse(raw);
  await requireCodeOutputLease(part);
  const lifetime = part.seq === 1 ? AbortSignal.any([signal, AbortSignal.timeout(CODE_REQUEST_LIMITS.timeoutMs)]) : signal;
  const result = ResultSchema.parse(await requestCodeFile(part.runId, { op: "part", part: PartSchema.parse(part) }, lifetime));
  if (!result.ok) throw new Error(result.code);
}

/** No polling: a pull waits for one broker reply and the producer waits for that pull's acknowledgement. */
export function codeFileBody(input: {
  file: CodeFileTransfer;
  signal: AbortSignal;
  authorize: (calls: number) => Promise<void>;
  settled: () => Promise<void>;
  finish: (status: "complete" | "cancelled" | "failed") => Promise<void>;
}) {
  const stop = new AbortController();
  const signal = AbortSignal.any([input.signal, stop.signal, AbortSignal.timeout(Math.max(1, input.file.deadlineAt - Date.now()))]);
  let done = false;
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const finish = async (status: "complete" | "cancelled" | "failed") => {
    if (done) return;
    done = true;
    signal.removeEventListener("abort", aborted);
    stop.abort();
    await closeCodeFile(input.file.runId);
    await input.finish(status);
  };
  const aborted = () => {
    if (done) return;
    controller.error(new Error("code_file_cancelled"));
    void finish("cancelled").catch(() => undefined);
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
          const result = ResultSchema.parse(await requestCodeFile(input.file.runId, { op: "pull" }, signal));
          if (!result.ok) throw new Error(result.code);
          const part = result.part;
          if (!part) throw new Error("code_invalid_file");
          await input.authorize(part.calls);
          signal.throwIfAborted();
          if (part.end) {
            await input.settled();
            await finish("complete");
            controller.close();
          } else {
            if (part.chunk === undefined) throw new Error("code_invalid_file");
            controller.enqueue(Buffer.from(part.chunk, "base64"));
          }
        } catch (error) {
          if (!done) {
            try {
              await finish(signal.aborted ? "cancelled" : "failed");
            } finally {
              controller.error(error);
            }
          }
        }
      },
      cancel: () => finish("cancelled"),
    },
    { highWaterMark: 0 },
  );
}
