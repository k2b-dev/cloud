import type { Usage } from "@k2b/nessi";
import type { SQL } from "bun";
import { sql } from "../runtime/clients";
import type { AccessSubject } from "../server/services/access";
import { aiBudgetUnits, aiDecimalUnits, hasBillableAiPricing } from "../shared/ai-costs";
import { type AiAutomationBudget, AiAutomationBudgetError, exhaustedAutomationBudget } from "./automation-budget";
import { readProviderCost } from "./provider-pricing";
import { AiQuotaError, aiQuotas } from "./quotas";
import { aiCallCountsForSql } from "./structured-runs";
import { AiTurnFailure, AiTurnInferenceLimit } from "./turn-failure";
import type { AiChatTurnRunConfig, AiModelProfile } from "./types";

export class AiBackgroundCostError extends Error {
  readonly code = "ai_background_cost_stop";
  constructor() {
    super("Background AI is paused by the cost safety limit. An administrator must review Usage rules.");
  }
}

export type AiCallContext = {
  automation?: AiAutomationBudget;
  kind: "chat" | "background" | "live-transcription";
  task: string;
  modelRef?: import("../shared/ai-models").AiResolvedModelRef;
  subject?: AccessSubject | null;
  userId?: string;
  credentialId?: string;
  /** The service account that asked, also when the call uses the models and the limit of the person who owns it. */
  askingAccountId?: string;
  conversationId?: string;
  turnId?: string;
  workflowRunId?: string;
  stepKey?: string;
  traceId?: string;
  appId?: string;
};

export async function backgroundCostState(db: SQL = sql) {
  const [row] = await db<{ used: number; usedExact: string; unknown: number; stoppedAt: Date | null; unit: string }[]>`
    SELECT COALESCE(sum(cost),0)::text AS "usedExact",
      COALESCE(sum(cost),0)::float8 AS used,
      count(*) FILTER(WHERE pricing IS NOT NULL AND cost IS NULL AND (finished_at IS NOT NULL OR lease_expires_at<=now()))::int AS unknown,
      (SELECT background_stopped_at FROM ai.cost_config WHERE singleton) AS "stoppedAt",
      (SELECT unit FROM ai.cost_config WHERE singleton) AS unit
    FROM ai.inference_calls WHERE kind='background' AND started_at>=now()-interval '24 hours'`;
  return row!;
}

/** Called under the configuration lock; persist transitions before notification delivery. */
async function checkBackgroundBudget(db: SQL) {
  const config = await aiQuotas.config(db);
  const state = await backgroundCostState(db);
  if (!config.background?.enabled) return state;
  const [flags] = await db<{ background_warned: boolean }[]>`SELECT background_warned FROM ai.cost_config WHERE singleton`;
  const warning = config.background.warnAt !== null && aiDecimalUnits(state.usedExact) >= aiBudgetUnits(config.background.warnAt);
  const stop = aiDecimalUnits(state.usedExact) >= aiBudgetUnits(config.background.stopAt);
  for (const kind of [...(warning && !flags!.background_warned ? ["warning"] : []), ...(stop && !state.stoppedAt ? ["stop"] : [])])
    await db`INSERT INTO ai.cost_alerts(id,kind,cost,unit) VALUES(${crypto.randomUUID()}::uuid,${kind},${state.usedExact}::numeric,${config.unit ?? "EUR"})`;
  await db`UPDATE ai.cost_config SET background_warned=${warning},
    background_stopped_at=CASE WHEN ${stop} THEN COALESCE(background_stopped_at,clock_timestamp()) ELSE background_stopped_at END WHERE singleton`;
  return backgroundCostState(db);
}

