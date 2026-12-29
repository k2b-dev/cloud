import { z } from "zod";
import { CodeInternetOriginSchema } from "../contracts/code-internet";
import { ChatRunReplySchema } from "./chat-run";
import { CodeCheckResultSchema } from "./checker-contract";
import { CodeFilePiecesSchema } from "./file-pieces";
import { CodeOutputBatchSchema } from "./output";
import { CodeRouteResponseSchema } from "./request-contract";
import { CODE_REQUEST_LIMITS } from "./request-limits";
import { CodeTestResultSchema } from "./test-contract";

/** Private Core routes. Execution/enrollment require a fresh cloud-app+jwt proof.
 * Output alone uses the Core-issued lease token and shared live lease cache.
 */
export const RUNNER_PATHS = {
  config: "/_internal/code/runner/config",
  fetch: "/_internal/code/runner/fetch",
  bundle: "/_internal/code/runner/bundle",
  heartbeat: "/_internal/code/runner/heartbeat",
  complete: "/_internal/code/runner/complete",
  call: "/_internal/code/runner/call",
  output: "/_internal/code/runner/output",
  file: "/_internal/code/runner/file",
  pieces: "/_internal/code/runner/pieces",
  jobInput: "/_internal/code/runner/job-input",
  jobCall: "/_internal/code/runner/job-call",
} as const;

/** JSON-only values cross the sandbox boundary; streams and object capabilities never do. */
export type RunnerJsonValue = z.infer<ReturnType<typeof z.json>>;

const positive = z.number().int().positive().safe();
const id = z.string().min(1).max(256);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
/** Core supplies administrator settings, never runner environment variables. Sizes are UTF-8 bytes. */
export const RunnerConfigSchema = z
  .object({
    slots: positive,
    pollMs: positive.max(240_000),
    retryMs: positive,
    transportMs: positive,
    bundleBytes: positive,
    cacheBytes: positive,
    bridgeBytes: positive,
    bridgeConcurrency: positive,
    processMemoryBytes: positive,
  })
  .strict();
/** Per-replica admission and transport budgets supplied by Core before polling begins. */
export type RunnerConfig = z.infer<typeof RunnerConfigSchema>;

/** One attempt, fenced by Core's generation. The opaque token binds code, version, mandate revision and bundle hash. */
export const RunnerLeaseSchema = z
  .object({
    kind: z.literal("request").optional(),
    runId: id,
    codeId: id,
    versionId: id,
    organizationId: id,
    trustTier: id,
    entrypoint: id,
    generation: positive,
    mandateRevision: positive,
    bundleHash: hash,
    token: z.string().min(1).max(4096),
    deadlineAt: positive,
    leaseExpiresAt: positive,
    heartbeatMs: positive,
    /** Pinned retained output budget; transient chat/test jobs have no production output. */
    outputBytes: positive.optional(),
    input: z.json(),
  })
  .strict();
/** Absolute times use Unix milliseconds; neither a heartbeat nor a retry resets deadlineAt. */
export type RunnerLease = z.infer<typeof RunnerLeaseSchema>;

