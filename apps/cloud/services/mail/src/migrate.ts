/**
 * Mail owns everything in the `mail` schema. `src/schema.sql` is its baseline:
 * a fresh installation runs that file once inside one transaction and records
 * version 1 (`baseline`) in `mail.schema_migrations`. Objects added after the
 * baseline live in `applyAdditions` below or the background index builders.
 * Incompatible additions also record a schema marker that excludes older images.
 *
 * The historical 1..126 migration chain was collapsed into that baseline before
 * Mail was first deployed. That history remains unsupported; an unknown newer
 * history is also refused without altering its data or suggesting a schema reset.
 */
import { sql } from "@k2b/cloud";
import { migrateWorkflowAi } from "@k2b/cloud/ai/tasks";
import { logger } from "@k2b/cloud/services";
import {
  buildConcurrentIndexesInBackground,
  CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS,
  type ConcurrentIndex,
  ensureConcurrentIndexes,
} from "@k2b/cloud/services/concurrent-index";
import { addColumns, createIndexes, withTableLock } from "@k2b/cloud/services/migration-ddl";
import automationLogSchema from "./automation-log-schema.sql" with { type: "text" };
import { indexBuildMutex, MAIL_INDEX_SERIALIZATION_KEY } from "./index-build-serialization";
import { MESSAGE_REPAIR_INDEXES } from "./message-repair-indexes";
import { migrateAiDailyBudget } from "./migrate-ai-daily-budget";
import {
  migrateReplyDrafts,
  REPLY_DRAFT_MIGRATION_NAME,
  REPLY_DRAFT_MIGRATION_VERSION,
  type ReplyDraftMigrationResult,
} from "./migrate-reply-drafts";
import baselineSchema from "./schema.sql" with { type: "text" };
import { MAIL_ACTIVITY_FEED_ACTIONS } from "./service/activity-feed";
import { migrateAttachmentFiles } from "./service/attachment-file-index";
import { addMailBlobStorage, OBJECT_STORAGE_NAME, OBJECT_STORAGE_VERSION } from "./service/blob-storage-schema";
import { addCompactSources } from "./service/compact-source-migrate";
import {
  INTERNAL_NOTES_NAME,
  INTERNAL_NOTES_VERSION,
  migrateConversationSummaries,
  migrateInternalNotes,
  SUMMARY_ENTRIES_NAME,
  SUMMARY_ENTRIES_VERSION,
} from "./service/conversation-summary-migrate";
import { migrateRoomAccessEvents, ROOM_ACCESS_INDEXES } from "./service/room-access-events";
import { MAIL_RULE_RETIREMENT_NAME, MAIL_RULE_RETIREMENT_VERSION, retireMailRules } from "./service/rule-retirement-migrate";
import { migrateSourceNames } from "./service/source-names-migrate";
import { ensureMailWorkflowEffectOrderSchema } from "./service/workflow-effect-order-schema";
import { migrateWorkspacePreferences } from "./service/workspace-preferences-migrate";

type SqlClient = typeof sql;

const BASELINE_VERSION = 1;
const BASELINE_NAME = "baseline";
// Schema compatibility marker, independent of Cloud release/package versions.
const PRINCIPAL_ASSIGNEES_VERSION = 2;
const PRINCIPAL_ASSIGNEES_NAME = "principal_assignees";
// Older images would recreate the one-suggestion-per-conversation index and fail on per-author suggestions.
const SUGGESTIONS_PER_AUTHOR_VERSION = 3;
const SUGGESTIONS_PER_AUTHOR_NAME = "suggestions_per_author";
// Earlier Code-branch images recorded rules_retired at 3 and suggestions_per_author at 4, which F6 owns.
// Accept that history and move both markers to the released numbering without changing applied_at.
const LEGACY_RULE_RETIREMENT_VERSION = 3;
const LEGACY_SUGGESTIONS_PER_AUTHOR_VERSION = 4;

const MIGRATION_LOCK_KEY = "cloud.mail.migrations";
const log = logger("mail:migrate");

// Direct entry for maintenance and integration tests; startup uses the tracked background builder below.
export const buildMessageRepairIndexes = (db: SqlClient = sql) =>
  ensureConcurrentIndexes(MESSAGE_REPAIR_INDEXES, {
    db,
    log,
    purpose: "Mail message repair",
    serializationKey: MAIL_INDEX_SERIALIZATION_KEY,
  });

/** Refuse unsupported legacy or newer schemas before any additions replace shared functions. */
const assertSupportedSchema = (applied: readonly { version: number; name: string }[]): void => {
  if (applied.length === 0) return;
  const baseline = applied.some((row) => row.version === BASELINE_VERSION && row.name === BASELINE_NAME);
  const foreign = applied.filter(
    (row) =>
      !(row.version === OBJECT_STORAGE_VERSION && row.name === OBJECT_STORAGE_NAME) &&
      !(row.version === INTERNAL_NOTES_VERSION && row.name === INTERNAL_NOTES_NAME) &&
      !(row.version === SUMMARY_ENTRIES_VERSION && row.name === SUMMARY_ENTRIES_NAME) &&
      !(row.version === BASELINE_VERSION && row.name === BASELINE_NAME) &&
      !(row.version === PRINCIPAL_ASSIGNEES_VERSION && row.name === PRINCIPAL_ASSIGNEES_NAME) &&
      !(row.version === SUGGESTIONS_PER_AUTHOR_VERSION && row.name === SUGGESTIONS_PER_AUTHOR_NAME) &&
      !(row.version === REPLY_DRAFT_MIGRATION_VERSION && row.name === REPLY_DRAFT_MIGRATION_NAME) &&
      !(row.version === MAIL_RULE_RETIREMENT_VERSION && row.name === MAIL_RULE_RETIREMENT_NAME) &&
      !(row.version === LEGACY_RULE_RETIREMENT_VERSION && row.name === MAIL_RULE_RETIREMENT_NAME) &&
      !(row.version === LEGACY_SUGGESTIONS_PER_AUTHOR_VERSION && row.name === SUGGESTIONS_PER_AUTHOR_NAME),
  );
  if (baseline && foreign.length === 0) return;
  const versions = applied.map((row) => `${row.version} (${row.name})`).join(", ");
  throw new Error(
    `This Mail image does not support the database's schema history: ${versions}. ` +
      "Use an image compatible with this schema, or restore a pre-upgrade backup for rollback. " +
      "Do not remove migration markers or reset the database to bypass this check.",
  );
};