/** Check committed spending and the technical turn limits atomically. In-flight requests can overspend. */
export async function beginAiCall(
  profile: AiModelProfile,
  context: AiCallContext & { requestId: string },
  inputTokens = 0,
  requestedOutput?: number,
  unmeasuredInput = false,
) {
  const result = await sql.begin(async (db) => {
    // Reuse the existing accounting lock: every provider admission and cost
    // settlement already holds it, so parallel tool calls cannot reuse a slot.
    const [turn] = await db<
      {
        id: string | null;
        budget: AiChatTurnRunConfig["inferenceBudget"] | null;
        code_origin: boolean | null;
        status: string | null;
        alive: boolean | null;
      }[]
    >`
      SELECT t.id,t.run_config->'inferenceBudget' AS budget,(t.run_config ? 'codeOrigin' OR t.run_config ? 'wakeup') AS code_origin,t.status,t.lease_expires_at>clock_timestamp() AS alive FROM ai.cost_config config
      LEFT JOIN ai.turns t ON t.id=${context.turnId ?? null}::uuid WHERE config.singleton FOR UPDATE OF config`;
    if (context.turnId && !turn?.id) throw new AiTurnFailure("not_allowed", "The source turn no longer exists.");
    const budget = turn?.budget;
    if (turn?.code_origin && !budget?.automation) throw new AiTurnFailure("not_allowed", "Automatic turn cost admission is missing.");
    const automation = budget?.automation ?? context.automation;
    if (automation) {
      const exhausted = await exhaustedAutomationBudget(db, automation);
      if (exhausted) throw new AiAutomationBudgetError(exhausted);
    }
    let outputCeiling = budget?.maxOutputTokens;
    if (budget) {
      if (turn?.status !== "running" || !turn.alive) throw new AiTurnFailure("not_allowed", "Turn inference lease is no longer active.");
      if (budget.modelProfileId && (profile.id !== budget.modelProfileId || profile.contextWindow !== budget.contextWindow))
        throw new AiTurnFailure("not_allowed", "This model is outside the turn's technical limits.");
      const [usage] = await db<{ calls: number; input: number; output: number }[]>`SELECT count(*)::int AS calls,
        COALESCE(sum(CASE WHEN status='failed' AND first_byte_ms IS NULL THEN COALESCE(input,0) WHEN input IS NULL OR estimated OR input=0 THEN GREATEST(COALESCE(input,0),${budget.unknownInputTokens}) ELSE input END),0)::float8 AS input,
        COALESCE(sum(CASE WHEN status='failed' AND first_byte_ms IS NULL THEN COALESCE(output,0) WHEN output IS NULL OR estimated THEN GREATEST(COALESCE(output,0),${budget.maxOutputTokens ?? 0}) ELSE output END),0)::float8 AS output
        FROM ai.inference_calls WHERE turn_id=${context.turnId ?? null}::uuid`;
      if (usage!.calls >= budget.modelCalls) throw new AiTurnInferenceLimit("model_calls");
      // No catalog image-token bound exists. For non-text parts use the model's
      // whole context window, never encoded bytes or an invented per-image cost.
      if (unmeasuredInput) inputTokens = Math.max(inputTokens, profile.contextWindow ?? Infinity);
      if (usage!.input + inputTokens > budget.inputTokens) throw new AiTurnInferenceLimit("input_tokens");
      if (budget.outputTokens !== undefined) {
        if (usage!.output >= budget.outputTokens) throw new AiTurnInferenceLimit("output_tokens");
        // A turn's output allowance caps each call by what the turn has left.
        outputCeiling = Math.min(budget.maxOutputTokens ?? Infinity, budget.outputTokens - usage!.output);
      }
    }
    const config = await aiQuotas.config(db);
    const unit = config.unit ?? "EUR";
    if (profile.pricing && profile.priceUnit && profile.priceUnit !== unit)
      throw new AiTurnFailure("not_allowed", "The model's accounting unit changed. Reload the model before starting a request.");
    if (hasBillableAiPricing(profile.pricing)) {
      if (context.kind === "background" && config.background?.enabled) {
        const state = await checkBackgroundBudget(db);
        // Persist the stop and its alert even when the triggering request cannot start.
        if (state.stoppedAt) return { error: new AiBackgroundCostError() };
      } else if (context.kind !== "background" && context.subject && config.enabled) {
        const snapshot = await aiQuotas.snapshot(context.subject, profile.modelId, undefined, db);
        if (snapshot.balances.some((balance) => !balance.bypassed && balance.limit !== null && balance.used >= balance.limit))
          throw new AiQuotaError("quota_exhausted", "Chat usage limit reached.");
      }
    }
    const maxOutputTokens = outputCeiling === undefined ? requestedOutput : Math.min(requestedOutput ?? outputCeiling, outputCeiling);
    const workflow = context.workflowRunId
      ? (
          await db<{ id: string; name: string; app: string; revision: number }[]>`
      SELECT w.id,w.name,r.app_id AS app,v.revision FROM workflows.run r
      JOIN workflows.workflow w ON w.id=r.workflow_id JOIN workflows.version v ON v.id=r.workflow_version_id
      WHERE r.id=${context.workflowRunId}::uuid`
        )[0]
      : undefined;
    const id = crypto.randomUUID();
    const userId = context.subject?.type === "user" ? context.subject.userId : context.userId;
    const serviceId = context.subject?.type === "service_account" ? context.subject.serviceAccountId : null;
    await db`INSERT INTO ai.inference_calls(id,request_id,user_id,service_account_id,credential_id,asking_account_id,model_profile_id,model_id,requested_class,resolved_class,provider_model,kind,task,
      turn_id,turn_attempt,conversation_id,workflow_run_id,step_key,trace_id,app_id,workflow_id,workflow_name,workflow_version,pricing,cost,lease_expires_at,code_id,automation_owner,automation_attempt)
      VALUES(${id}::uuid,${context.requestId},${serviceId ? sql`NULL::uuid` : aiCallCountsForSql(userId, context.conversationId)},
        ${serviceId}::uuid,${context.credentialId ?? null}::uuid,${context.askingAccountId ?? null}::uuid,${profile.id},${profile.modelId},${context.modelRef?.requestedClass ?? null},${context.modelRef?.class ?? null},${profile.model},${context.kind},${context.task},${context.turnId ?? null}::uuid,
        (SELECT attempt FROM ai.turns WHERE id=${context.turnId ?? null}::uuid),${context.conversationId ?? null}::uuid,
        ${context.workflowRunId ?? null}::uuid,${context.stepKey ?? null},${context.traceId ?? null},COALESCE(${workflow?.app ?? context.appId ?? null},(SELECT launched_by_app_id FROM ai.conversations WHERE id=${context.conversationId ?? null}::uuid),'core'),${workflow?.id ?? null}::uuid,${workflow?.name ?? null},${workflow?.revision ?? null},
        (${profile.pricing ? JSON.stringify({ ...profile.pricing, currency: unit }) : null}::text)::jsonb,
        ${profile.pricing && !hasBillableAiPricing(profile.pricing) ? 0 : null}::numeric,
        now()+CASE WHEN ${context.kind}='live-transcription' THEN interval '10 minutes 10 seconds' ELSE interval '2 minutes' END,
        ${automation?.codeId ?? null},${automation?.ownerKey ?? null},${automation?.attempt?.key ?? null})`;
    return { id, maxOutputTokens };
  });
  if (result.error) throw result.error;
  return { id: result.id!, maxOutputTokens: result.maxOutputTokens };
}