/** Random per-process instanceId is telemetry, not persistent ownership or instance configuration. */
export const RunnerFetchRequestSchema = z.object({ instanceId: z.uuid(), freeSlots: positive }).strict();
/** Core must atomically grant at most freeSlots leases; only Core owns the queue and generation increments. */
export type RunnerFetchRequest = z.infer<typeof RunnerFetchRequestSchema>;
/** Check/test/simulate leases have no bridge token. leaseKey authorizes only this job generation. */
export const RunnerJobProofSchema = z
  .object({ jobId: z.uuid(), generation: positive, leaseKey: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();
export type RunnerJobProof = z.infer<typeof RunnerJobProofSchema>;
/** Authoring lease shares the runner slot budget; input is fetched separately through the signed job route. */
export const RunnerJobLeaseSchema = RunnerJobProofSchema.extend({
  kind: z.enum(["check", "test", "simulate", "chat"]),
  deadlineAt: positive,
  leaseExpiresAt: positive,
  heartbeatMs: positive,
  inputBytes: positive,
  outputBytes: positive,
}).strict();
/** Payload-free authoring allocation; all times are absolute Unix milliseconds. */
export type RunnerJobLease = z.infer<typeof RunnerJobLeaseSchema>;
/** Stable bounded checker or fake-executor JSON; jobs never report production call results. */
export const RunnerJobResultSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("chat"),
      outcome: z.enum(["succeeded", "failed", "wall_clock_limit", "memory_limit", "stalled", "lease_lost"]),
    })
    .strict(),
  z.object({ kind: z.literal("check"), result: CodeCheckResultSchema }).strict(),
  z.object({ kind: z.enum(["test", "simulate"]), result: CodeTestResultSchema }).strict(),
  z
    .object({
      kind: z.literal("error"),
      code: z.enum(["code_job_failed", "code_job_time_limit", "code_job_output_limit", "code_job_call_limit"]),
    })
    .strict(),
]);
/** Result validated by both runner and Core before the waiting host receives it. */
export type RunnerJobResult = z.infer<typeof RunnerJobResultSchema>;
export const RunnerJobCallSchema = RunnerJobProofSchema.extend({
  id: z.uuid(),
  operation: z.string().min(1).max(256),
  input: z.json(),
}).strict();
export const RunnerJobCallReplySchema = ChatRunReplySchema;
/** Separate job proof cannot authorize a production bridge call. */
export const RunnerJobCompleteSchema = RunnerJobProofSchema.extend({ result: RunnerJobResultSchema }).strict();
/** An empty batch means the long-poll elapsed. Combined runs/jobs never exceed advertised freeSlots. */
export const RunnerFetchResponseSchema = z
  .object({ runs: z.array(RunnerLeaseSchema), jobs: z.array(RunnerJobLeaseSchema).optional() })
  .strict();
export type RunnerFetchResponse = z.infer<typeof RunnerFetchResponseSchema>;

/** All run mutations and bridge calls carry the same lease identity, alongside the app signature. */
export const RunnerLeaseProofSchema = RunnerLeaseSchema.pick({ runId: true, generation: true, token: true });
export type RunnerLeaseProof = z.infer<typeof RunnerLeaseProofSchema>;
/** Core renews only the current generation, never beyond the run's wall-clock deadline. */
export type RunnerHeartbeatRequest = RunnerLeaseProof;
export const RunnerHeartbeatResponseSchema = z.object({ leaseExpiresAt: positive }).strict();
export type RunnerHeartbeatResponse = z.infer<typeof RunnerHeartbeatResponseSchema>;
/** Fetch immutable UTF-8 ESM by hash, authorized through the current lease. The runner verifies SHA-256 before caching. */
export const RunnerBundleRequestSchema = RunnerLeaseProofSchema.extend({ bundleHash: hash }).strict();
export type RunnerBundleRequest = z.infer<typeof RunnerBundleRequestSchema>;
/** Core records these bounded, payload-free terminal outcomes; lease_lost stays owned by Core's lease reconciler. */
export const RunnerOutcomeSchema = z.enum(["succeeded", "failed", "wall_clock_limit", "memory_limit", "stalled", "lease_lost"]);
export type RunnerOutcome = z.infer<typeof RunnerOutcomeSchema>;
/** Terminal reports still carry no exception text. Sandbox console, step and error text may
 * leave only through the separate bounded output route, where Core redacts it
 * before any publication or storage; it never becomes a terminal error message.
 */