const applyBaseline = async (tx: SqlClient): Promise<void> => {
  await tx`CREATE SCHEMA IF NOT EXISTS mail`;
  await tx`
    CREATE TABLE IF NOT EXISTS mail.schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  const applied = await tx<{ version: number; name: string }[]>`
    SELECT version, name FROM mail.schema_migrations ORDER BY version
  `;
  assertSupportedSchema(applied);
  // Vacate 3 first; names are unique, so each move touches at most the one legacy row. Both
  // moves finish before F6 reads marker 4.
  await tx`UPDATE mail.schema_migrations SET version = ${MAIL_RULE_RETIREMENT_VERSION}
    WHERE version = ${LEGACY_RULE_RETIREMENT_VERSION} AND name = ${MAIL_RULE_RETIREMENT_NAME}`;
  await tx`UPDATE mail.schema_migrations SET version = ${SUGGESTIONS_PER_AUTHOR_VERSION}
    WHERE version = ${LEGACY_SUGGESTIONS_PER_AUTHOR_VERSION} AND name = ${SUGGESTIONS_PER_AUTHOR_NAME}`;
  if (applied.length > 0) return;
  await tx.unsafe(baselineSchema).simple();
  await tx`
    INSERT INTO mail.schema_migrations (version, name)
    VALUES (${BASELINE_VERSION}, ${BASELINE_NAME})
  `;
};

/**
 * Objects added after the baseline. Every statement is idempotent and runs on
 * each start. Compatible additions need no ledger row; incompatible changes
 * record a marker in this same transaction, so older images refuse startup.
 */
const applyAdditions = async (tx: SqlClient): Promise<void> => {
  await tx`ALTER TABLE mail.remote_resources ADD COLUMN IF NOT EXISTS sync_state jsonb NULL
    CONSTRAINT remote_resources_sync_state_check CHECK (sync_state IS NULL OR jsonb_typeof(sync_state) = 'object')`.simple();
  await tx`ALTER TABLE mail.binding_folder_refs ADD COLUMN IF NOT EXISTS remote_folder_id text`.simple();
  // Replace only the predecessor's CHECK, leaving already upgraded definitions untouched.
  await tx`DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'mail.provider_connections'::regclass
      AND conname = 'provider_connections_connector_kind_check'
      AND pg_get_constraintdef(oid) = 'CHECK ((connector_kind = ''imap_smtp''::text))') THEN
      ALTER TABLE mail.provider_connections DROP CONSTRAINT provider_connections_connector_kind_check;
      ALTER TABLE mail.provider_connections ADD CONSTRAINT provider_connections_connector_kind_check
        CHECK (connector_kind IN ('imap_smtp', 'jmap')) NOT VALID;
    END IF;
  END $$`.simple();
  await tx`DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'mail.remote_resources'::regclass
      AND conname = 'remote_resources_connector_kind_check'
      AND pg_get_constraintdef(oid) = 'CHECK ((connector_kind = ''imap_smtp''::text))') THEN
      ALTER TABLE mail.remote_resources DROP CONSTRAINT remote_resources_connector_kind_check;
      ALTER TABLE mail.remote_resources ADD CONSTRAINT remote_resources_connector_kind_check
        CHECK (connector_kind IN ('imap_smtp', 'jmap')) NOT VALID;
    END IF;
  END $$`.simple();
  // Nullable metadata-only addition: no default, backfill or table scan.
  await tx`ALTER TABLE mail.provider_connections ADD COLUMN IF NOT EXISTS jmap_detected boolean`.simple();
  // The operator-approved JMAP origin, the only one that receives the credentials. Same kind of addition.
  await tx`ALTER TABLE mail.provider_connections ADD COLUMN IF NOT EXISTS jmap_origin text`.simple();
  await tx`ALTER TABLE mail.schema_migrations ADD COLUMN IF NOT EXISTS details jsonb NOT NULL DEFAULT '{}'`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS consolidated_count integer NOT NULL DEFAULT 0`.simple();
  // Avoid validating a new CHECK while the column-addition transaction holds ACCESS EXCLUSIVE.
  await tx`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'mail.drafts'::regclass AND conname = 'drafts_consolidated_count_check') THEN
      ALTER TABLE mail.drafts ADD CONSTRAINT drafts_consolidated_count_check CHECK (consolidated_count >= 0) NOT VALID;
    END IF;
  END $$`.simple();
  // Coverage proofs are retention bookkeeping, not a draft edit. Compare the whole typed row with only
  // that proof masked, so a simultaneous content/state change still touches updated_at and new columns
  // keep their ordinary timestamp semantics without maintaining a second column list.
  await tx`CREATE OR REPLACE FUNCTION mail.touch_draft_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE previous mail.drafts;
    BEGIN
      IF NEW.doc_idle_through IS DISTINCT FROM OLD.doc_idle_through THEN
        previous := OLD;
        previous.doc_idle_through := NEW.doc_idle_through;
        IF NEW IS NOT DISTINCT FROM previous THEN RETURN NEW; END IF;
      END IF;
      NEW.updated_at = now();
      RETURN NEW;
    END; $$`.simple();
  await tx`CREATE OR REPLACE TRIGGER drafts_touch_updated_at BEFORE UPDATE ON mail.drafts
    FOR EACH ROW EXECUTE FUNCTION mail.touch_draft_updated_at()`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS content_edited_at timestamptz`.simple();
  await tx`ALTER TABLE mail.draft_attachments ADD COLUMN IF NOT EXISTS forwarded_source_message_id uuid`.simple();
  await tx`ALTER TABLE mail.draft_attachments ADD COLUMN IF NOT EXISTS copied_source_message_id uuid`.simple();
  // A restored copy keeps where its files came from, so the policy that closes a source message still applies to them.
  await addColumns(tx, "mail.draft_recovery_attachments", { copied_source_message_id: "uuid" });
  await addColumns(tx, "mail.draft_recovery_copies", {
    refused_device_input: "boolean NOT NULL DEFAULT false",
    opened_draft_id: "uuid",
  });
  await tx`CREATE TABLE IF NOT EXISTS mail.reply_draft_retirements (
    draft_id uuid PRIMARY KEY REFERENCES mail.drafts(id) ON DELETE CASCADE)`.simple();
  await tx`CREATE OR REPLACE FUNCTION mail.touch_draft_attachment_edit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      UPDATE mail.drafts SET content_edited_at = now() WHERE id = NEW.draft_id;
      RETURN NEW;
    END; $$`.simple();
  await tx`CREATE OR REPLACE TRIGGER draft_attachments_content_edit AFTER INSERT OR UPDATE OF removed_at ON mail.draft_attachments
    FOR EACH ROW EXECUTE FUNCTION mail.touch_draft_attachment_edit()`.simple();
  await tx`CREATE OR REPLACE FUNCTION mail.touch_draft_content_edited_at() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF ROW(NEW.intent, NEW.sender_identity_id, NEW.signature_template_id, NEW.to_addresses, NEW.cc_addresses, NEW.bcc_addresses, NEW.subject, NEW.body_markdown, NEW.body_format, NEW.priority, NEW.request_delivery_receipt, NEW.request_read_receipt, NEW.quote_source, NEW.quote_locale, NEW.quote_time_zone) IS DISTINCT FROM
        ROW(OLD.intent, OLD.sender_identity_id, OLD.signature_template_id, OLD.to_addresses, OLD.cc_addresses, OLD.bcc_addresses, OLD.subject, OLD.body_markdown, OLD.body_format, OLD.priority, OLD.request_delivery_receipt, OLD.request_read_receipt, OLD.quote_source, OLD.quote_locale, OLD.quote_time_zone) THEN NEW.content_edited_at = now(); END IF;
      RETURN NEW;
    END; $$`.simple();
  await tx`CREATE OR REPLACE TRIGGER drafts_touch_content_edited_at BEFORE UPDATE ON mail.drafts
    FOR EACH ROW EXECUTE FUNCTION mail.touch_draft_content_edited_at()`.simple();
  await tx`ALTER TABLE mail.draft_attachment_uploads ADD COLUMN IF NOT EXISTS capability_revision bigint`;
  await tx`ALTER TABLE mail.draft_attachment_uploads ADD COLUMN IF NOT EXISTS capability_write_started boolean NOT NULL DEFAULT false`;
  // One checkpoint per folder lets waiting sync commands finish without retaining empty runs.
  await tx`ALTER TABLE mail.folders ADD COLUMN IF NOT EXISTS last_sync_snapshot jsonb`;
  // The current reservation belongs to the fenced resource. Quiet runs never acquire
  // rows or index entries in diagnostic history. No rewrite of existing runs.
  await addColumns(tx, "mail.remote_resources", {
    sync_run_id: "uuid",
    sync_run_binding_id: "uuid",
    sync_run_folder_id: "uuid",
    sync_run_kind: "text",
    sync_run_started_at: "timestamptz",
    sync_recovery_pending: "boolean",
  });
  await addColumns(tx, "mail.folders", { sync_recovery_pending: "boolean" });
  // NULL on upgrade asks the first fenced commit to consult the previous history once.
  await tx`ALTER TABLE mail.folders ALTER COLUMN sync_recovery_pending SET DEFAULT false`;
  await tx`ALTER TABLE mail.remote_resources ALTER COLUMN sync_recovery_pending SET DEFAULT false`;
  await tx`CREATE OR REPLACE VIEW mail.active_sync_runs AS
    SELECT sync_run_id AS id, id AS remote_resource_id, sync_run_binding_id AS binding_id,
      current_fence_token AS fence_token, sync_generation AS generation,
      sync_run_kind AS kind, 'running'::text AS state,
      jsonb_strip_nulls(jsonb_build_object('folderId', sync_run_folder_id)) AS stats,
      NULL::text AS error_code, sync_run_started_at AS started_at, NULL::timestamptz AS finished_at
    FROM mail.remote_resources WHERE sync_run_id IS NOT NULL`.simple();
  await tx`CREATE OR REPLACE VIEW mail.sync_activity AS
    SELECT id, remote_resource_id, binding_id, fence_token, generation, kind, state, stats, error_code, started_at, finished_at
      FROM mail.sync_runs
    UNION ALL SELECT * FROM mail.active_sync_runs`.simple();
  // A generation change, including one made by a previous version, invalidates a
  // running claim. Archive it from OLD while the same row is locked.
  await tx`CREATE OR REPLACE FUNCTION mail.supersede_sync_claim() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE cancelled boolean := NEW.status = 'paused';
    BEGIN
      INSERT INTO mail.sync_runs
        (id, remote_resource_id, binding_id, fence_token, generation, kind, state, stats, error_code, error_message, started_at, finished_at)
      VALUES (OLD.sync_run_id, OLD.id, OLD.sync_run_binding_id, OLD.current_fence_token, OLD.sync_generation,
        OLD.sync_run_kind, CASE WHEN cancelled THEN 'cancelled' ELSE 'stale_fence' END,
        jsonb_strip_nulls(jsonb_build_object('folderId', OLD.sync_run_folder_id)),
        CASE WHEN cancelled THEN NEW.last_error_code ELSE 'STALE_SYNC_FENCE' END,
        CASE WHEN cancelled THEN NEW.last_error_message END, OLD.sync_run_started_at, now());
      IF OLD.sync_run_id = NEW.sync_run_id THEN
        NEW.sync_run_id := NULL;
        NEW.sync_run_binding_id := NULL;
        NEW.sync_run_folder_id := NULL;
        NEW.sync_run_kind := NULL;
        NEW.sync_run_started_at := NULL;
      END IF;
      RETURN NEW;
    END; $$`.simple();
  await tx`CREATE OR REPLACE TRIGGER supersede_sync_claim BEFORE UPDATE OF sync_generation, current_fence_token
    ON mail.remote_resources FOR EACH ROW WHEN (OLD.sync_run_id IS NOT NULL AND
      (OLD.sync_generation <> NEW.sync_generation OR OLD.current_fence_token <> NEW.current_fence_token))
    EXECUTE FUNCTION mail.supersede_sync_claim()`.simple();
  await tx`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'mail' AND table_name = 'drafts' AND column_name = 'adopted_at') THEN
      -- Earlier editor attribution cannot prove that a draft has never been edited by a person.
      -- A temporary default marks existing rows without rewriting content or firing edit triggers.
      ALTER TABLE mail.drafts ADD COLUMN adopted_at timestamptz DEFAULT now();
      ALTER TABLE mail.drafts ALTER COLUMN adopted_at DROP DEFAULT;
    END IF;
  END $$`.simple();
  // Retain the historical compatibility marker; F6 replaces the per-author slot index.
  await tx`INSERT INTO mail.schema_migrations (version, name)
    VALUES (${SUGGESTIONS_PER_AUTHOR_VERSION}, ${SUGGESTIONS_PER_AUTHOR_NAME}) ON CONFLICT (version) DO NOTHING`;
  await tx`CREATE TABLE IF NOT EXISTS mail.draft_suggestion_requests (
    mailbox_id uuid NOT NULL REFERENCES mail.mailboxes(id) ON DELETE CASCADE,
    service_account_id uuid NOT NULL,
    idempotency_key uuid NOT NULL,
    request_hash text NOT NULL,
    draft_id uuid NOT NULL REFERENCES mail.drafts(id) ON DELETE CASCADE,
    PRIMARY KEY (mailbox_id, service_account_id, idempotency_key)
  )`.simple();
  // Before suggestions were per author, a second account's creation key could map to another account's draft.
  // Such a key now creates the caller's own suggestion; its stale mapping would block that.
  await tx`DELETE FROM mail.draft_suggestion_requests request USING mail.drafts d
    WHERE d.id = request.draft_id AND (d.author_kind <> 'service_account' OR d.author_id <> request.service_account_id)`.simple();
  // Scheduling state and the latest timing sample stay bounded to one row per mailbox.
  await tx`
    CREATE TABLE IF NOT EXISTS mail.hydration_work (
      mailbox_id uuid PRIMARY KEY REFERENCES mail.mailboxes(id) ON DELETE CASCADE,
      job_id uuid,
      delivery_id text,
      queued_at timestamptz,
      requested_again_at timestamptz,
      retry_requested boolean NOT NULL DEFAULT false,
      retry_bodies boolean NOT NULL DEFAULT false,
      foreground_requested boolean NOT NULL DEFAULT false,
      foreground_bodies boolean NOT NULL DEFAULT false,
      started_at timestamptz,
      published_at timestamptz,
      queue_wait_ms bigint,
      lease_wait_ms bigint,
      batch_ms bigint,
      batch_finished_at timestamptz
    )
  `.simple();
  await tx`
    CREATE INDEX IF NOT EXISTS hydration_work_unpublished_idx ON mail.hydration_work (queued_at, mailbox_id)
    WHERE job_id IS NOT NULL AND published_at IS NULL
  `.simple();
  await addColumns(tx, "mail.hydration_work", { probe: "jsonb" });
  await tx`ALTER TABLE mail.mailboxes ADD COLUMN IF NOT EXISTS draft_edit_mode text NOT NULL DEFAULT 'shared'
    CHECK (draft_edit_mode IN ('lock', 'shared'))`.simple();
  await tx`ALTER TABLE mail.mailboxes ALTER COLUMN draft_edit_mode SET DEFAULT 'shared'`.simple();
  await tx`ALTER TABLE mail.mailboxes ADD COLUMN IF NOT EXISTS draft_edit_mode_explicit boolean NOT NULL DEFAULT false`.simple();
  // Compatible rollout progress must not exclude older images via schema_migrations.
  await tx`CREATE TABLE IF NOT EXISTS mail.shared_drafts_default_migration (
    name text PRIMARY KEY CHECK (name = 'shared_drafts_default'), details jsonb NOT NULL
  )`.simple();
  // Existing drafts retain their mode; mailbox switches affect only new user drafts.
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS edit_mode text NOT NULL DEFAULT 'lock'
    CHECK (edit_mode IN ('lock', 'shared'))`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS doc_generation bigint NOT NULL DEFAULT 1
    CHECK (doc_generation > 0)`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS doc_state bytea`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS doc_cursor text`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS doc_seq bigint`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS doc_idle_through bigint`.simple();
  await tx`CREATE INDEX IF NOT EXISTS drafts_document_coverage_idx ON mail.drafts
    (GREATEST(COALESCE(doc_seq, 0), COALESCE(doc_idle_through, 0)), id)
    WHERE state NOT IN ('sent', 'discarded') AND (doc_state IS NOT NULL OR edit_mode = 'shared')`.simple();
  await tx`CREATE TABLE IF NOT EXISTS mail.draft_document_log_policy (
    log_id text PRIMARY KEY, recovered_at timestamptz NOT NULL DEFAULT now()
  )`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS doc_history_complete boolean NOT NULL DEFAULT true`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS doc_frozen_cursor text`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS doc_frozen_state bytea`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS doc_frozen_generation bigint`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS doc_frozen_revision bigint`.simple();
  // Revision writers need the exact identities they read, including deletes.
  // A cursor alone cannot reconstruct an earlier state from a newer GC snapshot.
  await tx`CREATE TABLE IF NOT EXISTS mail.draft_document_revisions (
    draft_id uuid NOT NULL REFERENCES mail.drafts(id) ON DELETE CASCADE,
    generation bigint NOT NULL CHECK (generation > 0),
    revision bigint NOT NULL CHECK (revision > 0),
    state bytea NOT NULL,
    cursor text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (draft_id, generation, revision)
  )`.simple();
  // Historical exact bases share the browser's two-envelope pending budget:
  // 2 * 8,000,000 base64 characters * 3/4 = 12,000,000 raw Yjs bytes.
  // Required current/frozen bases are additional pinned state. Enforce here
  // so attachment-only revisions and generation resets obey the same policy.
  await tx`CREATE OR REPLACE FUNCTION mail.trim_draft_document_revisions(target uuid)
    RETURNS void LANGUAGE plpgsql AS $$
    DECLARE current_draft mail.drafts%ROWTYPE;
    BEGIN
      SELECT * INTO current_draft FROM mail.drafts WHERE id = target FOR UPDATE;
      IF NOT FOUND THEN RETURN; END IF;
      WITH historical AS (
        SELECT generation, revision,
          sum(octet_length(state)::bigint) OVER (ORDER BY revision DESC) AS retained_bytes
        FROM mail.draft_document_revisions
        WHERE draft_id = target AND generation = current_draft.doc_generation
          AND revision <> current_draft.revision
          AND NOT (generation = coalesce(current_draft.doc_frozen_generation, 0)
            AND revision = coalesce(current_draft.doc_frozen_revision, 0))
      )
      DELETE FROM mail.draft_document_revisions r
      WHERE r.draft_id = target
        AND NOT (r.generation = current_draft.doc_generation AND r.revision = current_draft.revision)
        AND NOT (r.generation = coalesce(current_draft.doc_frozen_generation, 0)
          AND r.revision = coalesce(current_draft.doc_frozen_revision, 0))
        AND (r.generation <> current_draft.doc_generation OR EXISTS (
          SELECT 1 FROM historical h WHERE h.generation = r.generation AND h.revision = r.revision
            AND h.retained_bytes > 12000000
        ));
    END;
    $$`.simple();
  await tx`CREATE OR REPLACE FUNCTION mail.trim_inserted_draft_document_revision()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM mail.trim_draft_document_revisions(NEW.draft_id);
      RETURN NEW;
    END;
    $$`.simple();
  await tx`CREATE OR REPLACE TRIGGER trim_draft_document_revisions
    AFTER INSERT OR UPDATE OF state ON mail.draft_document_revisions
    FOR EACH ROW EXECUTE FUNCTION mail.trim_inserted_draft_document_revision()`.simple();
  // Apply the policy to pre-existing history as well as future admissions.
  await tx`SELECT mail.trim_draft_document_revisions(draft_id)
    FROM (SELECT DISTINCT draft_id FROM mail.draft_document_revisions) existing`.simple();
  await tx`CREATE TABLE IF NOT EXISTS mail.draft_document_freezes (
    draft_id uuid NOT NULL REFERENCES mail.drafts(id) ON DELETE CASCADE,
    generation bigint NOT NULL CHECK (generation > 0),
    revision bigint NOT NULL CHECK (revision > 0),
    cursor text NOT NULL,
    state bytea NOT NULL,
    PRIMARY KEY (draft_id, generation)
  )`.simple();
  await tx`CREATE TABLE IF NOT EXISTS mail.draft_document_sends (
    command_id uuid PRIMARY KEY REFERENCES mail.commands(id) ON DELETE CASCADE,
    draft_id uuid NOT NULL REFERENCES mail.drafts(id) ON DELETE CASCADE,
    generation bigint NOT NULL,
    state bytea NOT NULL,
    close_pending boolean NOT NULL DEFAULT false,
    close_freeze_cursor text,
    close_cursor text,
    last_error text
  )`.simple();
  await tx`CREATE INDEX IF NOT EXISTS draft_document_sends_pending_close_idx
    ON mail.draft_document_sends(command_id) WHERE close_pending`.simple();
  await tx`CREATE TABLE IF NOT EXISTS mail.draft_document_rests (
    source_draft_id uuid NOT NULL REFERENCES mail.drafts(id) ON DELETE CASCADE,
    generation bigint NOT NULL CHECK (generation > 0),
    actor_kind text NOT NULL CHECK (actor_kind IN ('user', 'service_account')),
    actor_id uuid NOT NULL,
    client_id uuid NOT NULL,
    rest_draft_id uuid REFERENCES mail.drafts(id) ON DELETE CASCADE,
    source_state bytea NOT NULL,
    PRIMARY KEY (source_draft_id, generation, actor_kind, actor_id, client_id),
    UNIQUE (rest_draft_id)
  )`.simple();
  await tx`ALTER TABLE mail.draft_document_rests ALTER COLUMN rest_draft_id DROP NOT NULL`.simple();
  // Bind administrator retries to the inspected source revision; device rests
  // leave this null and cannot be mistaken for a quarantine repair receipt.
  await tx`ALTER TABLE mail.draft_document_rests ADD COLUMN IF NOT EXISTS quarantine_revision bigint
    CHECK (quarantine_revision > 0), ADD COLUMN IF NOT EXISTS quarantine_state bytea`.simple();
  // Device input kept as a recovery copy of an existing draft. Many rests may name the same
  // draft, so this cannot reuse the unique rest_draft_id, which names a draft the rest created.
  await tx`ALTER TABLE mail.draft_document_rests ADD COLUMN IF NOT EXISTS kept_draft_id uuid
    REFERENCES mail.drafts(id) ON DELETE CASCADE`.simple();
  // F6 erasure and the cascade look rests up by the draft that keeps their copy.
  await tx`CREATE INDEX IF NOT EXISTS draft_document_rests_kept_draft_idx
    ON mail.draft_document_rests(kept_draft_id) WHERE kept_draft_id IS NOT NULL`.simple();

  await tx.unsafe(automationLogSchema).simple();
  await ensureMailWorkflowEffectOrderSchema(tx);
  await tx`CREATE TABLE IF NOT EXISTS mail.mailbox_logo_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES mail.mailboxes(id) ON DELETE CASCADE,
    content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 102400),
    content_type text NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg')),
    pixel_width integer NOT NULL CHECK (pixel_width BETWEEN 1 AND 1200),
    pixel_height integer NOT NULL CHECK (pixel_height BETWEEN 1 AND 400),
    display_width integer NOT NULL CHECK (display_width BETWEEN 1 AND 600),
    alt_text text NOT NULL CHECK (char_length(alt_text) BETWEEN 1 AND 200),
    sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    created_by_actor_kind text NOT NULL CHECK (created_by_actor_kind IN ('user', 'service_account')),
    created_by_actor_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
)`.simple();
  await addMailBlobStorage(tx);
  await tx`CREATE INDEX IF NOT EXISTS mailbox_logo_versions_mailbox_idx ON mail.mailbox_logo_versions (mailbox_id)`.simple();
  await tx`ALTER TABLE mail.mailboxes ADD COLUMN IF NOT EXISTS logo_version_id uuid REFERENCES mail.mailbox_logo_versions(id)`.simple();
  await tx`ALTER TABLE mail.outbox_submissions ADD COLUMN IF NOT EXISTS inline_logo_version_id uuid REFERENCES mail.mailbox_logo_versions(id) ON DELETE SET NULL`.simple();
  await tx`CREATE INDEX IF NOT EXISTS outbox_inline_logo_version_idx ON mail.outbox_submissions (inline_logo_version_id) WHERE inline_logo_version_id IS NOT NULL`.simple();

  await tx`CREATE INDEX IF NOT EXISTS outbox_submissions_draft_idx ON mail.outbox_submissions (draft_id, created_at DESC)`.simple();

  await addMailingListConversationLinks(tx);

  // NULL = no status decision since Mail linked the message; true = a decision covers it and its
  // hydration keeps the status; false = a later decision released it. Moving the message to another
  // conversation resets it to NULL.
  await tx`ALTER TABLE mail.conversation_messages ADD COLUMN IF NOT EXISTS status_covered boolean`.simple();
  // The conversation revision this message's hydration produced, so a workflow that the message
  // triggered can tell that change apart from others. Moving the message clears it too.
  await tx`ALTER TABLE mail.conversation_messages ADD COLUMN IF NOT EXISTS hydrated_revision bigint`.simple();
  // The transaction that linked the message to this conversation. Add the default separately so
  // existing links stay NULL (linked before this column) without a table rewrite.
  await tx`ALTER TABLE mail.conversation_messages ADD COLUMN IF NOT EXISTS linked_xid xid8`.simple();
  await tx`ALTER TABLE mail.conversation_messages ALTER COLUMN linked_xid SET DEFAULT pg_current_xact_id()`.simple();
  // Order links within one transaction; keep existing rows NULL without rewriting the table.
  // Migrations and runtime use the same role, which owns this sequence and can call nextval.
  // The workflow status fence needs CACHE 1 and no setval rewind: a cached block would hand a
  // later link of the view's own transaction a value at or below the sequence the view read.
  await tx`CREATE SEQUENCE IF NOT EXISTS mail.conversation_link_seq AS bigint CACHE 1`.simple();
  await tx`ALTER TABLE mail.conversation_messages ADD COLUMN IF NOT EXISTS link_seq bigint`.simple();
  await tx`ALTER SEQUENCE mail.conversation_link_seq OWNED BY mail.conversation_messages.link_seq`.simple();
  await tx`ALTER TABLE mail.conversation_messages ALTER COLUMN link_seq SET DEFAULT nextval('mail.conversation_link_seq')`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS quote_source boolean NOT NULL DEFAULT false`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS quote_locale text NOT NULL DEFAULT 'en'`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS quote_time_zone text NOT NULL DEFAULT 'UTC'`.simple();
  // List pages ask for the open drafts of a few conversations; this keeps that lookup independent of all other drafts.
  await tx`CREATE INDEX IF NOT EXISTS drafts_open_conversation_idx ON mail.drafts (mailbox_id, conversation_id)
    WHERE origin = 'user' AND state = 'draft' AND conversation_id IS NOT NULL`.simple();
  await tx`ALTER TABLE mail.drafts ADD COLUMN IF NOT EXISTS signature_template_id uuid
    REFERENCES mail.compose_templates(id) ON DELETE SET NULL`.simple();
  await tx`
    CREATE TABLE IF NOT EXISTS mail.conversation_keeps (
      conversation_id uuid PRIMARY KEY REFERENCES mail.conversations(id) ON DELETE CASCADE,
      mailbox_id uuid NOT NULL REFERENCES mail.mailboxes(id) ON DELETE CASCADE,
      kept_by_kind text NOT NULL CHECK (kept_by_kind IN ('user','service_account','workflow','system')),
      kept_by_id uuid,
      kept_at timestamptz NOT NULL DEFAULT now()
    )
  `.simple();
  await tx`CREATE INDEX IF NOT EXISTS conversation_keeps_admin_page_idx
    ON mail.conversation_keeps (kept_at DESC, conversation_id DESC)`.simple();
  await tx`CREATE INDEX IF NOT EXISTS conversation_keeps_mailbox_idx
    ON mail.conversation_keeps (mailbox_id, kept_at DESC, conversation_id)`.simple();
  await tx`
    CREATE OR REPLACE FUNCTION mail.carry_conversation_keep() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.conversation_id IS DISTINCT FROM NEW.conversation_id THEN
        INSERT INTO mail.conversation_keeps (conversation_id, mailbox_id, kept_by_kind, kept_by_id, kept_at)
        SELECT NEW.conversation_id, mailbox_id, kept_by_kind, kept_by_id, kept_at
        FROM mail.conversation_keeps WHERE conversation_id = OLD.conversation_id
        ON CONFLICT DO NOTHING;
      END IF;
      RETURN NEW;
    END;
    $$
  `.simple();
  await tx`CREATE OR REPLACE TRIGGER carry_conversation_keep
    AFTER UPDATE OF conversation_id ON mail.conversation_messages
    FOR EACH ROW EXECUTE FUNCTION mail.carry_conversation_keep()`.simple();
  // Pinned and hidden mailboxes in the overview, kept per principal so they apply on every device.
  // A person's rows go with the person, a service account's with the account.
  await tx`
    CREATE TABLE IF NOT EXISTS mail.personal_mailbox_preferences (
      mailbox_id uuid NOT NULL REFERENCES mail.mailboxes(id) ON DELETE CASCADE,
      user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
      service_account_id uuid REFERENCES auth.service_accounts(id) ON DELETE CASCADE,
      pinned_at timestamp with time zone,
      hidden_at timestamp with time zone,
      CONSTRAINT personal_mailbox_preferences_principal_check CHECK (num_nonnulls(user_id, service_account_id) = 1),
      CONSTRAINT personal_mailbox_preferences_key UNIQUE NULLS NOT DISTINCT (user_id, service_account_id, mailbox_id)
    )
  `.simple();
  await tx`
    CREATE INDEX IF NOT EXISTS personal_mailbox_preferences_service_account_idx
    ON mail.personal_mailbox_preferences USING btree (service_account_id, mailbox_id)
    WHERE service_account_id IS NOT NULL
  `.simple();
  await tx`
    CREATE INDEX IF NOT EXISTS personal_mailbox_preferences_mailbox_idx ON mail.personal_mailbox_preferences USING btree (mailbox_id)
  `.simple();
  await tx`ALTER TABLE mail.personal_mailbox_preferences
    ADD COLUMN IF NOT EXISTS large_view text CHECK (large_view IN ('auto', 'columns', 'split')),
    ADD COLUMN IF NOT EXISTS phone_view text CHECK (phone_view IN ('compact', 'detailed'))`.simple();
  // A person's Mail preferences that belong to no mailbox, such as the one-time sidebar notice.
  await tx`
    CREATE TABLE IF NOT EXISTS mail.personal_preferences (
      user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      focus_notice_dismissed_at timestamp with time zone
    )
  `.simple();
  // An account with rights of its own keeps private saved views of its own, as it does for pinned and hidden mailboxes.
  await addColumns(tx, "mail.saved_conversation_views", {
    owner_service_account_id: "uuid REFERENCES auth.service_accounts(id) ON DELETE CASCADE",
  });
  const ownerChecks = await tx<{ name: string }[]>`
    SELECT conname AS name FROM pg_constraint WHERE conrelid = 'mail.saved_conversation_views'::regclass
      AND conname IN ('saved_conversation_views_owner_check', 'saved_conversation_views_one_owner_check')`;
  const hasOwnerCheck = (name: string) => ownerChecks.some((check) => check.name === name);
  if (!hasOwnerCheck("saved_conversation_views_one_owner_check"))
    // The transaction of this migration limits the wait for the lock and starts again as a whole.
    await withTableLock(tx, "mail.saved_conversation_views", async (db) => {
      if (hasOwnerCheck("saved_conversation_views_owner_check"))
        await db`ALTER TABLE mail.saved_conversation_views DROP CONSTRAINT saved_conversation_views_owner_check`.simple();
      await db`ALTER TABLE mail.saved_conversation_views ADD CONSTRAINT saved_conversation_views_one_owner_check
        CHECK (num_nonnulls(owner_user_id, owner_service_account_id) = CASE scope WHEN 'private' THEN 1 ELSE 0 END)`.simple();
    });
  await createIndexes(tx, "mail.saved_conversation_views", [
    {
      name: "saved_conversation_views_account_name_idx",
      unique: true,
      definition: "(owner_service_account_id, mailbox_id, lower(name)) WHERE owner_service_account_id IS NOT NULL AND disabled_at IS NULL",
    },
  ]);
  // Body downloads in progress, so the recovery of claims a stopped worker left behind reads only
  // them instead of every message. Building it reads the table once, on the first start after the update.
  // Even when the index exists, CREATE INDEX waits for the table lock that a running BM25 build holds.
  const [claimIndex] = await tx<{ present: boolean }[]>`
    SELECT to_regclass('mail.message_contents_hydration_claim_idx') IS NOT NULL AS present
  `;
  if (!claimIndex?.present) {
    await tx`
      CREATE INDEX IF NOT EXISTS message_contents_hydration_claim_idx ON mail.message_contents USING btree (hydration_claimed_at)
      WHERE hydration_status = 'hydrating'
    `.simple();
  }
  // Folders the provider fills from the others (Gmail's Important and Starred). Discovery sets it.
  await tx`ALTER TABLE mail.folders ADD COLUMN IF NOT EXISTS provider_collection boolean DEFAULT false NOT NULL`.simple();
  // A folder's display replaces its sidebar switch: shown folders keep their mail everywhere, hidden
  // ones stay hidden. The backfill runs once, when the column appears. show_in_sidebar stays as the
  // original display mirror; schema markers decide which Mail images may start.
  await tx`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'mail' AND table_name = 'folders' AND column_name = 'display'
      ) THEN
        ALTER TABLE mail.folders ADD COLUMN display text DEFAULT 'everywhere' NOT NULL
          CONSTRAINT folders_display_check CHECK (display IN ('everywhere', 'folder_only', 'hidden'));
        UPDATE mail.folders SET display = 'hidden' WHERE NOT show_in_sidebar;
      END IF;
    END
    $$
  `.simple();
  await addCommandQueuePosition(tx);
  await addCommandUndoRequests(tx);
  await addSenderVerificationCommands(tx);
  await addConversationAssignees(tx);
  await addServiceAccountAssignees(tx);
  await addAssignedOnlyMailboxAccess(tx);
  await writeLiveUpdatesToPlatformOutbox(tx);
  // A message only some recipients accepted keeps needing attention for the others while its Sent
  // copy is retried: the flag marks that retry next to the partial outcome, and the index lets the
  // scheduler find those few rows among all settled sends.
  await tx`ALTER TABLE mail.outbox_submissions ADD COLUMN IF NOT EXISTS sent_copy_pending boolean DEFAULT false NOT NULL`.simple();
  await tx`
    CREATE INDEX IF NOT EXISTS outbox_sent_copy_pending_idx ON mail.outbox_submissions USING btree (id)
    WHERE sent_copy_pending
  `.simple();
  // An incoming message whose first copy is in All Mail waits for its first copy in another folder,
  // which receives it for automations. Like the claim index, the column is only added when missing,
  // so a start does not wait for the table lock that a running BM25 build holds.
  const [receiptPending] = await tx<{ present: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'mail' AND table_name = 'message_contents' AND column_name = 'receipt_pending'
    ) AS present
  `;
  if (!receiptPending?.present) {
    await tx`ALTER TABLE mail.message_contents ADD COLUMN IF NOT EXISTS receipt_pending boolean DEFAULT false NOT NULL`.simple();
  }
  // Changed batches and error recoveries remain for three days; other terminal runs for 30 days.
  // Listing failed, cancelled, superseded, or running runs seeks here instead of reading completed work.
  // Building it reads the table once, on the first start after the update; later starts skip the
  // statement, so they do not wait for the table lock that the build takes.
  const [syncRunStateIndex] = await tx<{ present: boolean }[]>`
    SELECT to_regclass('mail.sync_runs_resource_not_completed_idx') IS NOT NULL AS present
  `;
  if (!syncRunStateIndex?.present) {
    await tx`
      CREATE INDEX IF NOT EXISTS sync_runs_resource_not_completed_idx
      ON mail.sync_runs USING btree (remote_resource_id, state, started_at DESC, id DESC)
      WHERE state <> 'completed'
    `.simple();
  }
  await tx`ALTER TABLE mail.remote_message_refs ADD COLUMN IF NOT EXISTS remote_id text`.simple();
  await tx`ALTER TABLE mail.draft_provider_snapshots ADD COLUMN IF NOT EXISTS remote_id text`.simple();
  await tx`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid = 'mail.remote_message_refs'::regclass AND conname = 'remote_message_refs_address_shape') THEN
      ALTER TABLE mail.remote_message_refs ADD CONSTRAINT remote_message_refs_address_shape CHECK (
        (remote_id IS NULL AND uid_validity IS NOT NULL AND uid IS NOT NULL)
        OR (remote_id IS NOT NULL AND uid_validity IS NULL AND uid IS NULL)
      ) NOT VALID;
    END IF;
  END $$`.simple();
  await tx`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid = 'mail.draft_provider_snapshots'::regclass AND conname = 'draft_provider_snapshots_address_shape') THEN
      ALTER TABLE mail.draft_provider_snapshots ADD CONSTRAINT draft_provider_snapshots_address_shape CHECK (
        (remote_id IS NULL AND uid_validity IS NULL AND uid IS NULL)
        OR (folder_id IS NOT NULL AND remote_id IS NULL AND uid_validity IS NOT NULL AND uid IS NOT NULL)
        OR (folder_id IS NOT NULL AND remote_id IS NOT NULL AND uid_validity IS NULL AND uid IS NULL)
      ) NOT VALID;
    END IF;
  END $$`.simple();
  await tx`ALTER TABLE mail.draft_provider_snapshots DROP CONSTRAINT IF EXISTS draft_provider_snapshots_remote_shape`.simple();
  await tx`ALTER TABLE mail.remote_message_refs
    ALTER COLUMN uid_validity DROP NOT NULL, ALTER COLUMN uid DROP NOT NULL`.simple();
};

