import { estimateTokens, type Provider, RequestBlockedError, RequestHookError, withRequestHooks } from "@k2b/nessi";
import {
  type DecisionQuestions,
  type DecisionRequest,
  estimateCost,
  type GenerateRequest,
  type RealtimeTranscriptionRequest,
  type RequestHooks,
  type TranscriptionRequest,
  type TransportReport,
  type Usage,
} from "@k2b/nessi/ai";
import { sql } from "../runtime/clients";
import type { AccessSubject } from "../server/services/access";
import { logger } from "../services/logging";
import { startRuntimeHeartbeat } from "../services/runtime-lifecycle";
import type { AiResolvedModelRef } from "../shared/ai-models";
import { AiAutomationBudgetError } from "./automation-budget";
import {
  AiBackgroundCostError,
  type AiCallContext,
  type AiCallDetails,
  beginAiCall,
  finishAiCall,
  storedDurationMs,
} from "./inference-calls";
import { aiOutputBudget } from "./output-budget";
import { modelPricing } from "./provider-pricing";
import { observeTransport, transportRefused } from "./provider-transport";
import { AiQuotaError } from "./quotas";
import { AiTurnFailure, AiTurnInferenceLimit } from "./turn-failure";
import { isAssistantChatTurn } from "./turn-policy";
import type { AiChatTurnRunConfig, AiModelProfile } from "./types";

/** A dispatch guard refused the call before any provider request could leave. */
export class AiProviderAdmissionError extends Error {}

const log = logger("ai:quotas");

const callLifecycle = {
  get begin() {
    return beginAiCall;
  },
  get finish() {
    return finishAiCall;
  },
  heartbeat: async (id: string) => {
    await sql`UPDATE ai.inference_calls SET lease_expires_at=GREATEST(lease_expires_at,now()+interval '2 minutes') WHERE id=${id}::uuid AND finished_at IS NULL`;
  },
};

export type AiCallLifecycle = typeof callLifecycle;

type InferenceContext = AiCallContext & {
  /** A caller stop differs from a provider deadline on the combined request signal. */
  callerSignal?: AbortSignal | null;
  decisionInput?: number;
  beforeInference?: () => Promise<import("./automation-budget").AiAutomationBudget>;
  onUsage?: (usage: Usage | undefined) => void;
};
type ModelRequest = GenerateRequest | DecisionRequest<DecisionQuestions> | TranscriptionRequest | RealtimeTranscriptionRequest;

/** Never copy a provider's or hook's arbitrary metadata to a user, stored message or log. */
export const blockedAiCall = (meta: unknown) => {
  const reason = typeof meta === "object" && meta && "reason" in meta ? meta.reason : undefined;
  if (reason === "code_ai_budget_limit" || reason === "code_ai_daily_budget_limit" || reason === "code_ai_owner_daily_budget_limit")
    return new AiAutomationBudgetError(reason);
  if (reason === "quota_exhausted") return new AiQuotaError("quota_exhausted", "Chat usage limit reached.");
  if (reason === "ai_background_cost_stop") return new AiBackgroundCostError();
  if (reason === "model_calls" || reason === "input_tokens" || reason === "output_tokens") return new AiTurnInferenceLimit(reason);
  return new AiTurnFailure("not_allowed", "This model request is not allowed.");
};

export const aiRequestFailure = (error: unknown): unknown => {
  if (error instanceof RequestBlockedError) return blockedAiCall(error.meta);
  if (error instanceof RequestHookError && error.cause instanceof AiTurnFailure) return error.cause;
  return error;
};

type Attempt = {
  id: string;
  stop: () => void;
  started: number;
  admissionMs: number;
  notSent?: boolean;
  transport?: TransportReport;
};

const refused = (error: unknown) => {
  if (error instanceof AiProviderAdmissionError) return true;
  return (
    typeof error === "object" &&
    error !== null &&
    (("contextOverflow" in error && error.contextOverflow === true) || ("notSent" in error && error.notSent === true))
  );
};

const failureMessage = (error: unknown) => {
  if (typeof error === "object" && error && "kind" in error && error.kind === "timeout") return "AI provider request timed out.";
  return error === undefined ? "The provider finished with error." : "AI provider request failed.";
};

/** A partial or missing usage report must not create invalid SQL counts, or turn into a free call. */
const measuredUsage = (value: Usage | undefined): Usage | undefined => {
  if (!value) return;
  const { input, output, cacheRead, cacheWrite, audioSeconds, ...other } = value;
  if (![input, output].every((n) => Number.isSafeInteger(n) && n >= 0)) return;
  if (!input && !output && value.audioSeconds === undefined && !value.reportedCost && !value.cost) return;
  const valid = (n: number | undefined) => n === undefined || (Number.isSafeInteger(n) && n >= 0);
  const invalidDuration = audioSeconds !== undefined && storedDurationMs(audioSeconds * 1000) === null;
  if (!valid(cacheRead) || !valid(cacheWrite) || (cacheRead ?? 0) + (cacheWrite ?? 0) > input)
    return { input, output, ...other, ...(audioSeconds !== undefined && !invalidDuration && { audioSeconds }), cost: undefined };
  if (invalidDuration) return { ...value, audioSeconds: undefined, cost: undefined };
  return value;
};

