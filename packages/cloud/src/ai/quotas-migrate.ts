import type { SQL } from "bun";
import { sql } from "../runtime/clients";
import { type ConcurrentIndex, ensureConcurrentIndexes } from "../services/concurrent-index";
import { logger } from "../services/logging";
import { addColumns, createIndexes, withTableLock } from "../services/migration-ddl";

const log = logger("ai:quotas");

/** Turn lookups on inference calls; built in the background after the AI migration (`migrateCloudAi`). */
export const AI_INFERENCE_TURN_INDEX: ConcurrentIndex = {
  name: "inference_calls_all_turn",
  table: "ai.inference_calls",
  definition: "(turn_id)",
};

// These indexes optimize budget reads only. Building them must not block ongoing inference.
export const AI_AUTOMATION_INDEXES: ConcurrentIndex[] = [
  {
    name: "inference_calls_automation_owner",
    table: "ai.inference_calls",
    definition: "(automation_owner,started_at) WHERE automation_owner IS NOT NULL",
  },
  {
    name: "inference_calls_automation_attempt",
    table: "ai.inference_calls",
    definition: "(automation_attempt) WHERE automation_attempt IS NOT NULL",
  },
];

/** Builds the turn index now; true once it is valid. Startup never awaits it (`buildConcurrentIndexesInBackground`). */
export const ensureAiInferenceTurnIndex = async (db: SQL = sql): Promise<boolean> => {
  const outcome = await ensureConcurrentIndexes([AI_INFERENCE_TURN_INDEX], { db, log, purpose: "inference turn" });
  return outcome === "ready" || outcome === "built";
};

export async function migrateAiQuotas() {
  // One transaction; withTableLock bounds its lock waits and retries it as a whole.
  const tables = ["ai.cost_config", "ai.cost_alerts", "ai.inference_calls", "ai.cost_resets", "ai.cost_changes"];
  await withTableLock(sql, tables, async (db) => {
    await db`CREATE TABLE IF NOT EXISTS ai.cost_config (
      singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK(singleton), enabled BOOLEAN NOT NULL DEFAULT false,
      revision INTEGER NOT NULL DEFAULT 0, rules JSONB NOT NULL DEFAULT '[]',
      unit TEXT NOT NULL DEFAULT 'EUR', background JSONB, background_stopped_at TIMESTAMPTZ, background_warned BOOLEAN NOT NULL DEFAULT false
    )`;
    await db`CREATE TABLE IF NOT EXISTS ai.cost_alerts (
      id UUID PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('warning','stop')), cost NUMERIC(30,12) NOT NULL,
      unit TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
    )`;
    await db`INSERT INTO ai.cost_config(singleton) VALUES(true) ON CONFLICT DO NOTHING`;
    await db`CREATE TABLE IF NOT EXISTS ai.inference_calls (
      id UUID PRIMARY KEY, user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      service_account_id UUID REFERENCES auth.service_accounts(id) ON DELETE SET NULL,
      model_profile_id TEXT NOT NULL, turn_id UUID, turn_attempt INTEGER, started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      finished_at TIMESTAMPTZ, input BIGINT, output BIGINT,
      kind TEXT NOT NULL CHECK(kind IN ('chat','background','live-transcription')), task TEXT NOT NULL,
      provider_model TEXT NOT NULL, app_id TEXT, conversation_id UUID, workflow_run_id UUID,
      step_key TEXT, trace_id TEXT, workflow_id UUID, workflow_name TEXT, workflow_version INTEGER, pricing JSONB, cost NUMERIC(30,12),
      lease_expires_at TIMESTAMPTZ NOT NULL, status TEXT NOT NULL DEFAULT 'running', error_code TEXT,
      CHECK(cost IS NULL OR cost>=0),
      CHECK(input IS NULL OR input>=0), CHECK(output IS NULL OR output>=0)
    )`;
    await db`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'ai.inference_calls'::regclass
        AND conname = 'inference_calls_kind_check' AND position('''live-transcription''' in pg_get_constraintdef(oid)) = 0) THEN
        ALTER TABLE ai.inference_calls DROP CONSTRAINT inference_calls_kind_check;
        ALTER TABLE ai.inference_calls ADD CONSTRAINT inference_calls_kind_check CHECK(kind IN ('chat','background','live-transcription'));
      END IF;
    END $$`;
    // A background build may hold this table (`AI_INFERENCE_TURN_INDEX`); only what is missing takes a lock.
    await addColumns(db, "ai.inference_calls", {
      // Pre-hook calls keep their own IDs and price snapshots.
      request_id: "TEXT",
      reported_cost: "NUMERIC CHECK(reported_cost IS NULL OR reported_cost>=0)",
      reported_currency: "TEXT",
      audio_ms: "INTEGER",
      credential_id: "UUID",
      // No reference: the id stays after the account was deleted, and its name until its person is deleted.
      asking_account_id: "UUID",
      estimated: "BOOLEAN NOT NULL DEFAULT false",
      cache_read: "BIGINT CHECK(cache_read IS NULL OR (cache_read>=0 AND cache_read<=input))",
      cache_write: "BIGINT CHECK(cache_write IS NULL OR (cache_write>=0 AND cache_write+COALESCE(cache_read,0)<=input))",
      error: "TEXT",
      cancelled: "BOOLEAN NOT NULL DEFAULT false",
      request_started_at: "TIMESTAMPTZ",
      headers_ms: "INTEGER",
      first_byte_ms: "INTEGER",
      first_block_ms: "INTEGER",
      // Stable Code attribution survives chat, turn and Code deletion; no Code schema dependency.
      code_id: "TEXT",
      automation_owner: "TEXT",
      automation_attempt: "TEXT",
    });
    await createIndexes(db, "ai.inference_calls", [
      { name: "inference_calls_request", unique: true, definition: "(request_id) WHERE request_id IS NOT NULL" },
      { name: "inference_calls_workflow", definition: "(workflow_run_id,started_at)" },
      { name: "inference_calls_started", definition: "(started_at)" },
      { name: "inference_calls_turn", definition: "(turn_id,started_at,id) WHERE kind='chat'" },
      { name: "inference_calls_compaction_turn", definition: "(turn_id) WHERE task='chat-compaction'" },
      { name: "inference_calls_user", definition: "(user_id,started_at)" },
      { name: "inference_calls_service", definition: "(service_account_id,started_at)" },
      // A Code's calls of one day: its chat admission and every Code read (`code.ai`) sum them.
      { name: "inference_calls_code", definition: "(code_id,started_at) WHERE code_id IS NOT NULL" },
    ]);
    await db`CREATE TABLE IF NOT EXISTS ai.cost_resets (
      request_id UUID PRIMARY KEY, user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
      service_account_id UUID REFERENCES auth.service_accounts(id) ON DELETE CASCADE,
      scope TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      actor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      CHECK(num_nonnulls(user_id,service_account_id)=1)
    )`;
    await db`CREATE INDEX IF NOT EXISTS cost_resets_user ON ai.cost_resets(user_id,service_account_id,scope,created_at)`;
    await db`CREATE TABLE IF NOT EXISTS ai.cost_changes (
      revision INTEGER PRIMARY KEY, actor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), config JSONB NOT NULL
    )`;
  });
}
