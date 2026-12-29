import { sql } from "@k2b/cloud";
import type { CodeFileOpened } from "@k2b/cloud/code";
import { type RunnerCallResponse, type RunnerFilePiecesRequest, RunnerLeaseLostError } from "@k2b/cloud/code/runner";
import { resolveLocale } from "@k2b/cloud/server";
import { coreSettings } from "@k2b/cloud/services";
import { z } from "zod";
import { requireCodeOutputLease } from "../output";
import { fenceCodeJob } from "../runner-jobs";
import { checkPiecesInput, csvDecimal } from "./capabilities";
import { filePieces, type PieceLease, type PieceRefusal } from "./pieces";
import { filePiecesMessages } from "./pieces-messages";

const digest = (credential: string) => new Bun.CryptoHasher("sha256").update(credential).digest("hex");
const leaseOf = ({ proof }: RunnerFilePiecesRequest): PieceLease =>
  "runId" in proof
    ? { owner: proof.runId, generation: proof.generation, credentialDigest: digest(proof.token) }
    : { owner: proof.jobId, generation: proof.generation, credentialDigest: digest(proof.leaseKey) };

/** The proof is checked against the live attempt when a file opens and ends; its pieces only need the same credential. */
async function liveAttempt({ proof }: RunnerFilePiecesRequest): Promise<{ deadlineAt: number; locale: string }> {
  if ("runId" in proof) {
    const { state } = await requireCodeOutputLease(proof);
    // An unattended run has no reader's language, like the other generated files of a run.
    return { deadlineAt: state.deadlineAt, locale: resolveLocale(new Headers(), await coreSettings.get<string>("app.locale")) };
  }
  const job = await fenceCodeJob(proof, sql, false);
  if (job.kind !== "chat") throw new RunnerLeaseLostError();
  const { context } = z.object({ context: z.object({ locale: z.string() }) }).parse(JSON.parse(job.input));
  return { deadlineAt: job.deadline_at.getTime(), locale: resolveLocale(new Headers(), context.locale) };
}

const refusals: Record<PieceRefusal, { code: string; status: number }> = {
  closed: { code: "code_file_pieces_closed", status: 409 },
  file_bytes: { code: "code_file_size_limit", status: 413 },
  run_bytes: { code: "code_file_limit", status: 429 },
  run_files: { code: "code_file_limit", status: 429 },
};
const texts = (locale: string | null) => filePiecesMessages.resolve([locale ?? "en"]).t;
const refuse = (reason: PieceRefusal, locale: string | null): RunnerCallResponse => ({
  ok: false,
  error: { ...refusals[reason], message: texts(locale)[reason] },
});

/** One step of a file in pieces. A refusal is an answer for the script; only a lost attempt ends the run. */
export async function receiveFilePieces(request: RunnerFilePiecesRequest): Promise<RunnerCallResponse> {
  const lease = leaseOf(request);
  const { step } = request;
  const result = async (refused: PieceRefusal | null, data: Extract<RunnerCallResponse, { ok: true }>["data"] = null) =>
    refused ? refuse(refused, await filePieces.locale(lease.owner)) : { ok: true as const, data };
  switch (step.op) {
    case "open": {
      const attempt = await liveAttempt(request);
      const messages = texts(attempt.locale);
      // The generator must not run for a file that its last call would refuse.
      const invalid = checkPiecesInput(step.capability, step.input);
      if (invalid) return { ok: false, error: { code: invalid.code, status: invalid.status, message: invalid.message ?? messages.input } };
      const opened = await filePieces.open(lease, attempt);
      if ("refused" in opened) return refuse(opened.refused, attempt.locale);
      const { source, piece, row, column, columns } = messages;
      const data: CodeFileOpened = {
        id: opened.file,
        decimal: csvDecimal(attempt.locale),
        messages: { source, piece, row, column, columns },
      };
      return { ok: true, data };
    }
    case "append":
      return result(await filePieces.append(lease, step.id, step.piece, Buffer.from(step.chunk, "base64")));
    case "finish":
      await liveAttempt(request);
      return result(await filePieces.finish(lease, step.id, step.pieces, step.bytes), { ticket: `${lease.owner}.${step.id}` });
    case "abort":
      await filePieces.abort(lease, step.id);
      return { ok: true, data: null };
  }
}

/** Runs on every Core replica. Postgres decides which attempts still live, however long their next piece takes. */
export async function sweepFilePieces() {
  const owners = await filePieces.owners();
  if (!owners.length) return;
  const rows = await sql<{ id: string; generation: number; running: boolean }[]>`
    SELECT id,generation,state='running' AS running FROM code.runs WHERE id IN ${sql(owners)}
    UNION ALL SELECT id,generation,state='running' FROM code.jobs WHERE id IN ${sql(owners)}`;
  const known = new Map(rows.map((row) => [row.id, row]));
  for (const owner of owners) {
    const attempt = known.get(owner);
    // A running attempt keeps its own files; those of an earlier attempt of the same run go.
    const ended = !attempt ? Number.MAX_SAFE_INTEGER : attempt.running ? attempt.generation - 1 : attempt.generation;
    if (ended > 0) await filePieces.end(owner, ended);
  }
}