/** One provider hook scope per actual attempt, inside retries. A repair or a summary is its own attempt. */
export function inferenceHooks<R extends ModelRequest>(
  profile: AiModelProfile,
  context: InferenceContext,
  lifecycle = callLifecycle,
): RequestHooks<R> {
  const active = new Map<string, Attempt>();
  return {
    async beforeRequest({ requestId, request, signal }) {
      const pending = Date.now();
      signal?.throwIfAborted();
      let input = 0;
      let output: number | undefined;
      let files = false;
      if ("messages" in request) {
        // These estimates enforce the technical context and turn limits only.
        input =
          estimateTokens(request.messages) +
          Math.ceil(
            ((request.systemPrompt?.length ?? 0) +
              JSON.stringify(request.tools ?? []).length +
              JSON.stringify(request.responseFormat ?? {}).length) /
              4,
          );
        output = aiOutputBudget(profile, input, request);
        files = request.messages.some((m) => m.role === "user" && m.content.some((p) => typeof p !== "string" && p.type === "file"));
      } else if ("questions" in request) {
        files = Boolean(request.images?.length);
        input = context.decisionInput ?? Math.ceil(JSON.stringify([request.state, request.questions]).length / 4);
        output = profile.contextWindow;
      }
      let call: Awaited<ReturnType<typeof beginAiCall>>;
      try {
        const automation = context.beforeInference ? await context.beforeInference() : context.automation;
        signal?.throwIfAborted();
        call = await lifecycle.begin(profile, { ...context, requestId, automation }, input, output, files);
      } catch (error) {
        if (error instanceof AiAutomationBudgetError) return { action: "stop", meta: { reason: error.limit } };
        if (error instanceof AiTurnInferenceLimit) return { action: "stop", meta: { reason: error.reason } };
        if (error instanceof AiQuotaError || error instanceof AiBackgroundCostError || error instanceof AiTurnFailure)
          return { action: "stop", meta: { reason: error.code } };
        throw error;
      }
      const heartbeat = startRuntimeHeartbeat({
        run: () => lifecycle.heartbeat(call.id),
        intervalMs: 30_000,
        onError: () => log.warn("AI accounting heartbeat failed", { callId: call.id }),
      });
      const started = Date.now();
      const attempt: Attempt = { id: call.id, stop: heartbeat.stop, started, admissionMs: started - pending, notSent: signal?.aborted };
      active.set(requestId, attempt);
      if ("messages" in request || "questions" in request) {
        if ("questions" in request && call.maxOutputTokens !== undefined && output !== undefined && call.maxOutputTokens < output) {
          // This adapter cannot lower its technical output limit.
          attempt.notSent = true;
          return { action: "stop", meta: { reason: "output_tokens" } };
        }
        const updated = observeTransport({ ...request, onTransport: request.onTransport }, (report) => {
          attempt.transport = report;
        });
        return { action: "continue", request: "messages" in request ? { ...updated, maxOutputTokens: call.maxOutputTokens } : updated };
      }
    },
    async afterRequest({ requestId, status, signal, usage: raw, error, firstTokenMs }) {
      const attempt = active.get(requestId);
      if (!attempt) return; // stopped before admission, or an already completed attempt
      active.delete(requestId);
      attempt.stop();
      const { id, transport, started } = attempt;
      const measured = measuredUsage(raw);
      const notSent = !measured && (attempt.notSent || status === "blocked" || refused(error) || transportRefused(transport));
      let usage = notSent ? { input: 0, output: 0, total: 0 } : measured;
      if (!notSent && context.decisionInput !== undefined && !usage?.total) {
        const input = context.decisionInput;
        const estimate = { input, output: 0, total: input, estimated: true };
        const pricing = modelPricing(profile);
        usage = { ...usage, ...estimate, cost: pricing && estimateCost(pricing, estimate) };
      }
      const cancelled = status !== "completed" && (context.callerSignal === undefined ? signal : context.callerSignal)?.aborted === true;
      const result = cancelled || (status === "aborted" && !signal?.aborted) ? "aborted" : status === "completed" ? "ok" : "failed";
      const details: AiCallDetails = {
        notSent,
        cancelled,
        error: result === "failed" ? failureMessage(error) : null,
        requestStartedAt: started,
        headersMs: transport?.headersAt === undefined ? undefined : transport.headersAt - started,
        firstByteMs: transport?.firstByteAt === undefined ? undefined : transport.firstByteAt - started,
        firstBlockMs: firstTokenMs === undefined ? undefined : Math.max(0, firstTokenMs - attempt.admissionMs),
      };
      // Retry only the idempotent settlement. Never turn a write failure into a second model call.
      try {
        await lifecycle.finish(id, usage, result, details);
      } catch {
        try {
          await lifecycle.finish(id, usage, result, details);
        } catch {
          log.error("AI cost booking failed", { callId: id, code: "ai_cost_booking_failed" });
        }
      }
      try {
        context.onUsage?.(usage);
      } catch {
        log.warn("AI usage observer failed", { callId: id });
      }
    },
  };
}

export function inferenceProvider(
  provider: Provider,
  profile: AiModelProfile,
  context: InferenceContext,
  lifecycle = callLifecycle,
): Provider {
  return withRequestHooks(provider, inferenceHooks<GenerateRequest>(profile, context, lifecycle), modelPricing(profile));
}

export function assistantQuotaProvider(
  provider: Provider,
  config: AiChatTurnRunConfig,
  subject: AccessSubject | null,
  profile: AiModelProfile,
  turnId: string,
  conversationId: string,
  modelRef: AiResolvedModelRef,
) {
  const common = { subject, turnId, conversationId, modelRef };
  return inferenceProvider(provider, profile, {
    ...common,
    kind: isAssistantChatTurn(config) ? "chat" : "background",
    task: isAssistantChatTurn(config) ? "chat" : "agent-turn",
  });
}
