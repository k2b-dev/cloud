import type { Usage } from "@k2b/nessi";
import type { SQLQuery } from "bun";
import { sql } from "../runtime/clients";

import { logger } from "../services/logging";
import { chatCountsForPersonSql } from "./agents/chat-access";

export type AiUsageAttribution = {
  userId?: string;
  conversationId?: string;
  turnId?: string;
  workflowRunId?: string;
  stepKey?: string;
};

export type AiStructuredRunRecord = {
  attribution?: AiUsageAttribution;
  traceId?: string;
  task: string;
  appId?: string;
  modelId?: string;
  providerModel?: string;
  status: "ok" | "failed";
  durationMs: number;
  audioMs?: number;
  usage?: Usage;
  mode?: string;
  repaired?: boolean;
  attempts?: number;
  errorCode?: string;
  error?: string;
};

const usageNumber = (usage: Usage | undefined, key: "input" | "output" | "total") => {
  const value = (usage as Partial<Record<typeof key, unknown>> | undefined)?.[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
};

/**
 * Whom a call counts for, as an SQL value: whoever is named, and otherwise the person of the chat. The chat is looked up only
 * if nobody is named and a chat is. PostgreSQL checks the rights for every table that a statement names, and an application
 * that asks a model itself has none on the agents.
 */
export const aiCallCountsForSql = (userId: string | null | undefined, conversationId: string | null | undefined): SQLQuery => {
  if (userId) return sql`${userId}::uuid`;
  if (!conversationId) return sql`NULL::uuid`;
  return sql`(SELECT ${chatCountsForPersonSql("chat")} FROM ai.conversations chat WHERE chat.id = ${conversationId}::uuid)`;
};

/** Metadata-only durable accounting. Prompt, input, and output content never enter this ledger. */
export const recordAiStructuredRun = async (record: AiStructuredRunRecord): Promise<void> => {
  const { userId, conversationId = null } = record.attribution ?? {};
  await sql`
    INSERT INTO ai.structured_runs (
      task, app_id, model_profile_id, provider_model, status, duration_ms, audio_ms,
      input_tokens, output_tokens, total_tokens,
      mode, repaired, attempts, error_code, error, user_id, conversation_id, turn_id, workflow_run_id, trace_id
    ) VALUES (
      ${record.task}, ${record.appId ?? null}, ${record.modelId ?? null}, ${record.providerModel ?? null},
      ${record.status}, ${Math.max(0, Math.round(record.durationMs))}, ${record.audioMs === undefined ? null : Math.max(0, Math.round(record.audioMs))},
      ${usageNumber(record.usage, "input")}, ${usageNumber(record.usage, "output")},
      ${usageNumber(record.usage, "total")},
      ${record.mode ?? null}, ${record.repaired ?? null}, ${record.attempts ?? null},
      ${record.errorCode ?? null}, ${record.error?.slice(0, 2_000) ?? null},
      ${aiCallCountsForSql(userId, conversationId)},
      ${conversationId}::uuid, ${record.attribution?.turnId ?? null}::uuid,
      ${record.attribution?.workflowRunId ?? null}::uuid, ${record.traceId ?? null}
    )
  `;
};

/** Accounting failure must not turn a completed inference into a retry. */
export const safelyRecordStructuredRun = async (record: AiStructuredRunRecord): Promise<void> => {
  try {
    await recordAiStructuredRun(record);
  } catch (error) {
    logger("ai.structured").error("Could not persist AI structured-run usage", {
      task: record.task,
      error,
    });
  }
};
