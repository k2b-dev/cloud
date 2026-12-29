import { sql } from "@k2b/cloud";
import {
  authenticateSignedAppRequest,
  CodeBridgeRefusal,
  type CodeRunnerDispatchDependencies,
  createCodeRunnerCallRoutes,
} from "@k2b/cloud/api";
import { CODE_CHECK_LIMITS, CODE_FILE_PIECE_REQUEST_BYTES } from "@k2b/cloud/code";
import { verifyCodeRunToken } from "@k2b/cloud/code/run-token";
import {
  RUNNER_PATHS,
  RunnerBundleRequestSchema,
  RunnerCompleteRequestSchema,
  RunnerFetchRequestSchema,
  RunnerFilePiecesRequestSchema,
  RunnerJobCallSchema,
  RunnerJobCompleteSchema,
  RunnerJobProofSchema,
  RunnerLeaseLostError,
  RunnerLeaseProofSchema,
  RunnerOutputRequestSchema,
} from "@k2b/cloud/code/runner";
import { CAPABILITY_MAX_REQUEST_BYTES } from "@k2b/cloud/contracts";
import { LIVE_LIMITS } from "@k2b/cloud/events";
import { REQUEST_IDLE_TIMEOUT_SECONDS, ratelimit, setRequestTimeout } from "@k2b/cloud/server";
import { coreSettings } from "@k2b/cloud/services";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createCodeBridgeHost, requireCodeRunFence } from "./bridge";
import { callChatJob } from "./chat-runner";
import { dispatchCodeDatabase } from "./database";
import { receiveCodeFile } from "./file-channel";
import { receiveFilePieces } from "./files/piece-steps";
import { filePieces } from "./files/pieces";
import { readCodeOwnOrigins } from "./origins";
import { receiveCodeOutput } from "./output";
import { completeCodeJob, heartbeatCodeJob, readCodeJobInput } from "./runner-jobs";
import { completeCodeRun, heartbeatCodeRun } from "./scheduling";
import { fetchCodeRuns, readCodeRunnerConfig } from "./scheduling-runtime";
import { dispatchCodeSecretHttp } from "./secret-http";

/** The attempt is over in Postgres. If the store does not answer now, the recovery sweep removes its files. */
const endFilePieces = (owner: string, generation: number) => filePieces.end(owner, generation).catch(() => undefined);