export type AiCallStatus = "ok" | "failed" | "aborted";

/** Bounded diagnostics per provider request: milestones relative to the request, never content or credentials. */
export type AiCallDetails = {
  /** The transport rejected the request before inference. */
  notSent?: boolean;
  audioMs?: number;
  /** Redacted provider or transport error; `aborted` calls keep no error. */
  error?: string | null;
  /** The caller's signal was aborted (user stop or run budget), so the provider was not at fault. */
  cancelled?: boolean;
  /** When the provider request left Cloud, after admission. */
  requestStartedAt?: number;
  headersMs?: number;
  firstByteMs?: number;
  firstBlockMs?: number;
};

const AI_CALL_ERROR_MAX_CHARS = 500;
const redactAiCallError = (message: string): string => message.replace(/\s+/g, " ").trim().slice(0, AI_CALL_ERROR_MAX_CHARS);

/** The error as a call keeps it. A provider may quote what it was sent, so a call of a private chat keeps only its error code. */
const storedCallErrorSql = (message: string) => sql`CASE WHEN NOT EXISTS (SELECT 1 FROM ai.conversations chat
  WHERE chat.id=ai.inference_calls.conversation_id AND chat.private_to IS NOT NULL) THEN ${redactAiCallError(message)}::text END`;

export type AiCallUsage = Pick<
  Usage,
  "input" | "output" | "cacheRead" | "cacheWrite" | "estimated" | "cost" | "reportedCost" | "audioSeconds"
> & { total?: number };

/** Store only representable PostgreSQL INTEGER durations. A malformed provider
 * timing must not leave the whole call open. */
export const storedDurationMs = (value: number | undefined): number | null =>
  value !== undefined && Number.isFinite(value) && value >= 0 && Math.round(value) <= 2_147_483_647 ? Math.round(value) : null;

