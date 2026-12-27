import { CODE_FILE_PIECES_OPERATION, CODE_REQUEST_LIMITS, type CodeFilePieces, CodeFilePiecesSchema } from "@k2b/cloud/code";
import {
  type RunnerBridge,
  RunnerCallError,
  type RunnerCallResponse,
  type RunnerFilePiecesRequest,
  type RunnerJsonValue,
  RunnerLeaseLostError,
} from "@k2b/cloud/code/runner";
import { z } from "zod";

const StreamSchema = z.object({ op: z.literal("stream"), id: z.uuid(), piece: z.number().int().nonnegative().safe() }).strict();
/** Cuts a part of one file into the pieces that Core stores, and answers with the number of the next piece. */
export async function streamPieces(
  input: RunnerJsonValue,
  body: ReadableStream<Uint8Array>,
  call: (operation: string, input: RunnerJsonValue) => Promise<RunnerJsonValue>,
): Promise<RunnerJsonValue> {
  const step = StreamSchema.safeParse(input);
  if (!step.success) throw new RunnerCallError("code_invalid_call");
  const piece = Buffer.alloc(CODE_REQUEST_LIMITS.fileChunkBytes);
  let used = 0;
  let pieces = step.data.piece;
  const send = async () => {
    const chunk = piece.toString("base64", 0, used);
    await call(CODE_FILE_PIECES_OPERATION, { op: "append", id: step.data.id, piece: pieces, chunk });
    pieces++;
    used = 0;
  };
  for await (const bytes of body) {
    for (let offset = 0; offset < bytes.byteLength; ) {
      const size = Math.min(piece.byteLength - used, bytes.byteLength - offset);
      piece.set(bytes.subarray(offset, offset + size), used);
      used += size;
      offset += size;
      if (used === piece.byteLength) await send();
    }
  }
  if (used > 0) await send();
  return { pieces };
}

/** Files that a script writes in pieces. They pass beside its calls: neither counted as calls nor recorded with them. */
export function createRunnerPieces(
  bridge: Pick<RunnerBridge, "pieces">,
  proof: RunnerFilePiecesRequest["proof"],
  signal: AbortSignal,
  retryMs: number,
) {
  const send = (step: CodeFilePieces): Promise<RunnerCallResponse> => {
    if (!bridge.pieces) throw new Error("runner_file_transport_missing");
    return bridge.pieces({ proof, step }, signal);
  };
  /** The script moves on at once. After a broken connection the file is still given up as soon as Core answers again. */
  const abort = async (step: CodeFilePieces) => {
    while (!signal.aborted) {
      try {
        await send(step);
        return;
      } catch (error) {
        // Core removes the files of an ended attempt itself.
        if (error instanceof RunnerLeaseLostError) return;
        await new Promise((resolve) => setTimeout(resolve, retryMs));
      }
    }
  };
  return async (input: RunnerJsonValue): Promise<RunnerJsonValue> => {
    const step = CodeFilePiecesSchema.safeParse(input);
    if (!step.success) throw new RunnerCallError("code_invalid_call");
    if (step.data.op === "abort") {
      void abort(step.data);
      return null;
    }
    const result = await send(step.data);
    if (!result.ok) throw new RunnerCallError(result.error.code, result.error.origin, result.error.status, result.error.message);
    return result.data;
  };
}