/** List-only membership keeps its provenance across copies, hydration and restarts. */
const addMailingListConversationLinks = async (tx: SqlClient): Promise<void> => {
  const [current] = await tx<{ allows: boolean }[]>`
    SELECT pg_get_constraintdef(oid) LIKE '%''list''%' AS allows
    FROM pg_constraint
    WHERE conrelid = 'mail.conversation_messages'::regclass AND conname = 'conversation_messages_added_by_check'
  `;
  if (current?.allows) return;
  await tx`ALTER TABLE mail.conversation_messages DROP CONSTRAINT IF EXISTS conversation_messages_added_by_check`.simple();
  await tx`
    ALTER TABLE mail.conversation_messages ADD CONSTRAINT conversation_messages_added_by_check
    CHECK (added_by = ANY (ARRAY['provider', 'headers', 'heuristic', 'manual', 'outbox', 'list'])) NOT VALID
  `.simple();
};

/** Accepted Undo requests survive the client and wait for the original move's destination copy. */
const addCommandUndoRequests = async (tx: SqlClient): Promise<void> => {
  await tx`
    CREATE TABLE IF NOT EXISTS mail.command_undo_requests (
      command_id uuid PRIMARY KEY REFERENCES mail.commands(id) ON DELETE CASCADE,
      requested_at timestamptz NOT NULL DEFAULT now(),
      attempted_at timestamptz,
      credential_scopes text[],
      credential_id uuid,
      credential_expires_at timestamptz,
      audit_actor jsonb NOT NULL,
      request_id text,
      -- NULL while the original command, destination copy, or transport is still pending.
      outcome text CONSTRAINT command_undo_requests_outcome_check CHECK (outcome IN ('reversed', 'not_applied', 'unavailable')),
      inverse_command_id uuid REFERENCES mail.commands(id) ON DELETE SET NULL,
      CONSTRAINT command_undo_requests_inverse_check CHECK (inverse_command_id IS NULL OR outcome = 'reversed')
    )
  `.simple();
  // Who asked. A request from before these columns stays empty: then whoever made the move asked, or the account of its key.
  await tx`
    ALTER TABLE mail.command_undo_requests
      ADD COLUMN IF NOT EXISTS actor_kind text,
      ADD COLUMN IF NOT EXISTS actor_id uuid,
      ADD COLUMN IF NOT EXISTS access_subject_kind text,
      ADD COLUMN IF NOT EXISTS access_subject_id uuid
  `.simple();
  await tx`
    CREATE INDEX IF NOT EXISTS command_undo_requests_pending_idx
    ON mail.command_undo_requests (attempted_at NULLS FIRST, requested_at, command_id) WHERE outcome IS NULL
  `.simple();
};