export const RunnerCompleteRequestSchema = RunnerLeaseProofSchema.extend({
  outcome: RunnerOutcomeSchema,
  response: CodeRouteResponseSchema.optional(),
}).strict();
export type RunnerCompleteRequest = z.infer<typeof RunnerCompleteRequestSchema>;
/** The only sandbox binding. The supervisor attaches identity; code cannot select a token, run or generation. */
export const RunnerCallRequestSchema = RunnerLeaseProofSchema.extend({ operation: id, input: z.json() }).strict();
export type RunnerCallRequest = z.infer<typeof RunnerCallRequestSchema>;
export const RunnerOutputRequestSchema = RunnerLeaseProofSchema.extend({ batch: CodeOutputBatchSchema }).strict();
export type RunnerOutputRequest = z.infer<typeof RunnerOutputRequestSchema>;
/** Stop-and-wait file channel: a supervisor sends at most one 64-KiB chunk before its acknowledgement. */
export const RunnerFileRequestSchema = RunnerLeaseProofSchema.extend({
  seq: z.number().int().nonnegative().safe(),
  calls: z.number().int().nonnegative().safe(),
  head: CodeRouteResponseSchema.optional(),
  chunk: z
    .string()
    .max(4 * Math.ceil(CODE_REQUEST_LIMITS.fileChunkBytes / 3))
    .regex(/^[A-Za-z0-9+/]*={0,2}$/)
    .optional(),
  end: z.literal(true).optional(),
}).strict();
export type RunnerFileRequest = z.infer<typeof RunnerFileRequestSchema>;
/** One step of a file that a script writes in pieces. The proof is the one of the run or of the chat job, never both. */
export const RunnerFilePiecesRequestSchema = z
  .object({ proof: z.union([RunnerLeaseProofSchema.strict(), RunnerJobProofSchema]), step: CodeFilePiecesSchema })
  .strict();
export type RunnerFilePiecesRequest = z.infer<typeof RunnerFilePiecesRequestSchema>;
/** Stable codes and validated metadata; Core may add its own translated refusal, never raw exception text. */
export const RunnerCallErrorSchema = z
  .object({
    code: z.string().regex(/^[a-z][a-z0-9_]{0,127}$/),
    /** Capability or Core refusal status; supervisor failures and older stored calls may omit it. */
    status: z.number().int().min(400).max(599).optional(),
    origin: CodeInternetOriginSchema.optional(),
    /** Core-owned final text for a known refusal; upstream exception messages are never forwarded. */
    message: z.string().min(1).max(500).optional(),
  })
  .strict();
/** Domain refusals use this envelope even when HTTP succeeds; non-2xx responses indicate transport failure. */
export const RunnerCallResponseSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), data: z.json() }).strict(),
  z.object({ ok: z.literal(false), error: RunnerCallErrorSchema }).strict(),
]);
export type RunnerCallResponse = z.infer<typeof RunnerCallResponseSchema>;
/** A verified lease has expired or its generation was replaced. Core also uses HTTP 409 on heartbeat. */
export class RunnerLeaseLostError extends Error {
  constructor() {
    super("runner_lease_lost");
  }
}
/** A validated Core refusal, including its optional trusted display text. */
export class RunnerCallError extends Error {
  constructor(
    readonly code: string,
    readonly origin?: string,
    readonly status?: number,
    readonly displayMessage?: string,
  ) {
    const error = RunnerCallErrorSchema.parse({ code, origin, status, message: displayMessage });
    super(error.message ?? (error.origin ? `${error.code}: ${error.origin}` : error.code));
  }
}
/** Transport-neutral seam used by C13 and the C14/C17 mock bridge. No database or queue client belongs here. */
export interface RunnerBridge {
  file?(request: RunnerFileRequest, signal: AbortSignal): Promise<void>;
  pieces?(request: RunnerFilePiecesRequest, signal: AbortSignal): Promise<RunnerCallResponse>;
  output?(request: RunnerOutputRequest, signal: AbortSignal): Promise<void>;
  configure(signal: AbortSignal): Promise<RunnerConfig>;
  fetch(request: RunnerFetchRequest, signal: AbortSignal): Promise<RunnerFetchResponse>;
  bundle(request: RunnerBundleRequest, signal: AbortSignal): Promise<string>;
  jobInput?(request: RunnerJobProof, signal: AbortSignal, maxBytes: number): Promise<string>;
  jobHeartbeat?(request: RunnerJobProof, signal: AbortSignal): Promise<RunnerHeartbeatResponse>;
  jobComplete?(request: z.infer<typeof RunnerJobCompleteSchema>, signal: AbortSignal): Promise<void>;
  jobCall?(request: z.infer<typeof RunnerJobCallSchema>, signal: AbortSignal): Promise<z.infer<typeof RunnerJobCallReplySchema>>;
  heartbeat(request: RunnerHeartbeatRequest, signal: AbortSignal): Promise<RunnerHeartbeatResponse>;
  complete(request: RunnerCompleteRequest, signal: AbortSignal): Promise<void>;
  call(request: RunnerCallRequest, signal: AbortSignal): Promise<RunnerCallResponse>;
}
