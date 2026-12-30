import { sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import { buildConcurrentIndexesInBackground, type ConcurrentIndex } from "@k2b/cloud/services/concurrent-index";
import { addColumns, createIndexes } from "@k2b/cloud/services/migration-ddl";
import { migrateCodeRsqlNamespaces } from "@k2b/cloud/services/rsql-migration";
import type { SQL } from "bun";
import { CODE_PAGE_DERIVATION_VERSION } from "../../code/page-links";
import { migrateCodeActivity } from "./code-activity";
import { migrateUnusedCodeDatabases } from "./code-unused-databases";

/**
 * Each automation's newest result, one index step per automation whatever the history (`code.automation.list`). The
 * list works without it; it is built next to live run writes, never inside the migration's transaction.
 */
export const CODE_RUN_LATEST_INDEX: ConcurrentIndex = {
  name: "runs_entrypoint_latest",
  table: "code.runs",
  definition: "(code_id, entrypoint, created_at DESC) WHERE state NOT IN ('skipped', 'cancelled')",
};

/** Additive Core migration. Existing AI/Assistant and workflow data are untouched. */
export const migrate = async (db: SQL = sql): Promise<void> => {
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.code.migrate', 0))`;
    await tx`CREATE SCHEMA IF NOT EXISTS code`.simple();
    await tx`CREATE TABLE IF NOT EXISTS code.codes (
      id TEXT PRIMARY KEY CHECK (id ~ '^c_[a-z0-9]{4,16}$'),
      owner_kind TEXT NOT NULL CHECK (owner_kind IN ('person','resource','app')),
      owner_user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
      owner_type TEXT, owner_id TEXT, owner_app_id TEXT,
      title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
      service_account_id UUID UNIQUE REFERENCES auth.service_accounts(id) ON DELETE RESTRICT,
      state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','active','paused','deleting')),
      active_version_id UUID,
      created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CHECK ((owner_kind = 'person' AND owner_user_id IS NOT NULL AND owner_type IS NULL AND owner_id IS NULL AND owner_app_id IS NULL AND service_account_id IS NULL)
        OR (owner_kind = 'resource' AND owner_user_id IS NULL AND owner_type IS NOT NULL AND owner_id IS NOT NULL AND owner_app_id IS NULL AND service_account_id IS NOT NULL)
        OR (owner_kind = 'app' AND owner_user_id IS NULL AND owner_type IS NULL AND owner_id IS NULL AND owner_app_id IS NOT NULL AND service_account_id IS NOT NULL))
    )`.simple();
    // A Code's owner never changes (code.guard_identity), so a binding stays with the person who chose it.
    await tx`ALTER TABLE code.codes
      ADD COLUMN IF NOT EXISTS chat_conversation_id UUID CONSTRAINT codes_chat_binding_personal
        CHECK (chat_conversation_id IS NULL OR owner_kind = 'person'),
      ADD COLUMN IF NOT EXISTS chat_binding_revision INTEGER NOT NULL DEFAULT 0 CHECK(chat_binding_revision>=0)`.simple();
    await tx`CREATE UNIQUE INDEX IF NOT EXISTS codes_resource_owner ON code.codes(owner_type,owner_id) WHERE owner_kind = 'resource'`.simple();
    await tx`CREATE UNIQUE INDEX IF NOT EXISTS codes_app_owner ON code.codes(owner_app_id) WHERE owner_kind = 'app'`.simple();
    await tx`CREATE INDEX IF NOT EXISTS codes_person_owner ON code.codes(owner_user_id,id) WHERE owner_kind = 'person'`.simple();
    // Administration › Code lists all Code by title, one page at a time.
    // One row per automation, so the first deploy builds it once; later starts find it in the catalog and take no lock.
    await createIndexes(tx, "code.codes", [{ name: "codes_title_order", definition: "(lower(title), id)" }]);
    await createIndexes(tx, "code.codes", [
      { name: "codes_managed_overview", definition: "(id) WHERE owner_kind='resource' AND state<>'deleting'" },
    ]);
    await tx`CREATE TABLE IF NOT EXISTS code.databases (
      code_id TEXT PRIMARY KEY REFERENCES code.codes(id) ON DELETE CASCADE,
      namespace TEXT NOT NULL UNIQUE CHECK(namespace = 'code_' || code_id),
      connected BOOLEAN NOT NULL DEFAULT FALSE,
      server_url TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
    )`.simple();
    // Historical namespaces may have the largest previously supported quota; never undercount them.
    await tx`ALTER TABLE code.databases
      ADD COLUMN IF NOT EXISTS reserved_bytes BIGINT NOT NULL DEFAULT 1073741824 CHECK(reserved_bytes>0)`.simple();
    await tx`CREATE TABLE IF NOT EXISTS code.shares (
      code_id TEXT NOT NULL REFERENCES code.codes(id) ON DELETE CASCADE,
      access_id UUID NOT NULL UNIQUE REFERENCES auth.access(id) ON DELETE CASCADE,
      PRIMARY KEY (code_id,access_id)
    )`.simple();
    await tx`CREATE TABLE IF NOT EXISTS code.versions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(), code_id TEXT NOT NULL REFERENCES code.codes(id) ON DELETE CASCADE,
      number INTEGER NOT NULL CHECK (number > 0), source_files JSONB NOT NULL CHECK (jsonb_typeof(source_files) = 'object'),
      bundle TEXT NOT NULL, source_hash TEXT NOT NULL CHECK (source_hash ~ '^[a-f0-9]{64}$'),
      bundle_hash TEXT NOT NULL CHECK (bundle_hash ~ '^[a-f0-9]{64}$'),
      manifest JSONB CHECK (manifest IS NULL OR jsonb_typeof(manifest) = 'object'),
      source_bytes INTEGER NOT NULL CHECK (source_bytes >= 0), bundle_bytes INTEGER NOT NULL CHECK (bundle_bytes >= 0),
      created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (code_id,number), UNIQUE (id,code_id)
    )`.simple();
  });
  // Pool-level helpers own their bounded lock wait and retries, outside either schema transaction.
  await addColumns(db, "code.versions", { checked_pages: "JSONB" });
  await createIndexes(db, "code.versions", [
    {
      name: "versions_permission_history",
      definition: "USING gin ((manifest->'permissions') jsonb_path_ops)",
    },
    {
      name: `versions_unchecked_pages_v${CODE_PAGE_DERIVATION_VERSION}`,
      definition: `(id) WHERE (checked_pages->>'v') IS DISTINCT FROM '${CODE_PAGE_DERIVATION_VERSION}'`,
    },
  ]);
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.code.migrate', 0))`;
    await tx`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'code.codes'::regclass AND conname = 'codes_active_version_fk') THEN
        ALTER TABLE code.codes ADD CONSTRAINT codes_active_version_fk FOREIGN KEY(active_version_id,id)
          REFERENCES code.versions(id,code_id) ON DELETE SET NULL (active_version_id) DEFERRABLE INITIALLY DEFERRED;
      END IF;
    END $$`.simple();
    await tx`CREATE TABLE IF NOT EXISTS code.runs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(), code_id TEXT NOT NULL REFERENCES code.codes(id) ON DELETE CASCADE,
      version_id UUID NOT NULL, trigger TEXT NOT NULL CHECK (trigger IN ('manual','schedule','event','path')),
      entrypoint TEXT NOT NULL CHECK (char_length(entrypoint) BETWEEN 1 AND 512),
      state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','succeeded','failed','cancelled','skipped')),
      outcome TEXT CHECK (outcome IS NULL OR outcome ~ '^[a-z][a-z0-9_]{0,127}$'),
      input JSONB NOT NULL DEFAULT 'null'::jsonb, output JSON,
      payload_bytes INTEGER NOT NULL CHECK (payload_bytes BETWEEN 1 AND 32768),
      calls_limit INTEGER NOT NULL CHECK (calls_limit BETWEEN 1 AND 1000),
      generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0), lease_expires_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), started_at TIMESTAMPTZ, ended_at TIMESTAMPTZ,
      FOREIGN KEY (version_id,code_id) REFERENCES code.versions(id,code_id) ON DELETE CASCADE,
      CHECK ((state IN ('succeeded','failed','cancelled','skipped')) = (ended_at IS NOT NULL)),
      CHECK (ended_at IS NULL OR ended_at >= created_at),
      CHECK (octet_length(input::text) <= payload_bytes AND (output IS NULL OR octet_length(output::text) <= 262144))
    )`.simple();
    // Only digests, scoped to the run; bounded by its call budget and removed with run retention.
    await tx`ALTER TABLE code.runs ADD COLUMN IF NOT EXISTS console_output JSONB`.simple();
    await tx`CREATE TABLE IF NOT EXISTS code.file_redemptions (
      run_id UUID NOT NULL REFERENCES code.runs(id) ON DELETE CASCADE,
      digest TEXT NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
      PRIMARY KEY (run_id,digest)
    )`.simple();
    // The published inter-chat writer is gone. A message it accepted but never delivered fails
    // visibly with a reason instead of blocking the upgrade; its text stays readable.
    await tx`DO $$ BEGIN
      IF to_regclass('ai.inter_chat_messages') IS NOT NULL THEN
        UPDATE ai.inter_chat_messages SET status='failed',
          error='Not delivered: this release replaced chat-to-chat messages with ai.chat.send. Send it again.'
        WHERE status='pending';
      END IF;
    END $$`.simple();
    await tx`DO $$ BEGIN
      IF to_regclass('code.chat_deliveries') IS NOT NULL AND to_regclass('ai.messages') IS NOT NULL THEN
        UPDATE ai.messages SET meta=meta-'codeDelivery' WHERE meta ? 'codeDelivery';
      END IF;
    END $$`.simple();
    await tx`DROP TABLE IF EXISTS code.chat_deliveries`.simple();
    await tx`DROP TABLE IF EXISTS code.chat_runs`.simple();
    await tx`CREATE INDEX IF NOT EXISTS runs_code_history ON code.runs(code_id,created_at DESC,id DESC)`.simple();
    await tx`CREATE INDEX IF NOT EXISTS runs_retention ON code.runs(ended_at,id) WHERE ended_at IS NOT NULL`.simple();
    await tx`ALTER TABLE code.runs
      ADD COLUMN IF NOT EXISTS ai_reference_cost NUMERIC NOT NULL DEFAULT 0 CHECK (ai_reference_cost>=0),
      ADD COLUMN IF NOT EXISTS ai_reserved_cost NUMERIC NOT NULL DEFAULT 0 CHECK (ai_reserved_cost>=0),
      ADD COLUMN IF NOT EXISTS ai_budget_call INTEGER CHECK (ai_budget_call>0)`.simple();
    await tx`ALTER TABLE code.runs ADD COLUMN IF NOT EXISTS ai_budget_day DATE,
      ADD COLUMN IF NOT EXISTS ai_budget_owner_key TEXT`.simple();
    // Independent of run/Code deletion: deleting or recreating Code cannot replenish an owner's day.
    await tx`CREATE TABLE IF NOT EXISTS code.ai_daily_budget (
      day DATE NOT NULL, scope_kind TEXT NOT NULL CHECK (scope_kind IN ('code','owner')), scope_key TEXT NOT NULL,
      reference_cost NUMERIC NOT NULL DEFAULT 0 CHECK (reference_cost>=0), PRIMARY KEY(day,scope_kind,scope_key)
    )`.simple();
    // A deleted chat/Code cannot replenish its day. One turn keeps one reservation
    // across worker retries, suspension and compaction; unknown outcomes keep it spent.
    await tx`CREATE TABLE IF NOT EXISTS code.chat_turn_budgets (
      turn_id UUID PRIMARY KEY, code_id TEXT NOT NULL, owner_user_id UUID NOT NULL, owner_key TEXT NOT NULL,
      day DATE NOT NULL, reserved NUMERIC NOT NULL CHECK(reserved>=0), cost NUMERIC CHECK(cost>=0),
      model_profile_id TEXT NOT NULL, pricing JSONB, output_tokens INTEGER, context_window INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), settled_at TIMESTAMPTZ
    )`.simple();
    await tx`CREATE INDEX IF NOT EXISTS chat_turn_budgets_open ON code.chat_turn_budgets(created_at) WHERE settled_at IS NULL`.simple();
    await tx`CREATE INDEX IF NOT EXISTS chat_turn_budgets_retention ON code.chat_turn_budgets(settled_at,turn_id) WHERE settled_at IS NOT NULL`.simple();
    // A run keeps its origin as long as the failed run and the person's account exist.
    await tx`ALTER TABLE code.runs ADD COLUMN IF NOT EXISTS rerun_of UUID REFERENCES code.runs(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS rerun_by UUID REFERENCES auth.users(id) ON DELETE SET NULL`.simple();
    await tx`CREATE INDEX IF NOT EXISTS runs_rerun_of ON code.runs(rerun_of) WHERE rerun_of IS NOT NULL`.simple();
    // Expand only: old runs remain unclassified; never guess from historical error strings.
    await tx`ALTER TABLE code.runs ADD COLUMN IF NOT EXISTS first_refused_call_ordinal INTEGER
      CHECK (first_refused_call_ordinal > 0)`.simple();
    // The service account of the event that started the run, beside its input.
    await addColumns(tx, "code.runs", { event_service_account_id: "UUID" });
    // json preserves exact result text: no exponent expansion or separator whitespace beyond CAPABILITY_MAX_RESULT_BYTES.
    await tx`CREATE TABLE IF NOT EXISTS code.calls (
      run_id UUID NOT NULL REFERENCES code.runs(id) ON DELETE CASCADE, ordinal INTEGER NOT NULL CHECK (ordinal > 0),
      kind TEXT NOT NULL CHECK (kind IN ('query','action')), call JSONB NOT NULL CHECK (jsonb_typeof(call) = 'object'), result JSON,
      state TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running','succeeded','failed')),
      started_at TIMESTAMPTZ NOT NULL DEFAULT now(), ended_at TIMESTAMPTZ,
      PRIMARY KEY(run_id,ordinal), CHECK ((state = 'running') = (ended_at IS NULL))
    )`.simple();
    await tx`ALTER TABLE code.calls ADD COLUMN IF NOT EXISTS refusal_kind TEXT`.simple();
    await tx`ALTER TABLE code.calls DROP CONSTRAINT IF EXISTS calls_refusal_kind_check`.simple();
    await tx`ALTER TABLE code.calls ADD CONSTRAINT calls_refusal_kind_check
      CHECK (refusal_kind IN ('target_refused','policy','approval','app_not_allowed','bridge'))`.simple();
    // These are observations, not steps: no replay keys or resume positions.
    await tx`CREATE OR REPLACE FUNCTION code.guard_call() RETURNS TRIGGER AS $$
    DECLARE run code.runs;
    BEGIN
      SELECT * INTO run FROM code.runs WHERE id = NEW.run_id FOR UPDATE;
      -- The owning run is authoritative; this projection indexes recent confirmed effects per Code.
      NEW.code_id := run.code_id;
      IF NEW.ordinal > run.calls_limit OR octet_length(NEW.call::text) > run.payload_bytes OR COALESCE(octet_length(NEW.result::text),0) > 262144 THEN
        RAISE EXCEPTION 'code call storage limit' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`.simple();
    await tx`CREATE OR REPLACE FUNCTION code.guard_version_update() RETURNS TRIGGER AS $$
    BEGIN
      -- Only missing/outdated derived metadata may change; executable evidence remains immutable.
      IF OLD.checked_pages->>'v' IS DISTINCT FROM TG_ARGV[0] AND NEW.checked_pages->>'v'=TG_ARGV[0]
        AND (to_jsonb(NEW) - 'checked_pages') = (to_jsonb(OLD) - 'checked_pages') THEN RETURN NEW; END IF;
      -- FK erasure of attribution is the sole allowed update; the executable snapshot never changes.
      IF NEW.created_by IS NULL AND (to_jsonb(NEW) - 'created_by') = (to_jsonb(OLD) - 'created_by') THEN RETURN NEW; END IF;
      RAISE EXCEPTION 'code versions are immutable' USING ERRCODE = '55000';
    END $$ LANGUAGE plpgsql`.simple();
    await tx`CREATE OR REPLACE FUNCTION code.guard_identity() RETURNS TRIGGER AS $$
    BEGIN
      IF (NEW.id,NEW.owner_kind,NEW.owner_user_id,NEW.owner_type,NEW.owner_id,NEW.owner_app_id,NEW.service_account_id)
        IS DISTINCT FROM (OLD.id,OLD.owner_kind,OLD.owner_user_id,OLD.owner_type,OLD.owner_id,OLD.owner_app_id,OLD.service_account_id) THEN
        RAISE EXCEPTION 'code identity is immutable' USING ERRCODE = '55000';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`.simple();
    await tx`CREATE OR REPLACE FUNCTION code.guard_account() RETURNS TRIGGER AS $$
    BEGIN
      IF NEW.service_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth.service_accounts WHERE id = NEW.service_account_id
        AND kind = 'code' AND name = CASE WHEN NEW.owner_kind = 'app' THEN 'code:app:' || NEW.owner_app_id ELSE 'code:' || NEW.owner_type || ':' || NEW.owner_id END) THEN
        RAISE EXCEPTION 'invalid code account' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`.simple();
    // A Core from before inserts the account without its Code, so the Code ties the two here. Such a Core writes its own text
    // of the function above again at every start, so this has a name of its own.
    await tx`CREATE OR REPLACE FUNCTION code.tie_account() RETURNS TRIGGER AS $$
    BEGIN
      UPDATE auth.service_accounts SET managed_by_app = 'core', managed_for_type = 'core.code', managed_for_id = NEW.id
        WHERE id = NEW.service_account_id AND kind = 'code' AND managed_by_app IS NULL;
      IF NOT EXISTS (SELECT 1 FROM auth.service_accounts WHERE id = NEW.service_account_id AND managed_for_type = 'core.code'
        AND managed_for_id = NEW.id) THEN
        RAISE EXCEPTION 'invalid code account' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`.simple();
    await tx`CREATE OR REPLACE FUNCTION code.cleanup_deleted_code() RETURNS TRIGGER AS $$
    BEGIN
      DELETE FROM auth.service_accounts WHERE id = OLD.service_account_id;
      RETURN OLD;
    END $$ LANGUAGE plpgsql`.simple();
    // A removed junction erases its owned access entry; the code AFTER DELETE trigger erases its account.
    await tx`CREATE OR REPLACE FUNCTION code.cleanup_access() RETURNS TRIGGER AS $$
    BEGIN DELETE FROM auth.access WHERE id = OLD.access_id; RETURN OLD; END $$ LANGUAGE plpgsql`.simple();
    await tx`CREATE OR REPLACE FUNCTION code.guard_version_delete() RETURNS TRIGGER AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM code.codes WHERE id = OLD.code_id) THEN
        RAISE EXCEPTION 'delete the owning code instead of an immutable version' USING ERRCODE = '55000';
      END IF;
      RETURN OLD;
    END $$ LANGUAGE plpgsql`.simple();
    await tx
      .unsafe(`CREATE OR REPLACE TRIGGER immutable_version BEFORE UPDATE ON code.versions
      FOR EACH ROW EXECUTE FUNCTION code.guard_version_update('${CODE_PAGE_DERIVATION_VERSION}')`)
      .simple();
    await tx`
        CREATE OR REPLACE TRIGGER immutable_identity BEFORE UPDATE ON code.codes FOR EACH ROW EXECUTE FUNCTION code.guard_identity();
        CREATE OR REPLACE TRIGGER valid_account BEFORE INSERT ON code.codes FOR EACH ROW EXECUTE FUNCTION code.guard_account();
        CREATE OR REPLACE TRIGGER valid_account_tied BEFORE INSERT ON code.codes FOR EACH ROW
          WHEN (NEW.service_account_id IS NOT NULL) EXECUTE FUNCTION code.tie_account();
        CREATE OR REPLACE TRIGGER deleted_code AFTER DELETE ON code.codes FOR EACH ROW EXECUTE FUNCTION code.cleanup_deleted_code();
        CREATE OR REPLACE TRIGGER deleted_access AFTER DELETE ON code.shares FOR EACH ROW EXECUTE FUNCTION code.cleanup_access();
        CREATE OR REPLACE TRIGGER bounded_call BEFORE INSERT OR UPDATE ON code.calls FOR EACH ROW EXECUTE FUNCTION code.guard_call();
        CREATE OR REPLACE TRIGGER immutable_version_delete BEFORE DELETE ON code.versions FOR EACH ROW EXECUTE FUNCTION code.guard_version_delete();
    `.simple();
    // Activation also runs without the optional version-review schema, so the base owns this function.
    // Invalidate the submitting person's card in the same transaction, independently of chat receipts.
    // A database without AI has no such viewers.
    await tx`CREATE OR REPLACE FUNCTION code.enqueue_card_live(p_user_id UUID,p_code_id TEXT,p_domains TEXT[]) RETURNS void AS $$
    BEGIN
      IF p_user_id IS NULL OR to_regclass('ai.conversations') IS NULL THEN RETURN; END IF;
      PERFORM events.enqueue(gen_random_uuid(),'core','live','u:' || p_user_id::text,
        jsonb_build_object('v',1,'k','u:' || p_user_id::text,'d',jsonb_build_object(
          'type','ai.invalidated','changeId',gen_random_uuid(),'conversationId',NULL,'projectId',NULL,
          'codeId',p_code_id,'domains',to_jsonb(p_domains),
          'at',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))));
    END $$ LANGUAGE plpgsql`.simple();
    await tx`CREATE OR REPLACE FUNCTION code.version_card_live() RETURNS TRIGGER AS $$
    BEGIN
      -- Decisions and withdrawals carry only version_id; activations carry both IDs.
      -- One indexed lookup supplies the author and Code for every attached table.
      PERFORM code.enqueue_card_live(v.created_by,v.code_id,ARRAY['code-versions']::text[])
        FROM code.versions v WHERE v.id=NEW.version_id;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`.simple();
    await tx`ALTER TABLE code.codes ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS activated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL`.simple();
    await tx`CREATE OR REPLACE FUNCTION code.record_pause_time() RETURNS TRIGGER AS $$
    BEGIN
      IF NEW.state='paused' AND OLD.state IS DISTINCT FROM 'paused' THEN NEW.paused_at := now();
      ELSIF NEW.state<>'paused' THEN NEW.paused_at := NULL;
      ELSE NEW.paused_at := OLD.paused_at;
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`.simple();
    await tx`CREATE OR REPLACE TRIGGER record_pause_time BEFORE UPDATE ON code.codes
      FOR EACH ROW EXECUTE FUNCTION code.record_pause_time()`.simple();
    await migrateUnusedCodeDatabases(tx);
    await migrateCodeRsqlNamespaces(tx);
    await migrateCodeActivity(tx);
  });
  // Code that a Core from before added while this one started; from here on the trigger ties each new one. Outside the
  // transaction above: its table locks and a row of an account that a writer holds would wait for each other.
  await db`UPDATE auth.service_accounts account SET managed_by_app = 'core', managed_for_type = 'core.code', managed_for_id = c.id
    FROM code.codes c WHERE c.service_account_id = account.id AND account.kind = 'code' AND account.managed_by_app IS NULL`;
};

/**
 * Starts the `code.runs` background index builds. Core calls it after its last startup migration, never from
 * `migrate`: later steps (code-scheduling, code-live, code-activity, and another `migrate`) change `code.runs` with
 * table locks, and a build running beside them deadlocks (it waits for their transactions, they wait for its lock).
 */
export const buildCodeRunIndexesInBackground = (db: SQL = sql) =>
  buildConcurrentIndexesInBackground([CODE_RUN_LATEST_INDEX], { db, log: logger("core:code"), purpose: "newest run per automation" });