/**
 * The original people-only assignment relation; a conversation can have several. It replaces
 * `mail.conversations.assignee_user_id`: its first start copies every existing assignment once,
 * when it creates the table. The next addition extends it to accounts; the legacy column
 * remains a mirror of the earliest human assignee, not a rolling-upgrade contract.
 */
const addConversationAssignees = async (tx: SqlClient): Promise<void> => {
  await tx`
    DO $$
    BEGIN
      IF to_regclass('mail.conversation_assignees') IS NULL THEN
        CREATE TABLE mail.conversation_assignees (
          conversation_id uuid NOT NULL REFERENCES mail.conversations(id) ON DELETE CASCADE,
          user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
          assigned_at timestamp with time zone DEFAULT now() NOT NULL,
          CONSTRAINT conversation_assignees_pkey PRIMARY KEY (conversation_id, user_id)
        );
        CREATE INDEX conversation_assignees_user_idx ON mail.conversation_assignees USING btree (user_id, conversation_id);
        INSERT INTO mail.conversation_assignees (conversation_id, user_id, assigned_at)
        SELECT id, assignee_user_id, updated_at
        FROM mail.conversations
        WHERE assignee_user_id IS NOT NULL;
      END IF;
    END
    $$
  `.simple();
};

/** Keep real identity foreign keys and one indexed assignment key for either principal type. */
const addServiceAccountAssignees = async (tx: SqlClient): Promise<void> => {
  await tx`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'mail' AND table_name = 'conversation_assignees' AND column_name = 'principal_id') THEN
      ALTER TABLE mail.conversation_assignees DROP CONSTRAINT conversation_assignees_pkey;
      ALTER TABLE mail.conversation_assignees ALTER COLUMN user_id DROP NOT NULL;
      ALTER TABLE mail.conversation_assignees
        ADD COLUMN service_account_id uuid REFERENCES auth.service_accounts(id) ON DELETE CASCADE,
        ADD COLUMN principal_id uuid GENERATED ALWAYS AS (COALESCE(user_id, service_account_id)) STORED,
        ADD CONSTRAINT conversation_assignees_principal_check CHECK (num_nonnulls(user_id, service_account_id) = 1),
        ADD CONSTRAINT conversation_assignees_pkey PRIMARY KEY (conversation_id, principal_id);
      CREATE INDEX conversation_assignees_principal_idx ON mail.conversation_assignees (principal_id, conversation_id);
    END IF;
  END $$`.simple();
  // The previous baseline-only runner refuses this row before replacing live functions.
  // Existing older processes must be stopped before this migration starts.
  await tx`INSERT INTO mail.schema_migrations (version, name)
    VALUES (${PRINCIPAL_ASSIGNEES_VERSION}, ${PRINCIPAL_ASSIGNEES_NAME}) ON CONFLICT (version) DO NOTHING`;
};

