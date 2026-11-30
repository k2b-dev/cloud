import { sql } from "@k2b/cloud";
import { CODE_REQUEST_LIMITS, CodeRouteResponseSchema } from "@k2b/cloud/code";
import { closeCodeFileTransport, requestCodeFile, subscribeCodeFile } from "@k2b/cloud/code/file-transport";
import { type RunnerFileRequest, RunnerFileRequestSchema } from "@k2b/cloud/code/runner";
import { z } from "zod";
import { requireCodeOutputLease } from "./output";
import { codeSettings } from "./settings";

export const CodeFileTransferSchema = z.object({
  runId: z.uuid(),
  deadlineAt: z.number().int().positive(),
  calls: z.number().int().nonnegative(),
  idleMs: z.number().int().positive(),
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
  z.object({ op: z.literal("offer"), timeoutMs: z.number().int().positive() }),
  z.object({ op: z.literal("settle"), outcome: z.string() }),
  z.object({ op: z.literal("settled") }),
]);
const ResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), part: PartSchema.optional() }),
  z.object({ ok: z.literal(false), code: z.string() }),
]);
const owners = new Map<string, { close: (code?: string) => void; dispose: () => void }>();

/** The first file header opens one ephemeral chunk owner. NATS replies acknowledge consumption across replicas. */
export async function openCodeFile(runId: string, deadlineAt: number, limit: number, signal?: AbortSignal) {
  const lifetime = AbortSignal.timeout(Math.max(1, deadlineAt - Date.now()));
  let pending: { part: Part; reply: Reply } | undefined;
  let waiting: Reply | undefined;
  let settlement: Reply | undefined;
  let outcome: string | undefined;
  let pulled = false;
  let offered: ReturnType<typeof setTimeout> | undefined;
  let closed: string | undefined;
  let bytes = 0,
    seq = -1;
  let unsubscribe = () => {};
  const dispose = () => {
    owner.close();
    owners.delete(runId);
    unsubscribe();
  };
  const owner = {
    dispose,
    close(code = "code_file_transfer_failed") {
      if (owners.get(runId) !== owner) return;
      closed ??= code;
      clearTimeout(offered);
      const producer = pending?.reply,
        consumer = waiting;
      pending = undefined;
      waiting = undefined;
      try {
        producer?.({ ok: false, code: closed });
        consumer?.({ ok: false, code: closed });
        settlement?.({ ok: false, code: closed });
        settlement = undefined;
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
    part.reply({ ok: true });
  };
  owners.set(runId, owner);
  try {
    unsubscribe = subscribeCodeFile(
      runId,
      (raw, reply) => {
        try {
          const message = MessageSchema.parse(raw);
          if (message.op === "ready") return reply({ ok: true });
          if (message.op === "settle") {
            outcome = message.outcome;
            settlement?.(outcome === "succeeded" ? { ok: true } : { ok: false, code: closed ?? "code_file_transfer_failed" });
            settlement = undefined;
            if (outcome !== "succeeded") owner.close();
            return reply({ ok: true });
          }
          if (message.op === "close") {
            reply({ ok: true });
            dispose();
            return;
          }
          if (closed) return reply({ ok: false, code: closed });
          if (message.op === "settled") {
            if (outcome) return reply(outcome === "succeeded" ? { ok: true } : { ok: false, code: "code_file_transfer_failed" });
            if (settlement) throw new Error("code_invalid_file");
            settlement = reply;
            return;
          }
          if (message.op === "offer") {
            clearTimeout(offered);
            if (!pulled)
              offered = setTimeout(() => {
                // Commit cancellation before releasing the producer; its failure report must not win that race.
                closed = "code_download_expired";
                void import("./requests")
                  .then(({ finishCodeRequest }) => finishCodeRequest(runId, "cancelled", "code_download_expired"))
                  .catch(() => console.error("code_download_cleanup_failed", { runId }))
                  .finally(() => owner.close("code_download_expired"));
              }, message.timeoutMs);
            return reply({ ok: true });
          }
          if (message.op === "pull") {
            if (waiting) throw new Error("code_invalid_file");
            pulled = true;
            clearTimeout(offered);
            waiting = reply;
            deliver();
            return;
          }
          const part = message.part;
          if (pending || part.seq !== seq + 1) throw new Error("code_invalid_file");
          if (part.seq === 0) {
            if (!part.head || part.head.kind !== "file" || part.head.body !== "" || part.chunk !== undefined || part.end)
              throw new Error("code_invalid_file");
            HeaderSchema.parse({ head: part.head, calls: part.calls });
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
          deliver();
        } catch (error) {
          const code = error instanceof Error ? error.message : "code_invalid_file";
          reply({ ok: false, code });
          owner.close(code);
        }
      },
      lifetime,
      dispose,
    );
    // The first file header opens this subscription outside admission; a round trip establishes readiness.
    const result = ResultSchema.parse(
      await requestCodeFile(runId, { op: "ready" }, signal ? AbortSignal.any([signal, lifetime]) : lifetime),
    );
    if (!result.ok) throw new Error(result.code);
  } catch (error) {
    dispose();
    throw error;
  }
}

export async function closeCodeFile(runId: string) {
  const owner = owners.get(runId);
  if (owner) owner.dispose();
  else closeCodeFileTransport(runId);
}
export async function receiveCodeFile(raw: RunnerFileRequest, signal: AbortSignal) {
  const part = RunnerFileRequestSchema.parse(raw);
  const { state } = await requireCodeOutputLease(part);
  if (part.seq === 0) {
    const head = HeaderSchema.parse({ head: part.head, calls: part.calls }).head;
    if (head.kind !== "file") throw new Error("code_invalid_file");
    if (!owners.has(part.runId)) await openCodeFile(part.runId, state.deadlineAt, await codeSettings.get("core.code.file_bytes"), signal);
    const file = {
      runId: part.runId,
      deadlineAt: state.deadlineAt,
      calls: part.calls,
      idleMs: await codeSettings.get("core.code.runner_transport_ms"),
    };
    const result = ResultSchema.parse(await requestCodeFile(part.runId, { op: "part", part: PartSchema.parse(part) }, signal));
    if (!result.ok) throw new Error(result.code);
    const [run] = await sql<
      { id: string }[]
    >`UPDATE code.runs SET output=${JSON.stringify({ head, file })}::text::jsonb WHERE id=${part.runId}::uuid AND state='running' AND generation=${part.generation} RETURNING id`;
    if (!run) {
      await closeCodeFile(part.runId);
      throw new Error("code_file_cancelled");
    }
    return;
  }
  const result = ResultSchema.parse(await requestCodeFile(part.runId, { op: "part", part: PartSchema.parse(part) }, signal));
  if (!result.ok) throw new Error(result.code);
}

export async function offerCodeFile(file: CodeFileTransfer, timeoutMs: number) {
  const result = ResultSchema.parse(await requestCodeFile(file.runId, { op: "offer", timeoutMs }, AbortSignal.timeout(file.idleMs)));
  if (!result.ok) throw new Error(result.code);
}
export async function settleCodeFile(runId: string, outcome: string) {
  const result = ResultSchema.parse(
    await requestCodeFile(runId, { op: "settle", outcome }, AbortSignal.timeout(CODE_REQUEST_LIMITS.timeoutMs)),
  );
  if (!result.ok) throw new Error(result.code);
}
export async function awaitCodeFileSettlement(runId: string, signal: AbortSignal) {
  const result = ResultSchema.parse(await requestCodeFile(runId, { op: "settled" }, signal));
  if (!result.ok) throw new Error(result.code);
}

/** No polling: a pull waits for one broker reply and the producer waits for that pull's acknowledgement. */
export function codeFileBody(input: {
  file: CodeFileTransfer;
  signal: AbortSignal;
  authorize: (calls: number) => Promise<void>;
  settled: () => Promise<void>;
  finish: (status: "complete" | "cancelled" | "failed", code?: string) => Promise<void>;
}) {
  const stop = new AbortController();
  const signal = AbortSignal.any([input.signal, stop.signal, AbortSignal.timeout(Math.max(1, input.file.deadlineAt - Date.now()))]);
  let done = false;
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const finish = async (status: "complete" | "cancelled" | "failed", code?: string) => {
    if (done) return;
    done = true;
    signal.removeEventListener("abort", aborted);
    stop.abort();
    try {
      await input.finish(status, code);
    } finally {
      await closeCodeFile(input.file.runId);
    }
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
          const idle = AbortSignal.any([signal, AbortSignal.timeout(input.file.idleMs)]);
          const result = ResultSchema.parse(await requestCodeFile(input.file.runId, { op: "pull" }, idle));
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
              const code = error instanceof Error ? error.message : undefined;
              await finish(signal.aborted || code === "code_download_expired" ? "cancelled" : "failed", code);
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
