import { type CodeFilePieces, CodeFilePiecesSchema } from "@k2b/cloud/code";
import {
  type RunnerBridge,
  RunnerCallError,
  type RunnerCallResponse,
  type RunnerFilePiecesRequest,
  type RunnerJsonValue,
  RunnerLeaseLostError,
} from "@k2b/cloud/code/runner";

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