/** Grants covering only assigned conversations stay separate from mailbox-wide access. */
const addAssignedOnlyMailboxAccess = async (tx: SqlClient): Promise<void> => {
  await tx`
    CREATE TABLE IF NOT EXISTS mail.mailbox_assigned_access (
      mailbox_id uuid NOT NULL REFERENCES mail.mailboxes(id) ON DELETE CASCADE,
      access_id uuid NOT NULL REFERENCES auth.access(id) ON DELETE CASCADE,
      CONSTRAINT mailbox_assigned_access_pkey PRIMARY KEY (mailbox_id, access_id)
    )
  `.simple();
  await tx`
    CREATE INDEX IF NOT EXISTS mailbox_assigned_access_access_idx ON mail.mailbox_assigned_access USING btree (access_id, mailbox_id)
  `.simple();
};

/**
 * Mail's one writer of live updates, called by the trigger on `mail.activity_events` and by
 * changes that record no activity. It writes to Core's platform outbox and joins the updates of
 * one conversation, or of the whole mailbox, in one transaction. It keeps the signature of the
 * function that wrote to Mail's former table; the uuid it returns is always NULL.
 * The principal-assignee schema marker excludes older Mail images; no mixed rollout is supported.
 * The baseline does not create it, so a fresh installation and an upgraded one get this body.
 *
 * Principals who may read only the conversations assigned to them never follow the mailbox key, which
 * names every conversation. An update of a conversation also goes to the key `<mailbox>:<principal>` of
 * each of its assignees, and an update of the whole mailbox, which names none, to `<mailbox>:assigned`.
 */
