import { sql } from "../runtime/clients";
import { addColumns } from "../services/migration-ddl";

/**
 * Platform-owned capability execution history.
 *
 * Every capability invocation that leaves Cloud goes through
 * `dispatchCapability`, and that dispatcher is the only writer of this table.
 * The row records shape and outcome, never payloads, and shares `request_id`
 * with the invocation token and the owning app's audit rows.
 */
export const migrateCloudCapabilities = async (): Promise<void> => {
  await sql`CREATE SCHEMA IF NOT EXISTS capabilities`.simple();

  await sql`
    CREATE TABLE IF NOT EXISTS capabilities.executions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      request_id TEXT NOT NULL,
      origin TEXT NOT NULL,
      app_id TEXT NOT NULL,
      capability TEXT NOT NULL,
      kind TEXT NOT NULL,
      destructive BOOLEAN NOT NULL DEFAULT false,
      actor_kind TEXT,
      actor_id UUID,
      user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      access_subject_type TEXT,
      access_subject_id UUID,
      status TEXT NOT NULL,
      error_code TEXT,
      input_meta JSONB,
      output_meta JSONB,
      idempotency_key TEXT,
      started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      completed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      duration_ms INTEGER NOT NULL DEFAULT 0,
      CONSTRAINT capabilities_executions_origin_check CHECK (origin IN ('assistant', 'mcp', 'http', 'app', 'choice')),
      CONSTRAINT capabilities_executions_kind_check CHECK (kind IN ('query', 'action')),
      CONSTRAINT capabilities_executions_actor_kind_check CHECK (actor_kind IS NULL OR actor_kind IN ('user', 'service_account', 'app')),
      CONSTRAINT capabilities_executions_subject_check CHECK (access_subject_type IS NULL OR access_subject_type IN ('user', 'service_account')),
      CONSTRAINT capabilities_executions_status_check CHECK (status IN ('succeeded', 'failed', 'denied', 'invalid_input', 'timed_out', 'rejected'))
    )
  `.simple();

  await sql`CREATE INDEX IF NOT EXISTS idx_capabilities_executions_started ON capabilities.executions(started_at DESC, id DESC)`.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_capabilities_executions_app_started
    ON capabilities.executions(app_id, started_at DESC, id DESC)
  `.simple();
  await sql`CREATE INDEX IF NOT EXISTS idx_capabilities_executions_request ON capabilities.executions(request_id)`.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_capabilities_executions_user_started
    ON capabilities.executions(user_id, started_at DESC, id DESC)
    WHERE user_id IS NOT NULL
  `.simple();

  await sql`ALTER TABLE capabilities.executions ADD COLUMN IF NOT EXISTS replayed BOOLEAN NOT NULL DEFAULT false`.simple();

  await sql`ALTER TABLE capabilities.executions ADD COLUMN IF NOT EXISTS invocation_id UUID`.simple();
  await sql`ALTER TABLE capabilities.executions ADD COLUMN IF NOT EXISTS parent_invocation_id UUID`.simple();
  await sql`ALTER TABLE capabilities.executions ADD COLUMN IF NOT EXISTS via_app_id TEXT`.simple();
  await sql`ALTER TABLE capabilities.executions ADD COLUMN IF NOT EXISTS actor_app_id TEXT`.simple();
  await sql`ALTER TABLE capabilities.executions ADD COLUMN IF NOT EXISTS actor_key_id UUID`.simple();

  await sql`DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'capabilities.executions'::regclass
      AND conname = 'capabilities_executions_actor_kind_check' AND position('''app''' in pg_get_constraintdef(oid)) = 0) THEN
      ALTER TABLE capabilities.executions DROP CONSTRAINT capabilities_executions_actor_kind_check;
      ALTER TABLE capabilities.executions ADD CONSTRAINT capabilities_executions_actor_kind_check
        CHECK (actor_kind IS NULL OR actor_kind IN ('user', 'service_account', 'app'));
    END IF;
  END $$`.simple();

  await sql`DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'capabilities.executions'::regclass
      AND conname = 'capabilities_executions_origin_check' AND position('''choice''' in pg_get_constraintdef(oid)) = 0) THEN
      ALTER TABLE capabilities.executions DROP CONSTRAINT capabilities_executions_origin_check;
      ALTER TABLE capabilities.executions ADD CONSTRAINT capabilities_executions_origin_check
        CHECK (origin IN ('assistant', 'mcp', 'http', 'app', 'choice'));
    END IF;
  END $$`.simple();

  // Platform-owned idempotency claims. One row per
  // (app, capability, principal, key); the dispatcher claims before it
  // forwards and resolves the row once the outcome is known. Response bodies
  // are retained only to replay a lost answer and expire with the claim.
  await sql`
    CREATE TABLE IF NOT EXISTS capabilities.idempotency_claims (
      app_id TEXT NOT NULL,
      capability TEXT NOT NULL,
      principal TEXT NOT NULL,
      key_hash TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      state TEXT NOT NULL,
      response_status INTEGER,
      response_body JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (app_id, capability, principal, key_hash),
      CONSTRAINT capabilities_claims_state_check CHECK (state IN ('in_flight', 'succeeded', 'uncertain'))
    )
  `.simple();
  // How much the first caller could do at most. A claim from before counts as unlimited, so a weaker caller never gets it.
  await addColumns(sql, "capabilities.idempotency_claims", { permission: "TEXT NOT NULL DEFAULT 'admin'" });
  await sql`CREATE INDEX IF NOT EXISTS idx_capabilities_claims_created ON capabilities.idempotency_claims(created_at)`.simple();

  // Former adapter routing metadata is never a source of authority. Actual shares
  // stay in auth.access and the target application's ordinary access junction.
  await sql`DROP TABLE IF EXISTS capabilities.code_access_grants`.simple();

  console.log("  ✓ capability execution history");
};