export async function finishAiCall(id: string, usage: AiCallUsage | undefined, status: AiCallStatus, details: AiCallDetails = {}) {
  const started = details.requestStartedAt === undefined ? undefined : new Date(details.requestStartedAt);
  await sql.begin(async (db) => {
    await db`SELECT singleton FROM ai.cost_config WHERE singleton FOR UPDATE`;
    const [call] = await db<
      { pricing: (NonNullable<AiModelProfile["pricing"]> & { currency?: string }) | null; kind: string }[]
    >`SELECT pricing,kind FROM ai.inference_calls WHERE id=${id}::uuid AND finished_at IS NULL FOR UPDATE`;
    if (!call) return;
    // Nessi supplies the reference amount for this one attempt. A gateway charge may use a different currency.
    const duration = storedDurationMs(usage?.audioSeconds !== undefined ? usage.audioSeconds * 1000 : details.audioMs);
    const reference = usage?.audioSeconds !== undefined && duration === null ? undefined : usage?.cost;
    const cost =
      details.notSent || (call.pricing && !hasBillableAiPricing(call.pricing))
        ? "0"
        : reference && reference.currency === call.pricing?.currency && reference.amount >= 0 && reference.amount < 1e18
          ? String(reference.amount)
          : null;
    const reported = readProviderCost({ cost: usage?.reportedCost });
    await db`UPDATE ai.inference_calls SET input=${usage?.input ?? null},output=${usage?.output ?? null},cache_read=${usage?.cacheRead ?? null},cache_write=${usage?.cacheWrite ?? null},estimated=${usage?.estimated ?? false},
      audio_ms=${duration},cost=${cost}::numeric,reported_cost=${reported ? String(reported.amount) : null}::numeric,reported_currency=${reported?.currency ?? null},
      finished_at=clock_timestamp(),status=${status},error_code=${status === "failed" ? "ai_provider_call_failed" : null},
      error=${status === "failed" && details.error ? storedCallErrorSql(details.error) : null},cancelled=${details.cancelled ?? false},
      request_started_at=${started && Number.isFinite(started.getTime()) ? started : null},
      headers_ms=${storedDurationMs(details.headersMs)},first_byte_ms=${storedDurationMs(details.firstByteMs)},first_block_ms=${storedDurationMs(details.firstBlockMs)} WHERE id=${id}::uuid`;
    if (call.kind === "background") await checkBackgroundBudget(db);
  });
}

export async function releaseBackgroundCostStop(actorId: string) {
  return sql.begin(async (db) => {
    await db`SELECT singleton FROM ai.cost_config WHERE singleton FOR UPDATE`;
    const config = await aiQuotas.config(db);
    const state = await backgroundCostState(db);
    if (config.background?.enabled && aiDecimalUnits(state.usedExact) >= aiBudgetUnits(config.background.stopAt))
      throw new AiBackgroundCostError();
    if (!state.stoppedAt) return state;
    await db`UPDATE ai.cost_config SET background_stopped_at=NULL,background_warned=false,revision=revision+1 WHERE singleton`;
    const next = await aiQuotas.config(db);
    await db`INSERT INTO ai.cost_changes(revision,actor_id,config) VALUES(${next.revision},${actorId}::uuid,(${JSON.stringify({ ...next, action: "release-background-stop" })}::text)::jsonb)`;
    return backgroundCostState(db);
  });
}

/** Read once per executor attempt, including failed calls. Never query per stream event. */
export async function readAiTurnCallUsage(
  turnId: string,
  inputTokenCeiling?: number,
): Promise<{ calls: number; inputTokens: number; unknownCalls: number }> {
  const [usage] = await sql<{ calls: number; inputTokens: number; unknownCalls: number }[]>`
    SELECT count(*)::int AS calls, COALESCE(sum(CASE WHEN status='failed' AND first_byte_ms IS NULL THEN COALESCE(input,0) WHEN ${inputTokenCeiling ?? null}::int IS NOT NULL AND (estimated OR input=0)
      THEN GREATEST(input,${inputTokenCeiling ?? null}::int) ELSE input END),0)::float8 AS "inputTokens",
      count(*) FILTER (WHERE input IS NULL AND NOT(status='failed' AND first_byte_ms IS NULL))::int AS "unknownCalls"
    FROM ai.inference_calls WHERE turn_id=${turnId}::uuid AND (${inputTokenCeiling !== undefined} OR (kind='chat' AND task='chat') OR task='chat-compaction')`;
  return usage!;
}