const writeLiveUpdatesToPlatformOutbox = async (tx: SqlClient): Promise<void> => {
  // Cache versions advance at commit, after domain writes, to avoid adding a mailbox-wide
  // lock in the middle of multi-conversation writes. Pending rows belong only to this transaction.
  // No mailbox FK: even its KEY SHARE check would invert the domain writers' lock order.
  // Mail archives mailboxes; a hard-deleted mailbox leaves only one harmless UUID version.
  await tx`CREATE TABLE IF NOT EXISTS mail.mailbox_read_versions (
    mailbox_id uuid PRIMARY KEY,
    version uuid NOT NULL DEFAULT gen_random_uuid()
  )`.simple();
  await tx`CREATE TABLE IF NOT EXISTS mail.pending_read_invalidations (
    transaction_id xid8 NOT NULL DEFAULT pg_current_xact_id(),
    mailbox_id uuid NOT NULL,
    PRIMARY KEY (transaction_id, mailbox_id)
  )`.simple();
  await tx`CREATE OR REPLACE FUNCTION mail.advance_read_versions() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE target uuid;
    BEGIN
      -- All affected mailboxes are locked in the same order, including a transfer between mailboxes.
      FOR target IN SELECT mailbox_id FROM mail.pending_read_invalidations
        WHERE transaction_id = pg_current_xact_id() ORDER BY mailbox_id
      LOOP
        INSERT INTO mail.mailbox_read_versions (mailbox_id) VALUES (target)
        ON CONFLICT (mailbox_id) DO UPDATE SET version = gen_random_uuid();
      END LOOP;
      DELETE FROM mail.pending_read_invalidations WHERE transaction_id = pg_current_xact_id();
      RETURN NULL;
    END;
  $$`.simple();
  await tx`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger
      WHERE tgrelid = 'mail.pending_read_invalidations'::regclass AND tgname = 'advance_read_versions') THEN
      CREATE CONSTRAINT TRIGGER advance_read_versions
        AFTER INSERT ON mail.pending_read_invalidations DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION mail.advance_read_versions();
    END IF;
  END $$`.simple();
  await tx`
    CREATE OR REPLACE FUNCTION mail.enqueue_live_invalidation(target_mailbox_id uuid, target_conversation_id uuid DEFAULT NULL)
    RETURNS uuid
    LANGUAGE plpgsql
    AS $$
    DECLARE
      conversation_short_id text;
    BEGIN
      INSERT INTO mail.pending_read_invalidations (mailbox_id) VALUES (target_mailbox_id)
      ON CONFLICT DO NOTHING;
      IF target_conversation_id IS NOT NULL THEN
        SELECT short_id INTO conversation_short_id
        FROM mail.conversations
        WHERE id = target_conversation_id AND mailbox_id = target_mailbox_id;
      END IF;
      PERFORM events.enqueue(
        gen_random_uuid(),
        'mail',
        'live',
        target_mailbox_id::text,
        jsonb_build_object(
          'v', 1,
          'k', target_mailbox_id::text,
          'd', jsonb_build_object('conversationId', conversation_short_id)
        ),
        target_mailbox_id::text || ':' || COALESCE(conversation_short_id, '')
      );
      IF conversation_short_id IS NULL THEN
        PERFORM events.enqueue(
          gen_random_uuid(),
          'mail',
          'live',
          target_mailbox_id::text || ':assigned',
          jsonb_build_object('v', 1, 'k', target_mailbox_id::text || ':assigned', 'd', jsonb_build_object('conversationId', NULL)),
          target_mailbox_id::text || ':assigned:'
        );
      ELSE
        PERFORM events.enqueue(
          gen_random_uuid(),
          'mail',
          'live',
          target_mailbox_id::text || ':' || assignee.principal_id::text,
          jsonb_build_object(
            'v', 1,
            'k', target_mailbox_id::text || ':' || assignee.principal_id::text,
            'd', jsonb_build_object('conversationId', conversation_short_id)
          ),
          target_mailbox_id::text || ':' || assignee.principal_id::text || ':' || conversation_short_id
        )
        FROM mail.conversation_assignees assignee
        WHERE assignee.conversation_id = target_conversation_id;
      END IF;
      RETURN NULL;
    END;
    $$
  `.simple();
  await tx`DROP TABLE IF EXISTS mail.live_invalidation_outbox`.simple();
};

/**
 * The order in which the mailbox lock accepted each command. Every command insert runs after its
 * transaction locked the mailbox row and keeps that lock until it commits, so a sequence value taken
 * by the insert follows the lock order per mailbox, while `created_at` is the transaction's start time.
 * The sequence must not cache values per session, or a later session could take a lower value.
 *
 * Commands that exist before the update keep 0 from the column's catalog default, so neither the
 * history nor the queue is rewritten. They keep their previous order among themselves through the
 * `(queue_position, created_at, id)` key and stay ahead of every command accepted afterwards, which
 * the mailbox lock also accepted later. Only the first start after the update changes the table.
 */
const addCommandQueuePosition = async (tx: SqlClient): Promise<void> => {
  const [existing] = await tx<{ present: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = 'mail.commands'::regclass AND attname = 'queue_position' AND NOT attisdropped
    ) AS present
  `;
  if (existing?.present) return;
  await tx`CREATE SEQUENCE IF NOT EXISTS mail.commands_queue_position_seq AS bigint CACHE 1`.simple();
  await tx`ALTER TABLE mail.commands ADD COLUMN queue_position bigint NOT NULL DEFAULT 0`.simple();
  await tx`ALTER SEQUENCE mail.commands_queue_position_seq OWNED BY mail.commands.queue_position`.simple();
  await tx`ALTER TABLE mail.commands ALTER COLUMN queue_position SET DEFAULT nextval('mail.commands_queue_position_seq')`.simple();
};

/**
 * A sender verification that finds provider work running waits as a `verify_sender_identity`
 * command. The kind check is replaced only on the first start after the update. Every stored
 * command passed the previous, narrower check, so the new one skips reading the table.
 */
const addSenderVerificationCommands = async (tx: SqlClient): Promise<void> => {
  const [current] = await tx<{ allows: boolean }[]>`
    SELECT pg_get_constraintdef(oid) LIKE '%verify_sender_identity%' AS allows
    FROM pg_constraint
    WHERE conrelid = 'mail.commands'::regclass AND conname = 'commands_kind_check'
  `;
  if (current?.allows) return;
  await tx`ALTER TABLE mail.commands DROP CONSTRAINT IF EXISTS commands_kind_check`.simple();
  await tx`
    ALTER TABLE mail.commands ADD CONSTRAINT commands_kind_check CHECK (kind = ANY (ARRAY[
      'set_flags', 'change_message_state', 'move', 'copy', 'delete', 'create_folder', 'rename_folder', 'delete_folder',
      'set_folder_subscription', 'send', 'sync_mailbox', 'sync_folder', 'discover_folders', 'verify_binding', 'rebuild_folder',
      'hydrate_missing', 'rebuild_search', 'rebuild_threads', 'reconcile_effect', 'retry_command', 'cancel_command',
      'verify_sender_identity'
    ])) NOT VALID
  `.simple();
};

/** Preserve the visible legacy history before routine trace cleanup can remove it. */
const migrateBackfillActivity = async (tx: SqlClient): Promise<void> => {
  // Match the journal writer's lock: import stays idempotent before the
  // concurrent unique index is ready, without blocking ordinary Mail writes.
  await tx`SELECT pg_advisory_xact_lock(hashtextextended('cloud.mail.backfill-activity', 0))`;
  await tx`
    INSERT INTO mail.activity_events (
      mailbox_id, actor_kind, action, outcome, target_type, target_id, metadata, created_at
    )
    SELECT DISTINCT ON (automation.mailbox_id, automation.id, span.attributes ->> 'mail.backfill.operation_id')
      automation.mailbox_id, 'system', 'incoming_automation.backfill.start', 'confirmed',
      'incoming_automation', automation.id,
      jsonb_build_object(
        'operationId', span.attributes ->> 'mail.backfill.operation_id',
        'workflowId', span.attributes ->> 'mail.workflow.id',
        'name', automation.name,
        'backfillStatus', CASE
          WHEN span.ended_at IS NULL THEN 'running'
          WHEN span.status = 'error' OR span.summary ->> 'status' = 'failed' THEN 'failed'
          WHEN span.summary ->> 'status' = 'canceled' THEN 'canceled'
          ELSE 'completed' END,
        'dispatched', span.summary -> 'dispatched',
        'lastError', span.status_message,
        'updatedAt', coalesce(span.ended_at, span.updated_at)
      ), span.started_at
    FROM logging.trace_spans span
    JOIN mail.incoming_automations automation
      ON automation.id::text = span.attributes ->> 'mail.incoming_automation.id'
      AND automation.mailbox_id::text = span.attributes ->> 'mail.mailbox.id'
    WHERE span.app_id = 'mail' AND span.source = 'mail:incoming-automation-backfill'
      AND span.started_at >= ${new Date(Date.now() - 30 * 24 * 60 * 60 * 1_000)}
      AND span.attributes ->> 'mail.backfill.operation_id' IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM mail.activity_events activity
        WHERE activity.mailbox_id = automation.mailbox_id
          AND activity.target_id = automation.id
          AND activity.action = 'incoming_automation.backfill.start'
          AND activity.metadata ->> 'operationId' = span.attributes ->> 'mail.backfill.operation_id'
      )
    ORDER BY automation.mailbox_id, automation.id, span.attributes ->> 'mail.backfill.operation_id', span.updated_at DESC
    ON CONFLICT DO NOTHING
  `;
};

/** The SQLSTATE of a database error: Bun reports it as `errno`, other drivers as `code`. */
const migrationErrorCode = (error: unknown): string | null => {
  const candidate = error as { code?: unknown; errno?: unknown } | null;
  if (typeof candidate?.errno === "string") return candidate.errno;
  return typeof candidate?.code === "string" ? candidate.code : null;
};

/**
 * Schema additions, each F6 batch and the rule retirement run under the
 * transaction-scoped advisory guard, which also holds behind a transaction pooler. The final
 * concurrent index build runs outside a transaction. A run
 * that waits longer than `lock_timeout` for the guard or for DDL locks fails
 * with `55P03` and is retried with backoff; deadlock victims (`40P01`) retry too.
 */
export const migrate = async (): Promise<ReplyDraftMigrationResult> => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout = '10s'`;
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${MIGRATION_LOCK_KEY}, 0))`;
        await applyBaseline(tx);
        await applyAdditions(tx);
        await migrateRoomAccessEvents(tx);
        await migrateBackfillActivity(tx);
        await migrateAiDailyBudget(tx);
        await migrateSourceNames(tx);
        await migrateAttachmentFiles(tx);
        await migrateWorkspacePreferences(tx);
        await migrateWorkflowAi(tx);
      });
      // On its own: the transaction above can hold its locks for long, and this one stops everybody who stores a message.
      await addCompactSources(sql);
      // Keep Core's settings lock out of Mail's DDL waits, but retire the override before settings load.
      await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout = '10s'`;
        await tx`DO $$ BEGIN
          IF to_regclass('settings.entries') IS NOT NULL THEN
            DELETE FROM settings.entries WHERE key = 'mail.ui_v2_pilot';
          END IF;
        END $$`.simple();
      });
      // Release the metadata transaction's ACCESS EXCLUSIVE locks before scanning existing rows.
      await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout = '10s'`;
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${MIGRATION_LOCK_KEY}, 0))`;
        await tx`DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'mail.remote_message_refs'::regclass
            AND conname = 'remote_message_refs_address_shape' AND NOT convalidated) THEN
            ALTER TABLE mail.remote_message_refs VALIDATE CONSTRAINT remote_message_refs_address_shape;
          END IF;
          IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'mail.draft_provider_snapshots'::regclass
            AND conname = 'draft_provider_snapshots_address_shape' AND NOT convalidated) THEN
            ALTER TABLE mail.draft_provider_snapshots VALIDATE CONSTRAINT draft_provider_snapshots_address_shape;
          END IF;
          IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'mail.provider_connections'::regclass
            AND conname = 'provider_connections_connector_kind_check' AND NOT convalidated) THEN
            ALTER TABLE mail.provider_connections VALIDATE CONSTRAINT provider_connections_connector_kind_check;
          END IF;
          IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'mail.remote_resources'::regclass
            AND conname = 'remote_resources_connector_kind_check' AND NOT convalidated) THEN
            ALTER TABLE mail.remote_resources VALIDATE CONSTRAINT remote_resources_connector_kind_check;
          END IF;
        END $$`.simple();
      });
      // F6 first, then the rule retirement: this is the 0.74 -> 0.75 -> Code order. F6 refuses before its
      // marker, and a refused retirement leaves at most F6's marker, so either refusal keeps a previous
      // image that can start and reconcile the blocking sends.
      const replyDrafts = await migrateReplyDrafts();
      await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout = '10s'`;
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${MIGRATION_LOCK_KEY}, 0))`;
        await retireMailRules(tx);
        // Keep the old image usable if it still has to drain pending effects.
        const [history] = await tx`SELECT 1 FROM mail.schema_migrations
          WHERE version = ${SUMMARY_ENTRIES_VERSION} AND name = ${SUMMARY_ENTRIES_NAME}`;
        if (!history) await migrateConversationSummaries(tx);
        await migrateInternalNotes(tx);
      });
      return replyDrafts;
    } catch (error) {
      if (!["55P03", "40P01"].includes(migrationErrorCode(error) ?? "") || attempt === 2) throw error;
      await Bun.sleep(250 * 2 ** attempt);
    }
  }
  throw new Error("Mail migration retries exhausted");
};