/** Private runner-only routes. Every Core replica uses the same lease fence and signing key ring. */
export function createCodeRunnerRoutes(options: Pick<CodeRunnerDispatchDependencies, "appProof" | "token"> = {}) {
  const router = new Hono();
  router.post(RUNNER_PATHS.file, bodyLimit({ maxSize: CODE_CHECK_LIMITS.outputBytes }), async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      const part = await c.req.json();
      setRequestTimeout(c, 0);
      await receiveCodeFile(part, c.req.raw.signal);
      return c.body(null, 204);
    } catch (error) {
      if (error instanceof RunnerLeaseLostError) return c.json({ code: "runner_lease_lost" }, 409);
      return c.json(
        { code: error instanceof Error && error.message === "code_file_size_limit" ? error.message : "code_file_transfer_failed" },
        413,
      );
    } finally {
      setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
    }
  });
  // As with output, the attempt's own credential is the proof. Opening and ending a file check the live attempt;
  // each piece in between only has to name the credential that opened it, so it costs no SQL.
  router.post(RUNNER_PATHS.pieces, bodyLimit({ maxSize: CODE_FILE_PIECE_REQUEST_BYTES }), async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      const parsed = RunnerFilePiecesRequestSchema.safeParse(await c.req.json());
      if (!parsed.success) return c.json({ code: "code_invalid_call" }, 400);
      return c.json(await receiveFilePieces(parsed.data));
    } catch (error) {
      if (error instanceof RunnerLeaseLostError) return c.json({ code: "runner_lease_lost" }, 409);
      if (error instanceof SyntaxError) return c.json({ code: "code_invalid_call" }, 400);
      return c.json({ code: "code_file_unavailable" }, 503);
    }
  });
  // The output-only channel compares the supervisor-held Core token with its
  // digest pinned at admission. The sandbox never receives this token. The
  // shared lease cache opens after durable admission and is refreshed only by app-authenticated
  // heartbeats. Execution and enrollment still require the fresh app proof.
  // Reusing that SQL-backed app check here would add SQL for every output batch.
  router.post(RUNNER_PATHS.output, bodyLimit({ maxSize: LIVE_LIMITS.frameBytes }), async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      const parsed = RunnerOutputRequestSchema.safeParse(await c.req.json());
      if (!parsed.success) return c.json({ code: "code_invalid_output" }, 400);
      const { batch, ...proof } = parsed.data;
      await receiveCodeOutput(proof, batch);
      return c.body(null, 204);
    } catch (error) {
      if (error instanceof RunnerLeaseLostError) return c.json({ code: "runner_lease_lost" }, 409);
      if (error instanceof SyntaxError) return c.json({ code: "code_invalid_output" }, 400);
      return c.json({ code: "code_output_unavailable" }, 503);
    }
  });
  for (const path of [
    RUNNER_PATHS.config,
    RUNNER_PATHS.fetch,
    RUNNER_PATHS.bundle,
    RUNNER_PATHS.heartbeat,
    RUNNER_PATHS.complete,
    RUNNER_PATHS.jobInput,
    RUNNER_PATHS.jobCall,
  ]) {
    router.post(path, async (c) => {
      const signed = await authenticateSignedAppRequest(c, "identity:invoke", {
        maxBodyBytes:
          path === RUNNER_PATHS.complete
            ? CODE_CHECK_LIMITS.outputBytes + 1024
            : path === RUNNER_PATHS.jobCall
              ? CAPABILITY_MAX_REQUEST_BYTES
              : undefined,
        // The enrolled app key is shared by the fleet; per-Code/run limits, not one key's bootstrap rate, own admission.
        admit: async (keyId, appId) =>
          appId === "runner"
            ? { limited: false, remaining: 0, resetIn: 0 }
            : ratelimit({
                id: "app-bootstrap-key",
                limit: Math.max(1, Math.floor(await coreSettings.get<number>("security.rate_limit_per_second"))),
              }).check(keyId),
        ...options.appProof,
      });
      if (signed instanceof Response) return signed;
      if (signed.appId !== "runner") return c.json({ code: "code_runner_required" }, 403);
      try {
        // authenticateSignedAppRequest already verified and bounded the exact body.
        const body: unknown = await c.req.json();
        if (path === RUNNER_PATHS.jobCall) {
          const parsed = RunnerJobCallSchema.safeParse(body);
          if (!parsed.success) return c.json({ code: "code_invalid_call" }, 400);
          // A person's approval can outlast a transport timeout. The job's fixed deadline still fences it.
          setRequestTimeout(c, 240);
          try {
            return c.json(await callChatJob(parsed.data, c.req.raw.signal));
          } finally {
            setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
          }
        }
        if (path === RUNNER_PATHS.config) return c.json(await readCodeRunnerConfig());
        if (path === RUNNER_PATHS.fetch) {
          const parsed = RunnerFetchRequestSchema.safeParse(body);
          if (!parsed.success) return c.json({ code: "code_invalid_call" }, 400);
          const config = await readCodeRunnerConfig();
          setRequestTimeout(c, Math.ceil((config.pollMs + config.transportMs) / 1000));
          try {
            return c.json(await fetchCodeRuns(parsed.data, c.req.raw.signal));
          } finally {
            setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
          }
        }
        if (body && typeof body === "object" && "jobId" in body) {
          const proof = RunnerJobProofSchema.safeParse({
            jobId: body.jobId,
            generation: "generation" in body ? body.generation : null,
            leaseKey: "leaseKey" in body ? body.leaseKey : null,
          });
          if (path === RUNNER_PATHS.complete) {
            const complete = RunnerJobCompleteSchema.safeParse(body);
            if (!proof.success) return c.json({ code: "code_invalid_call" }, 400);
            await completeCodeJob(proof.data, complete.success ? complete.data.result : { kind: "error", code: "code_job_failed" });
            await endFilePieces(proof.data.jobId, proof.data.generation);
            return c.body(null, 204);
          }
          if (!proof.success || !RunnerJobProofSchema.safeParse(body).success) return c.json({ code: "code_invalid_call" }, 400);
          if (path === RUNNER_PATHS.heartbeat) return c.json(await heartbeatCodeJob(proof.data));
          if (path === RUNNER_PATHS.jobInput)
            return c.body(await readCodeJobInput(proof.data), 200, { "Content-Type": "application/json" });
          return c.json({ code: "code_invalid_call" }, 400);
        }
        if (path === RUNNER_PATHS.jobInput) return c.json({ code: "code_invalid_call" }, 400);
        const proof = RunnerLeaseProofSchema.safeParse(
          body && typeof body === "object"
            ? {
                runId: "runId" in body ? body.runId : null,
                generation: "generation" in body ? body.generation : null,
                token: "token" in body ? body.token : null,
              }
            : null,
        );
        if (!proof.success) return c.json({ code: "code_invalid_call" }, 400);
        const claims = await verifyCodeRunToken(proof.data.token, options.token);
        if (!claims) return c.json({ code: "code_invalid_token" }, 403);
        if (claims.runId !== proof.data.runId || claims.generation !== proof.data.generation)
          return c.json({ code: "runner_lease_lost" }, 409);
        if (path === RUNNER_PATHS.heartbeat) {
          if (!RunnerLeaseProofSchema.safeParse(body).success) return c.json({ code: "code_invalid_call" }, 400);
          return c.json(await heartbeatCodeRun(claims));
        }
        if (path === RUNNER_PATHS.complete) {
          const parsed = RunnerCompleteRequestSchema.safeParse(body);
          if (!parsed.success) return c.json({ code: "code_invalid_call" }, 400);
          await completeCodeRun(claims, parsed.data.outcome, parsed.data.response);
          await endFilePieces(claims.runId, claims.generation);
          return c.body(null, 204);
        }
        const parsed = RunnerBundleRequestSchema.safeParse(body);
        if (!parsed.success) return c.json({ code: "code_invalid_call" }, 400);
        if (parsed.data.bundleHash !== claims.bundleHash) return c.json({ code: "code_bundle_mismatch" }, 403);
        const bundle = await sql.begin(async (db) => {
          await requireCodeRunFence(claims, db);
          const [version] = await db<{ bundle: string }[]>`SELECT bundle FROM code.versions WHERE id=${claims.versionId}::uuid
            AND code_id=${claims.codeId} AND bundle_hash=${claims.bundleHash}`;
          return version?.bundle;
        });
        if (bundle === undefined) return c.json({ code: "code_bundle_mismatch" }, 403);
        c.header("Content-Type", "text/javascript; charset=utf-8");
        return c.body(bundle);
      } catch (error) {
        if (error instanceof RunnerLeaseLostError) return c.json({ code: "runner_lease_lost" }, 409);
        if (error instanceof CodeBridgeRefusal) return c.json({ code: error.code }, error.status);
        if (error instanceof SyntaxError) return c.json({ code: "code_invalid_call" }, 400);
        return c.json({ code: "code_runner_unavailable" }, 503);
      }
    });
  }
  return router;
}

/** Mount only in Core; C13 adds the other runner protocol endpoints alongside this route. */
export const createCodeBridgeRoutes = (overrides: Partial<CodeRunnerDispatchDependencies> = {}) =>
  createCodeRunnerCallRoutes({
    host: createCodeBridgeHost(),
    ownOrigins: readCodeOwnOrigins,
    http: dispatchCodeSecretHttp,
    database: dispatchCodeDatabase,
    ...overrides,
  });