// Replacement UNIQUE indexes retain their predecessor constraints until ready. They are not optional indexes.
type UniqueBackgroundIndex = { name: string; table: string; ddl: string };
type BackgroundIndex = ConcurrentIndex | UniqueBackgroundIndex;
const runtimeHistoryIndexes: ConcurrentIndex[] = [
  // Build the smaller auxiliary indexes before the potentially large sync-history indexes.
  {
    name: "automation_log_retention_idx",
    table: "mail.automation_log",
    definition: `(created_at, id)`,
  },
  {
    name: "workflow_effect_order_expiry_idx",
    table: "mail.workflow_effect_order",
    definition: `(expires_at, event_id)`,
  },
  {
    name: "sync_runs_completed_retention_idx",
    table: "mail.sync_runs",
    definition: `(COALESCE(finished_at, started_at), id) WHERE state = 'completed'`,
  },
  {
    name: "sync_runs_error_retention_idx",
    table: "mail.sync_runs",
    definition: `(COALESCE(finished_at, started_at), id) WHERE state NOT IN ('running', 'completed')`,
  },
];
const backfillActivityIndex: BackgroundIndex = {
  name: "mail.activity_events_backfill_operation_idx",
  table: "mail.activity_events",
  ddl: `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS activity_events_backfill_operation_idx
    ON mail.activity_events (mailbox_id, target_id, (metadata ->> 'operationId'))
    WHERE action = 'incoming_automation.backfill.start'`,
};
const commandTargetIndex: ConcurrentIndex = {
  name: "commands_message_target_idx",
  table: "mail.commands",
  definition: `USING btree (mailbox_id, ((target ->> 'remoteMessageRefId'::text)), kind)
    WHERE (target ? 'remoteMessageRefId'::text)`,
};
const providerMessageIndex: ConcurrentIndex = {
  name: "remote_message_refs_provider_message_idx",
  table: "mail.remote_message_refs",
  definition: `(md5(connector_ref ->> 'providerMessageId'), folder_id, message_id)
    WHERE connector_ref ->> 'providerMessageId' IS NOT NULL`,
};

// The mailbox's event feed reads newest first over its few kinds of actions; without it, a busy mailbox's feed page
// reads past every read, flag, and move. The action list matches MAIL_ACTIVITY_FEED_ACTIONS in service/activity-feed.ts.
const activityFeedIndex: ConcurrentIndex = {
  name: "activity_events_mailbox_feed_idx",
  table: "mail.activity_events",
  definition: `USING btree (mailbox_id, id DESC)
    WHERE (action = ANY (ARRAY[${MAIL_ACTIVITY_FEED_ACTIONS.map((action) => `'${action}'::text`).join(", ")}]))`,
};

// A drag orders its people by whom the person assigned lately; without it, that read passes every update of the mailbox.
const actorAssignmentIndex: ConcurrentIndex = {
  name: "activity_events_actor_assignment_idx",
  table: "mail.activity_events",
  definition: `USING btree (mailbox_id, actor_id, id DESC)
    WHERE (action = 'conversation.collaboration_updated'::text)`,
};

// Work lists show open conversations only; without it, a folder's list reads past every done conversation.
const openConversationIndex: ConcurrentIndex = {
  name: "conversations_mailbox_open_latest_idx",
  table: "mail.conversations",
  definition: `USING btree (mailbox_id, latest_message_at DESC, id DESC)
    WHERE (work_status <> 'done'::text)`,
};

type IndexConnection = Awaited<ReturnType<SqlClient["reserve"]>>;
const readBackgroundIndexState = async (db: SqlClient | IndexConnection, index: UniqueBackgroundIndex) => {
  const [state] = await db<{ present: boolean; valid: boolean; building: boolean }[]>`
    SELECT to_regclass(${index.name}) IS NOT NULL AS present,
      EXISTS (
        SELECT 1 FROM pg_index
        WHERE indexrelid = to_regclass(${index.name}) AND indisvalid AND indisready AND indislive
      ) AS valid,
      EXISTS (
        SELECT 1 FROM pg_stat_progress_create_index progress
        WHERE progress.datname = current_database()
          AND (progress.relid = to_regclass(${index.table}) OR progress.relid IS NULL)
      ) AS building
  `;
  return state ?? { present: false, valid: false, building: false };
};

const deferIndexStartup = (step: string): "busy" => {
  log.info("Mail index startup deferred to the next start", { step });
  return "busy";
};

/** One statement per step, no session state: safe through a transaction pooler. Never throws. */
const buildBackgroundIndex = async (index: BackgroundIndex, pool: SqlClient): Promise<"ready" | "busy" | "built" | "failed"> => {
  if (!("ddl" in index))
    return ensureConcurrentIndexes([index], { db: pool, log, purpose: "Mail", serializationKey: MAIL_INDEX_SERIALIZATION_KEY });
  try {
    if ((await readBackgroundIndexState(pool, index)).valid) return "ready";
    const mutex = indexBuildMutex();
    const lease = await mutex.acquire({ resource: MAIL_INDEX_SERIALIZATION_KEY });
    if (!lease) return deferIndexStartup(index.name);
    // runtime-timer: lease of a migration step during startup, which is not background work.
    const renewal = setInterval(() => void mutex.extend(lease).catch(() => false), CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS.ttlMs / 3);
    renewal.unref();
    try {
      // Bun must not pipeline foreground queries behind DDL waiting for old snapshots or writers.
      const db = await pool.reserve();
      try {
        const before = await readBackgroundIndexState(db, index);
        if (before.valid) return "ready";
        if (before.building) return deferIndexStartup(index.name);
        // Names are internal constants, never request input. Replace interrupted builds on restart.
        const drop = () => db.unsafe(`DROP INDEX CONCURRENTLY IF EXISTS ${index.name}`).simple();
        if (before.present) await drop();
        log.info("Building Mail background index", { index: index.name });
        const startedAt = performance.now();
        try {
          await db.unsafe(index.ddl).simple();
        } catch (error) {
          const after = await readBackgroundIndexState(db, index);
          if (after.valid) return "ready";
          if (after.building) return deferIndexStartup(index.name);
          log.warn("Mail background index build failed; the next start retries", { index: index.name, error });
          await drop();
          return "failed";
        }
        if (!(await readBackgroundIndexState(db, index)).valid) return deferIndexStartup(index.name);
        log.info("Built Mail background index", { index: index.name, durationMs: Math.round(performance.now() - startedAt) });
        return "built";
      } finally {
        db.release();
      }
    } finally {
      clearInterval(renewal);
      await mutex.release(lease).catch(() => false);
    }
  } catch (error) {
    log.warn("Mail background index unavailable; the next start retries", { index: index.name, error });
    return "failed";
  }
};

const folderIdentityIndexes: UniqueBackgroundIndex[] = [
  {
    name: "mail.binding_folder_refs_imap_path_idx",
    table: "mail.binding_folder_refs",
    ddl: `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS binding_folder_refs_imap_path_idx
      ON mail.binding_folder_refs (binding_id, remote_path) WHERE remote_folder_id IS NULL`,
  },
  {
    name: "mail.binding_folder_refs_jmap_id_idx",
    table: "mail.binding_folder_refs",
    ddl: `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS binding_folder_refs_jmap_id_idx
      ON mail.binding_folder_refs (binding_id, remote_folder_id) WHERE remote_folder_id IS NOT NULL`,
  },
];

/** Keep the predecessor's path rule until both replacement indexes are usable. */
export const buildFolderIdentityIndexes = async (pool: SqlClient = sql): Promise<"ready" | "busy" | "built" | "failed"> => {
  let built = false;
  for (const index of folderIdentityIndexes) {
    const result = await buildBackgroundIndex(index, pool);
    if (result === "busy" || result === "failed") return result;
    built ||= result === "built";
  }
  try {
    return await pool.begin(async (tx) => {
      // The final metadata change must never queue behind long-running writers.
      await tx`SET LOCAL lock_timeout = '250ms'`;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${MIGRATION_LOCK_KEY}, 0))`;
      for (const index of folderIdentityIndexes) {
        if (!(await readBackgroundIndexState(tx, index)).valid) return deferIndexStartup(index.name);
      }
      const [legacy] = await tx<{ present: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'mail.binding_folder_refs'::regclass
          AND conname = 'binding_folder_refs_binding_id_remote_path_key') AS present
      `;
      if (legacy?.present) {
        await tx`ALTER TABLE mail.binding_folder_refs
          DROP CONSTRAINT binding_folder_refs_binding_id_remote_path_key`.simple();
        built = true;
      }
      return built ? "built" : "ready";
    });
  } catch (error) {
    log.warn("Mail folder identity migration unfinished; the next start retries", { error });
    return migrationErrorCode(error) === "55P03" ? "busy" : "failed";
  }
};

export const buildBackfillActivityIndex = (pool: SqlClient = sql) => buildBackgroundIndex(backfillActivityIndex, pool);
export const buildCommandTargetIndex = (pool: SqlClient = sql) => buildBackgroundIndex(commandTargetIndex, pool);
export const buildRemoteMessageIdIndex = (pool: SqlClient = sql) =>
  buildBackgroundIndex(
    {
      name: "mail.remote_message_refs_remote_id_idx",
      table: "mail.remote_message_refs",
      ddl: `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS remote_message_refs_remote_id_idx
    ON mail.remote_message_refs (folder_id, remote_id) WHERE remote_id IS NOT NULL`,
    },
    pool,
  );
const draftRemoteIdIndex: ConcurrentIndex = {
  name: "draft_provider_snapshots_remote_id_idx",
  table: "mail.draft_provider_snapshots",
  definition: "(folder_id, remote_id, created_at DESC) WHERE remote_id IS NOT NULL",
};
export const buildDraftRemoteIdIndex = (pool: SqlClient = sql) => buildBackgroundIndex(draftRemoteIdIndex, pool);
export const buildProviderMessageIndex = (pool: SqlClient = sql) => buildBackgroundIndex(providerMessageIndex, pool);

let runtimeHistoryBuild: Promise<void> | undefined;
export const buildRuntimeHistoryIndexes = (pool: SqlClient = sql): Promise<void> => {
  runtimeHistoryBuild ??= (async () => {
    try {
      for (const index of runtimeHistoryIndexes) {
        const result = await buildBackgroundIndex(index, pool);
        if (result === "busy") return;
      }
    } finally {
      runtimeHistoryBuild = undefined;
    }
  })();
  return runtimeHistoryBuild;
};

/**
 * The index behind BM25 ranking. Its expression is the text that search ranks, subject twice and
 * then the body, so it must stay identical to the rank in `service/search.ts`.
 */
const BM25_INDEX: ConcurrentIndex = {
  name: "message_contents_bm25_idx",
  table: "mail.message_contents",
  definition: `USING bm25 ((COALESCE(subject, '') || ' ' || COALESCE(subject, '') || ' ' || COALESCE(plain_text, '')))
    WITH (text_config = 'simple')`,
};

/**
 * The index as the database sees it. Search uses it only when it is a valid BM25 index; `building`
 * tells a build that is still running, in any process, from one that was interrupted. Postgres
 * hides which index another role builds, so any index build of another role in this database
 * counts, such as an operator's own build of this index.
 */
const readBm25IndexState = async (db: SqlClient | IndexConnection = sql) => {
  const [state] = await db<{ installed: boolean; present: boolean; valid: boolean; building: boolean }[]>`
    SELECT
      EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_textsearch') AS installed,
      to_regclass('mail.message_contents_bm25_idx') IS NOT NULL AS present,
      EXISTS (
        SELECT 1
        FROM pg_index index_state
        JOIN pg_class index_class ON index_class.oid = index_state.indexrelid
        JOIN pg_am access_method ON access_method.oid = index_class.relam
        WHERE index_state.indexrelid = to_regclass('mail.message_contents_bm25_idx')
          AND access_method.amname = 'bm25'
          AND index_state.indisvalid
          AND index_state.indisready
          AND index_state.indislive
      ) AS valid,
      EXISTS (
        SELECT 1
        FROM pg_stat_progress_create_index progress
        WHERE progress.datname = current_database()
          AND (progress.index_relid = to_regclass('mail.message_contents_bm25_idx') OR progress.index_relid IS NULL)
      ) AS building
  `;
  return state ?? { installed: false, present: false, valid: false, building: false };
};

const dropBm25Index = async (db: IndexConnection): Promise<void> => {
  await db`DROP INDEX CONCURRENTLY IF EXISTS mail.message_contents_bm25_idx`.simple();
};

/**
 * Builds the optional BM25 index when the operator installed pg_textsearch. The build runs
 * concurrently, so mail keeps arriving, and under a NATS lease, so one process builds at a time.
 * Mail does not wait for it: search ranks natively until the index is valid. A build that fails is
 * removed, and the next start tries again; an index left invalid by an interrupted build is
 * replaced, and one that another process is still building is left alone.
 * Every database step is one statement without session state, so a transaction pooler may send
 * each to another backend. Never throws.
 */
export const buildOptionalSearchIndex = async (): Promise<"unavailable" | "ready" | "busy" | "built" | "failed"> => {
  try {
    const before = await readBm25IndexState();
    if (!before.installed) return "unavailable";
    if (before.valid) return "ready";
    const mutex = indexBuildMutex();
    const lease = await mutex.acquire({ resource: MAIL_INDEX_SERIALIZATION_KEY });
    if (!lease) return deferIndexStartup(BM25_INDEX.name);
    // runtime-timer: lease of a migration step during startup, which is not background work.
    const renewal = setInterval(() => void mutex.extend(lease).catch(() => false), CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS.ttlMs / 3);
    renewal.unref();
    try {
      const db = await sql.reserve();
      try {
        return await buildBm25Index(db);
      } finally {
        db.release();
      }
    } finally {
      clearInterval(renewal);
      await mutex.release(lease).catch(() => false);
    }
  } catch (error) {
    log.warn("Optional BM25 index for Mail search is unavailable; search stays native", {
      error,
    });
    return "failed";
  }
};

const buildBm25Index = async (db: IndexConnection): Promise<"ready" | "busy" | "built" | "failed"> => {
  const before = await readBm25IndexState(db);
  if (before.valid) return "ready";
  if (before.building) return deferIndexStartup(BM25_INDEX.name);
  // A valid index using the wrong access method is not the BM25 index. The generic builder checks validity.
  if (before.present) await dropBm25Index(db);
  // The caller already holds MAIL_INDEX_SERIALIZATION_KEY across access-method repair.
  // Use the default table key for this nested helper so it does not reacquire its own lease.
  return ensureConcurrentIndexes([BM25_INDEX], { log, purpose: "Mail BM25 search" });
};

/** Start after migrate(); the running app never awaits these optional builds. */
export const startMailIndexBuilds = async (): Promise<void> => {
  try {
    const indexes = [
      ...ROOM_ACCESS_INDEXES,
      ...runtimeHistoryIndexes,
      ...MESSAGE_REPAIR_INDEXES,
      commandTargetIndex,
      providerMessageIndex,
      openConversationIndex,
      activityFeedIndex,
      actorAssignmentIndex,
      draftRemoteIdIndex,
      {
        name: "blobs_verify_due_idx",
        table: "mail.message_part_blobs",
        definition: "(object_verified_at, id) WHERE object_id IS NOT NULL",
      },
      {
        name: "blobs_copy_due_idx",
        table: "mail.message_part_blobs",
        definition: "(copy_after NULLS FIRST, id) WHERE complete AND object_id IS NULL",
      },
      { name: "blobs_object_idx", table: "mail.message_part_blobs", definition: "(object_id) WHERE object_id IS NOT NULL" },
      { name: "draft_upload_object_idx", table: "mail.draft_attachment_uploads", definition: "(object_id) WHERE object_id IS NOT NULL" },
      { name: "logo_blob_idx", table: "mail.mailbox_logo_versions", definition: "(blob_id) WHERE blob_id IS NOT NULL" },
    ];
    // One failed table must not suppress the remaining independent optimization indexes.
    for (const table of new Set(indexes.map((index) => index.table))) {
      const result = await buildConcurrentIndexesInBackground(
        indexes.filter((index) => index.table === table),
        { log, purpose: "Mail", serializationKey: MAIL_INDEX_SERIALIZATION_KEY },
      );
      // Preserve the existing busy retry window rather than spending it again for every remaining table.
      if (result === "busy") {
        deferIndexStartup(table);
        return;
      }
      if (result === "failed") log.warn("Mail optimization indexes failed; continuing with the next table", { table });
    }
    // These UNIQUE replacement indexes keep their existing separate migration/constraint contract.
    if ((await buildBackfillActivityIndex()) === "busy") return;
    if ((await buildRemoteMessageIdIndex()) === "busy") return;
    await buildOptionalSearchIndex();
    await buildFolderIdentityIndexes();
  } catch (error) {
    log.warn("Mail index startup unfinished; the next start continues", { error });
  }
};
