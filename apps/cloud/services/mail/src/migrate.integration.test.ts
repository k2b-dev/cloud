import { expect, test } from "bun:test";
import { lazySync, sql } from "@k2b/cloud";
import { toPgTextArray } from "@k2b/cloud/services";
import { CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS } from "@k2b/cloud/services/concurrent-index";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { newShortId } from "./lib/short-id";
import { MESSAGE_REPAIR_INDEXES } from "./message-repair-indexes";
import {
  buildBackfillActivityIndex,
  buildCommandTargetIndex,
  buildMessageRepairIndexes,
  buildOptionalSearchIndex,
  migrate,
} from "./migrate";
import { migrateSharedDrafts } from "./migrate-shared-drafts";
import { addCompactSources } from "./service/compact-source-migrate";
import { stopDraftDocumentPruning } from "./service/draft-document-log";
import { migrateDraftDocumentLogPolicy } from "./service/draft-document-log-policy";
import { migrateRoomAccessIndexes } from "./service/room-access-events";

const suite = suiteFor("database", "nats");
const indexBuildMutex = lazySync((sync) => sync.mutex(CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS));

const liveFunctionDefinition = async (): Promise<string> => {
  const [row] = await sql<{ definition: string }[]>`
    SELECT pg_get_functiondef('mail.enqueue_live_invalidation(uuid,uuid)'::regprocedure) AS definition
  `;
  if (!row) throw new Error("Mail live function missing");
  return row.definition;
};

/** Frozen predecessor startup gate, followed by its shared-function replacement.
 * Keep the baseline-only predicate independent of the current runner's accepted markers.
 */
const previousMailStartup = (previousLiveFunction: string) =>
  sql.begin(async (tx) => {
    await tx`SET LOCAL lock_timeout = '10s'`;
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('cloud.mail.migrations', 0))`;
    const applied = await tx<{ version: number; name: string }[]>`SELECT version, name FROM mail.schema_migrations ORDER BY version`;
    const foreign = applied.filter((row) => row.version !== 1 || row.name !== "baseline");
    if (foreign.length > 0) throw new Error("Previous Mail refuses non-baseline schema history");
    await tx.unsafe(previousLiveFunction).simple();
  });

/**
 * Mail's schema is a single baseline (`src/schema.sql`). These checks cover the
 * runner contract — a baseline and compatibility marker, an idempotent rerun,
 * and refusal of unsupported histories — plus schema invariants that are easy
 * to lose when the baseline is regenerated.
 */
suite("mail baseline schema", () => {
  test("keeps Core settings available while Mail metadata waits for a schema lock", async () => {
    const reader = await sql.reserve();
    let running: Promise<unknown> | undefined;
    try {
      await reader`BEGIN`.simple();
      await reader`LOCK TABLE mail.remote_resources IN ACCESS SHARE MODE`.simple();
      const [holder] = await reader<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      if (!holder) throw new Error("Schema lock holder missing");
      running = migrate().then(
        () => null,
        (error: unknown) => error,
      );
      let blocked = false;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const [row] = await sql<{ waiting: boolean }[]>`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE ${holder.pid}::int = ANY(pg_blocking_pids(pid))
        ) AS waiting`;
        if (row?.waiting) {
          blocked = true;
          break;
        }
        await Bun.sleep(10);
      }
      expect(blocked).toBe(true);
      await sql.begin(async (tx) => {
        await tx`LOCK TABLE settings.entries IN SHARE MODE NOWAIT`.simple();
      });
    } finally {
      await reader`ROLLBACK`.simple();
      reader.release();
      if (running) expect(await running).toBeNull();
    }
  });

  test("removes only the retired interface pilot override on every startup", async () => {
    await sql`INSERT INTO settings.entries (key, value)
      VALUES ('mail.ui_v2_pilot', 'retired-value'), ('mail.cleanup_test', 'keep-value')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    try {
      await migrate();
      await migrate();
      expect(await sql`SELECT key FROM settings.entries WHERE key = 'mail.ui_v2_pilot'`).toHaveLength(0);
      const [kept] = await sql<{ value: string }[]>`SELECT value FROM settings.entries WHERE key = 'mail.cleanup_test'`;
      expect(kept?.value).toBe("keep-value");
    } finally {
      await sql`DELETE FROM settings.entries WHERE key IN ('mail.ui_v2_pilot', 'mail.cleanup_test')`;
    }
  });

  test("records the baseline and compatibility markers once and preserves their timestamps on rerun", async () => {
    await migrate();
    const first = await sql<{ version: number; name: string; applied_at: Date }[]>`
      SELECT version, name, applied_at FROM mail.schema_migrations ORDER BY version
    `;
    expect(first.map(({ version, name }) => ({ version, name }))).toEqual([
      { version: 1, name: "baseline" },
      { version: 2, name: "principal_assignees" },
      { version: 3, name: "suggestions_per_author" },
      { version: 4, name: "one_reply_draft" },
      { version: 5, name: "rules_retired" },
      { version: 6, name: "summary_entries" },
      { version: 7, name: "internal_notes" },
    ]);
    await migrate();
    expect(
      await sql<
        { version: number; name: string; applied_at: Date }[]
      >`SELECT version, name, applied_at FROM mail.schema_migrations ORDER BY version`,
    ).toEqual(first);
  });

  test("installs the shared-draft derived index on upgrade and preserves valid builds on rerun", async () => {
    const indexes = () => sql<{ name: string; valid: boolean; column_name: string; predicate: string; oid: number }[]>`
      SELECT index_class.relname AS name, index_state.indisvalid AS valid, attribute.attname AS column_name,
        pg_get_expr(index_state.indpred, index_state.indrelid) AS predicate, index_class.oid::int AS oid
      FROM pg_index index_state JOIN pg_class index_class ON index_class.oid = index_state.indexrelid
      JOIN pg_attribute attribute ON attribute.attrelid = index_state.indrelid AND attribute.attnum = index_state.indkey[0]
      WHERE index_class.oid IN (to_regclass('mail.drafts_source_message_idx'),
        to_regclass('mail.drafts_shared_derived_message_idx')) ORDER BY index_class.relname`;
    await migrate();
    await migrateRoomAccessIndexes();
    const baseline = await indexes();
    expect(baseline.map(({ oid: _oid, ...shape }) => shape)).toEqual([
      {
        name: "drafts_shared_derived_message_idx",
        valid: true,
        column_name: "derived_from_message_id",
        predicate: "((edit_mode = 'shared'::text) AND (state = 'draft'::text))",
      },
      {
        name: "drafts_source_message_idx",
        valid: true,
        column_name: "source_message_id",
        predicate: "(source_message_id IS NOT NULL)",
      },
    ]);
    expect(
      await sql<{ redundant_index: string | null }[]>`SELECT to_regclass('mail.drafts_shared_source_message_idx') AS redundant_index`,
    ).toEqual([{ redundant_index: null }]);
    await sql`DROP INDEX mail.drafts_shared_derived_message_idx`.simple();
    await migrate();
    // Migration has completed; optional indexes belong to the background phase.
    expect(await indexes()).toHaveLength(1);
    expect(await migrateRoomAccessIndexes()).toBe("built");
    const upgraded = await indexes();
    expect(upgraded.find(({ name }) => name === "drafts_source_message_idx")?.oid).toBe(
      baseline.find(({ name }) => name === "drafts_source_message_idx")?.oid,
    );
    expect(upgraded.map(({ oid: _oid, ...shape }) => shape)).toEqual(baseline.map(({ oid: _oid, ...shape }) => shape));
    await migrate();
    expect(await indexes()).toEqual(upgraded);
  });

  test("validates the consolidation count after upgrading metadata-only columns", async () => {
    await sql`ALTER TABLE mail.drafts DROP COLUMN consolidated_count`.simple();
    await migrate();
    const [constraint] = await sql<{ validated: boolean }[]>`SELECT convalidated AS validated FROM pg_constraint
      WHERE conrelid = 'mail.drafts'::regclass AND conname = 'drafts_consolidated_count_check'`;
    expect(constraint).toEqual({ validated: true });
  });

  test("upgrades list link provenance once without changing existing conversation links", async () => {
    const [mailbox] = await sql<{ id: string }[]>`INSERT INTO mail.mailboxes (short_id, name)
      VALUES (${newShortId()}, 'List link upgrade') RETURNING id`;
    const [conversation] = await sql<{ id: string }[]>`INSERT INTO mail.conversations (short_id, mailbox_id, latest_message_at)
      VALUES (${newShortId()}, ${mailbox!.id}::uuid, '2026-11-01T10:00:00Z') RETURNING id`;
    const [message] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents (short_id, mailbox_id, content_hash, internal_date)
      VALUES (${newShortId()}, ${mailbox!.id}::uuid, ${"c".repeat(64)}, '2026-11-01T10:00:00Z') RETURNING id`;
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
      VALUES (${conversation!.id}::uuid, ${message!.id}::uuid, 0, 'headers')`;
    const before = await sql`SELECT * FROM mail.conversation_messages WHERE message_id = ${message!.id}::uuid`;
    await sql`ALTER TABLE mail.conversation_messages DROP CONSTRAINT conversation_messages_added_by_check`.simple();
    await sql`ALTER TABLE mail.conversation_messages ADD CONSTRAINT conversation_messages_added_by_check
      CHECK (added_by = ANY (ARRAY['provider', 'headers', 'heuristic', 'manual', 'outbox'])) NOT VALID`.simple();
    try {
      await migrate();
      const first = await sql`SELECT oid::text, pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conrelid = 'mail.conversation_messages'::regclass AND conname = 'conversation_messages_added_by_check'`;
      expect(first[0]!.definition).toContain("'list'");
      await migrate();
      expect(
        await sql`SELECT oid::text, pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conrelid = 'mail.conversation_messages'::regclass AND conname = 'conversation_messages_added_by_check'`,
      ).toEqual(first);
      expect(await sql`SELECT * FROM mail.conversation_messages WHERE message_id = ${message!.id}::uuid`).toEqual(before);
    } finally {
      await migrate();
    }
  });

  test("adopts legacy drafts once, keeps their content and timestamps, and allows new untouched suggestions", async () => {
    const [mailbox] = await sql<{ id: string }[]>`INSERT INTO mail.mailboxes (short_id, name)
      VALUES (${newShortId()}, 'Suggestion adoption upgrade') RETURNING id`;
    const mailboxId = mailbox!.id;
    try {
      const [sender] = await sql<{ id: string }[]>`INSERT INTO mail.sender_identities
        (short_id, mailbox_id, label, from_address, automation_policy, status)
        VALUES (${newShortId()}, ${mailboxId}::uuid, 'Sender', 'upgrade@example.test', 'disabled', 'verified') RETURNING id`;
      await sql`ALTER TABLE mail.drafts DROP COLUMN adopted_at CASCADE`.simple();
      const ids: string[] = [];
      for (const author of ["user", "service_account"]) {
        const [draft] = await sql<{ id: string }[]>`INSERT INTO mail.drafts
          (short_id, mailbox_id, sender_identity_id, author_kind, author_id, last_editor_kind, last_editor_id,
            subject, body_markdown, created_at, updated_at)
          VALUES (${newShortId()}, ${mailboxId}::uuid, ${sender!.id}::uuid, ${author}, ${crypto.randomUUID()}::uuid,
            'service_account', ${crypto.randomUUID()}::uuid, 'Legacy draft', 'Keep this content',
            '2026-10-01T00:00:00Z', '2026-10-02T00:00:00Z') RETURNING id`;
        ids.push(draft!.id);
      }
      const before = await sql`SELECT id, subject, body_markdown, author_kind, author_id, updated_at
        FROM mail.drafts WHERE id = ANY(${sql.array(ids, "UUID")}) ORDER BY id`;
      await migrate();
      expect(
        await sql`SELECT id, subject, body_markdown, author_kind, author_id, updated_at
        FROM mail.drafts WHERE id = ANY(${sql.array(ids, "UUID")}) ORDER BY id`,
      ).toEqual(before);
      expect((await sql`SELECT id FROM mail.drafts WHERE id = ANY(${sql.array(ids, "UUID")}) AND adopted_at IS NOT NULL`).length).toBe(2);
      const [fresh] = await sql<{ id: string }[]>`INSERT INTO mail.drafts
        (short_id, mailbox_id, sender_identity_id, author_kind, author_id, last_editor_kind, last_editor_id)
        VALUES (${newShortId()}, ${mailboxId}::uuid, ${sender!.id}::uuid, 'service_account', ${crypto.randomUUID()}::uuid,
          'service_account', ${crypto.randomUUID()}::uuid) RETURNING id`;
      await migrate();
      const [unchanged] = await sql<{ adopted_at: Date | null }[]>`SELECT adopted_at FROM mail.drafts WHERE id = ${fresh!.id}::uuid`;
      expect(unchanged!.adopted_at).toBeNull();
    } finally {
      await migrate();
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    }
  });

  test("F6 replaces per-author suggestion slots with one reply slot and forbids older startup", async () => {
    await migrate();
    const [index] = await sql<{ definition: string }[]>`SELECT indexdef AS definition FROM pg_indexes
      WHERE schemaname = 'mail' AND indexname = 'drafts_one_open_reply_idx'`;
    expect(index?.definition).toContain("UNIQUE");
    expect(index?.definition).toContain("conversation_id");
    expect(index?.definition).toContain("sending");
    expect(index?.definition).toContain("origin = 'user'");
    expect(
      await sql`SELECT indexname FROM pg_indexes WHERE schemaname = 'mail'
        AND indexname IN ('drafts_untouched_suggestion_idx', 'drafts_untouched_suggestion_author_idx')`,
    ).toHaveLength(0);
    const before = await liveFunctionDefinition();
    await expect(previousMailStartup(before)).rejects.toThrow("Previous Mail refuses");
    expect(await liveFunctionDefinition()).toBe(before);
  });

  test("moves earlier Code-branch markers to the released numbering and keeps their timestamps", async () => {
    await migrate();
    const original = await sql<
      { version: number; name: string; applied_at: Date; details: unknown }[]
    >`SELECT * FROM mail.schema_migrations ORDER BY version`;
    const retiredAt = new Date("2026-11-01T12:00:00Z");
    const suggestionsAt = new Date("2026-11-02T12:00:00Z");
    try {
      // Earlier Code-branch history: retirement at 3, suggestions at 4, F6 not yet run.
      await sql`DELETE FROM mail.schema_migrations WHERE version IN (3, 4, 5, 6, 7)`;
      await sql`INSERT INTO mail.schema_migrations(version, name, applied_at)
        VALUES (3, 'rules_retired', ${retiredAt}), (4, 'suggestions_per_author', ${suggestionsAt})`;
      await migrate();
      const after = await sql<{ version: number; name: string; applied_at: Date }[]>`
        SELECT version, name, applied_at FROM mail.schema_migrations ORDER BY version`;
      expect(after.map(({ version, name }) => ({ version, name }))).toEqual([
        { version: 1, name: "baseline" },
        { version: 2, name: "principal_assignees" },
        { version: 3, name: "suggestions_per_author" },
        { version: 4, name: "one_reply_draft" },
        { version: 5, name: "rules_retired" },
        { version: 6, name: "summary_entries" },
        { version: 7, name: "internal_notes" },
      ]);
      expect(after.find((row) => row.name === "suggestions_per_author")!.applied_at).toEqual(suggestionsAt);
      expect(after.find((row) => row.name === "rules_retired")!.applied_at).toEqual(retiredAt);
      await migrate();
      expect(
        await sql<
          { version: number; name: string; applied_at: Date }[]
        >`SELECT version, name, applied_at FROM mail.schema_migrations ORDER BY version`,
      ).toEqual(after);
    } finally {
      await sql`DELETE FROM mail.schema_migrations`;
      for (const row of original)
        await sql`INSERT INTO mail.schema_migrations(version, name, applied_at, details)
          VALUES (${row.version}, ${row.name}, ${row.applied_at}, ${row.details}::jsonb)`;
    }
  });

  test("serializes concurrent runs behind a transaction-scoped guard", async () => {
    await Promise.all([migrate(), migrate(), migrate()]);
    const rows = await sql<{ version: number }[]>`SELECT version FROM mail.schema_migrations ORDER BY version`;
    expect(rows).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }, { version: 7 }]);
    // pg_locks spans the whole server; other databases on it may hold advisory locks of their own.
    const [locks] = await sql<{ held: number }[]>`
      SELECT count(*)::int AS held
      FROM pg_locks
      WHERE locktype = 'advisory'
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
    `;
    expect(locks?.held).toBe(0);
  });

  test("refuses a database left behind by the removed migration chain", async () => {
    await migrate();
    await sql`INSERT INTO mail.schema_migrations (version, name) VALUES (126, 'drop_legacy_automation_authority')`;
    try {
      await expect(migrate()).rejects.toThrow(/does not support.*schema history/);
    } finally {
      await sql`DELETE FROM mail.schema_migrations WHERE version = 126`;
    }
    await migrate();
  });

  test("refuses an unknown newer schema before replacing functions or changing recorded data", async () => {
    await migrate();
    const [mailbox] = await sql<{ id: string }[]>`INSERT INTO mail.mailboxes (short_id, name)
      VALUES (${newShortId()}, 'Newer schema data') RETURNING id`;
    if (!mailbox) throw new Error("Newer schema fixture missing");
    await sql`INSERT INTO mail.schema_migrations (version, name) VALUES (8, 'future_schema')`;
    try {
      const before = await sql`SELECT * FROM mail.schema_migrations ORDER BY version`;
      const live = await liveFunctionDefinition();
      const failure = await migrate().then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      expect(String(failure)).toContain("8 (future_schema)");
      expect(String(failure)).toContain("Use an image compatible with this schema");
      expect(String(failure)).not.toContain("DROP SCHEMA");
      expect(await liveFunctionDefinition()).toBe(live);
      expect(await sql`SELECT * FROM mail.schema_migrations ORDER BY version`).toEqual(before);
      expect(await sql<{ name: string }[]>`SELECT name FROM mail.mailboxes WHERE id = ${mailbox.id}::uuid`).toEqual([
        { name: "Newer schema data" },
      ]);
    } finally {
      await sql`DELETE FROM mail.schema_migrations WHERE version = 8`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailbox.id}::uuid`;
    }
    await migrate();
  });

  test("adds capability upload metadata to an existing installation and preserves it on rerun", async () => {
    await migrate();
    await sql`ALTER TABLE mail.draft_attachment_uploads DROP COLUMN capability_revision`;
    await sql`ALTER TABLE mail.draft_attachment_uploads DROP COLUMN capability_write_started`;
    await migrate();
    await migrate();
    const columns = await sql<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }[]>`
      SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'mail' AND table_name = 'draft_attachment_uploads'
        AND column_name IN ('capability_revision', 'capability_write_started') ORDER BY column_name
    `;
    expect(columns).toEqual([
      { column_name: "capability_revision", data_type: "bigint", is_nullable: "YES", column_default: null },
      { column_name: "capability_write_started", data_type: "boolean", is_nullable: "NO", column_default: "false" },
    ]);
  });

  test("upgrades a 0.76 mailbox without the explicit-mode flag and runs the shared-default migration", async () => {
    const [mailbox] = await sql<{ id: string }[]>`INSERT INTO mail.mailboxes (short_id, name, draft_edit_mode)
      VALUES (${newShortId()}, 'Shared default upgrade', 'lock') RETURNING id`;
    if (!mailbox) throw new Error("Shared default upgrade fixture missing");
    try {
      await sql`ALTER TABLE mail.mailboxes DROP COLUMN draft_edit_mode_explicit`.simple();
      await migrate();
      const [column] = await sql<{ not_null: boolean; default_value: string }[]>`
        SELECT a.attnotnull AS not_null, pg_get_expr(d.adbin, d.adrelid) AS default_value
        FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = 'mail.mailboxes'::regclass AND a.attname = 'draft_edit_mode_explicit' AND NOT a.attisdropped
      `;
      expect(column).toEqual({ not_null: true, default_value: "false" });
      expect(await migrateDraftDocumentLogPolicy()).toBe(true);
      await stopDraftDocumentPruning();
      expect(await migrateSharedDrafts()).toMatchObject({ completed: true });
      expect(
        await sql<
          { draft_edit_mode: string; draft_edit_mode_explicit: boolean }[]
        >`SELECT draft_edit_mode, draft_edit_mode_explicit FROM mail.mailboxes WHERE id = ${mailbox.id}::uuid`,
      ).toEqual([{ draft_edit_mode: "shared", draft_edit_mode_explicit: false }]);
    } finally {
      await stopDraftDocumentPruning();
      await migrate();
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailbox.id}::uuid`;
    }
  });

  test("adds tables and indexes created after the baseline to a database installed before them", async () => {
    await migrate();
    await sql`DROP TABLE mail.personal_mailbox_preferences`;
    await sql`DROP TABLE mail.personal_preferences`;
    await sql`DROP INDEX mail.message_contents_hydration_claim_idx`;
    await sql`DROP INDEX mail.sync_runs_resource_not_completed_idx`;
    await sql`ALTER TABLE mail.outbox_submissions DROP COLUMN sent_copy_pending`;
    await sql`ALTER TABLE mail.message_contents DROP COLUMN receipt_pending`;
    await sql`ALTER TABLE mail.drafts DROP COLUMN signature_template_id`;
    await migrate();
    const [shape] = await sql<
      {
        table_exists: boolean;
        personal_preferences_exists: boolean;
        claim_index_exists: boolean;
        sync_run_state_index_exists: boolean;
        sent_copy_index_exists: boolean;
        sent_copy_pending: string | null;
        receipt_pending: string | null;
        signature_template_id: boolean;
        signature_template_fk: boolean;
        versions: number;
      }[]
    >`
      SELECT
        to_regclass('mail.personal_mailbox_preferences') IS NOT NULL AS table_exists,
        to_regclass('mail.personal_preferences') IS NOT NULL AS personal_preferences_exists,
        to_regclass('mail.message_contents_hydration_claim_idx') IS NOT NULL AS claim_index_exists,
        to_regclass('mail.sync_runs_resource_not_completed_idx') IS NOT NULL AS sync_run_state_index_exists,
        to_regclass('mail.outbox_sent_copy_pending_idx') IS NOT NULL AS sent_copy_index_exists,
        (
          SELECT pg_get_expr(d.adbin, d.adrelid)
          FROM pg_attribute a
          JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
          WHERE a.attrelid = 'mail.outbox_submissions'::regclass AND a.attname = 'sent_copy_pending' AND a.attnotnull
        ) AS sent_copy_pending,
        (
          SELECT pg_get_expr(d.adbin, d.adrelid)
          FROM pg_attribute a
          JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
          WHERE a.attrelid = 'mail.message_contents'::regclass AND a.attname = 'receipt_pending' AND a.attnotnull
        ) AS receipt_pending,
        EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'mail.drafts'::regclass
          AND attname = 'signature_template_id' AND NOT attisdropped AND NOT attnotnull
          AND atttypid = 'uuid'::regtype) AS signature_template_id,
        EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'mail.drafts'::regclass
          AND confrelid = 'mail.compose_templates'::regclass AND confdeltype = 'n'
          AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = 'mail.drafts'::regclass
            AND attname = 'signature_template_id' AND NOT attisdropped)]) AS signature_template_fk,
        (SELECT count(*)::int FROM mail.schema_migrations) AS versions
    `;
    // Compatible additions leave the baseline and the existing compatibility marker unchanged.
    expect(shape).toEqual({
      table_exists: true,
      personal_preferences_exists: true,
      claim_index_exists: true,
      sync_run_state_index_exists: true,
      sent_copy_index_exists: true,
      sent_copy_pending: "false",
      receipt_pending: "false",
      signature_template_id: true,
      signature_template_fk: true,
      versions: 7,
    });
  });

  test("installs immutable mailbox logos on an older baseline and preserves the FK/index contract on rerun", async () => {
    await migrate();
    await sql`ALTER TABLE mail.mailboxes DROP COLUMN logo_version_id`;
    await sql`ALTER TABLE mail.outbox_submissions DROP COLUMN inline_logo_version_id`;
    await sql`DROP TABLE mail.mailbox_logo_versions`;
    await migrate();
    await migrate();
    const [shape] = await sql<
      {
        table_exists: boolean;
        blob_fk: boolean;
        mailbox_fk: boolean;
        outbox_fk: boolean;
        mailbox_index: boolean;
        outbox_index: boolean;
        checks: number;
      }[]
    >`
      SELECT to_regclass('mail.mailbox_logo_versions') IS NOT NULL AS table_exists,
        EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'mail.mailboxes'::regclass AND confrelid = 'mail.mailbox_logo_versions'::regclass AND confdeltype = 'a') AS mailbox_fk,
        EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'mail.outbox_submissions'::regclass AND confrelid = 'mail.mailbox_logo_versions'::regclass AND confdeltype = 'n') AS outbox_fk,
        EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'mail.mailbox_logo_versions'::regclass
          AND confrelid = 'mail.message_part_blobs'::regclass AND confdeltype = 'r') AS blob_fk,
        to_regclass('mail.mailbox_logo_versions_mailbox_idx') IS NOT NULL AS mailbox_index,
        EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = 'mail.outbox_inline_logo_version_idx'::regclass AND indpred IS NOT NULL) AS outbox_index,
        (SELECT count(*)::int FROM pg_constraint WHERE conrelid = 'mail.mailbox_logo_versions'::regclass AND contype = 'c') AS checks
    `;
    expect(shape).toEqual({
      table_exists: true,
      blob_fk: true,
      mailbox_fk: true,
      outbox_fk: true,
      mailbox_index: true,
      outbox_index: true,
      checks: 9,
    });
  });

  test("upgrades human assignments once, preserves both account kinds, and blocks previous startup before it overwrites live functions", async () => {
    await migrate();
    const suffix = crypto.randomUUID();
    const [user] = await sql<
      { id: string }[]
    >`INSERT INTO auth.users (uid, provider, profile) VALUES (${`assignee-migration-${suffix}`}, 'local', 'user') RETURNING id`;
    const [mailbox] = await sql<
      { id: string }[]
    >`INSERT INTO mail.mailboxes (short_id, name) VALUES (${newShortId()}, 'Assignee migration') RETURNING id`;
    if (!user || !mailbox) throw new Error("Migration fixture missing");
    const [conversation] = await sql<{ id: string; updated_at: Date }[]>`
      INSERT INTO mail.conversations (short_id, mailbox_id, latest_message_at, assignee_user_id)
      VALUES (${newShortId()}, ${mailbox.id}::uuid, now(), ${user.id}::uuid) RETURNING id, updated_at
    `;
    if (!conversation) throw new Error("Migration conversation missing");
    try {
      await sql`DROP TABLE mail.conversation_assignees`;
      await migrate();
      const rows = await sql<
        { user_id: string; assigned_at: Date }[]
      >`SELECT user_id, assigned_at FROM mail.conversation_assignees WHERE conversation_id = ${conversation.id}::uuid`;
      expect(rows).toEqual([{ user_id: user.id, assigned_at: conversation.updated_at }]);
      // Simulate the existing user-only relation, not just a missing post-baseline table.
      // Keep previousMailStartup frozen: a real retirement marker must still refuse old startup.
      await sql`ALTER TABLE mail.conversation_assignees DROP COLUMN principal_id`;
      await sql`ALTER TABLE mail.conversation_assignees DROP COLUMN service_account_id`;
      await sql`ALTER TABLE mail.conversation_assignees ALTER COLUMN user_id SET NOT NULL`;
      await sql`ALTER TABLE mail.conversation_assignees ADD PRIMARY KEY (conversation_id, user_id)`;
      // The schema before both compatibility markers.
      await sql`DELETE FROM mail.schema_migrations WHERE version IN (2, 3, 4, 5, 6, 7)`;
      // This is the preceding function body: only people receive assignment updates.
      const previousLive = (await liveFunctionDefinition()).replaceAll("assignee.principal_id", "assignee.user_id");
      expect(previousLive).toContain("assignee.user_id");
      expect(previousLive).not.toContain("assignee.principal_id");
      // Positive control: the frozen previous startup gate accepts the actual old schema.
      await previousMailStartup(previousLive);
      expect(await liveFunctionDefinition()).toBe(previousLive);
      await sql`INSERT INTO mail.activity_events (mailbox_id, conversation_id, actor_kind, action, outcome)
        VALUES (${mailbox.id}::uuid, ${conversation.id}::uuid, 'system', 'conversation.assigned', 'confirmed')`;
      await migrate();
      const upgradedLive = await liveFunctionDefinition();
      expect(upgradedLive).toContain("assignee.principal_id");
      expect(await sql<{ version: number; name: string }[]>`SELECT version, name FROM mail.schema_migrations ORDER BY version`).toEqual([
        { version: 1, name: "baseline" },
        { version: 2, name: "principal_assignees" },
        { version: 3, name: "suggestions_per_author" },
        { version: 4, name: "one_reply_draft" },
        { version: 5, name: "rules_retired" },
        { version: 6, name: "summary_entries" },
        { version: 7, name: "internal_notes" },
      ]);
      // The marker excludes the predecessor even before the first account assignment.
      await expect(previousMailStartup(previousLive)).rejects.toThrow("Previous Mail refuses non-baseline schema history");
      expect(await liveFunctionDefinition()).toBe(upgradedLive);
      expect(
        await sql<
          { user_id: string; assigned_at: Date }[]
        >`SELECT user_id, assigned_at FROM mail.conversation_assignees WHERE conversation_id = ${conversation.id}::uuid`,
      ).toEqual(rows);
      for (const kind of ["agent", "standalone"] as const) {
        const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind)
          VALUES (${`Migration ${kind} ${suffix}`}, ${kind}) RETURNING id`;
        if (!account) throw new Error("Migration account missing");
        try {
          await sql`INSERT INTO mail.conversation_assignees (conversation_id, service_account_id, assigned_at)
            VALUES (${conversation.id}::uuid, ${account.id}::uuid, ${new Date("2026-10-01T12:00:00.000Z")})`;
          // Bun SQL queries are lazy: await them before asserting the rejection.
          const bothPrincipals = await sql`INSERT INTO mail.conversation_assignees (conversation_id, user_id, service_account_id)
            VALUES (${conversation.id}::uuid, ${user.id}::uuid, ${account.id}::uuid)`.then(
            () => null,
            (error: unknown) => error,
          );
          expect(bothPrincipals).toMatchObject({ constraint: "conversation_assignees_principal_check" });
          const noPrincipal = await sql`INSERT INTO mail.conversation_assignees (conversation_id)
            VALUES (${conversation.id}::uuid)`.then(
            () => null,
            (error: unknown) => error,
          );
          expect(noPrincipal).toMatchObject({ errno: "23502" });
          await migrate();
          const [assignment] = await sql<{ user_id: string | null; principal_id: string; assigned_at: Date }[]>`
            SELECT user_id, principal_id, assigned_at FROM mail.conversation_assignees
            WHERE conversation_id = ${conversation.id}::uuid AND service_account_id = ${account.id}::uuid`;
          expect(assignment).toEqual({ user_id: null, principal_id: account.id, assigned_at: new Date("2026-10-01T12:00:00.000Z") });
          await expect(previousMailStartup(previousLive)).rejects.toThrow("Previous Mail refuses non-baseline schema history");
          expect(await liveFunctionDefinition()).toBe(upgradedLive);
          // Exercise the real activity trigger and NOT NULL platform ordering key after refused startup.
          await sql`INSERT INTO mail.activity_events (mailbox_id, conversation_id, actor_kind, action, outcome)
            VALUES (${mailbox.id}::uuid, ${conversation.id}::uuid, 'system', 'conversation.assigned', 'confirmed')`;
          expect(
            await sql`SELECT ordering_key FROM events.outbox
            WHERE app_id = 'mail' AND ordering_key = ${`${mailbox.id}:${account.id}`}`,
          ).toHaveLength(1);
          expect(
            await sql<{ user_id: string; assigned_at: Date }[]>`SELECT user_id, assigned_at FROM mail.conversation_assignees
            WHERE conversation_id = ${conversation.id}::uuid AND user_id = ${user.id}::uuid`,
          ).toEqual(rows);
        } finally {
          await sql`DELETE FROM auth.service_accounts WHERE id = ${account.id}::uuid`;
        }
        expect(await sql`SELECT 1 FROM mail.conversation_assignees WHERE principal_id = ${account.id}::uuid`).toHaveLength(0);
      }
      await sql`DELETE FROM mail.conversation_assignees WHERE conversation_id = ${conversation.id}::uuid`;
      await migrate();
      expect(await sql`SELECT 1 FROM mail.conversation_assignees WHERE conversation_id = ${conversation.id}::uuid`).toHaveLength(0);
    } finally {
      await migrate();
      await sql`DELETE FROM events.outbox WHERE app_id = 'mail' AND split_part(ordering_key, ':', 1) = ${mailbox.id}`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailbox.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${user.id}::uuid`;
    }
  });

  test("reruns without waiting for the lock a concurrent index build holds on messages", async () => {
    await migrate();
    const build = await sql.reserve();
    try {
      // CREATE INDEX CONCURRENTLY holds this lock for as long as the build runs.
      await build`BEGIN`.simple();
      await build`LOCK TABLE mail.message_contents IN SHARE UPDATE EXCLUSIVE MODE`.simple();
      const startedAt = performance.now();
      await migrate();
      expect(performance.now() - startedAt).toBeLessThan(5_000);
    } finally {
      await build`ROLLBACK`.simple();
      build.release();
    }
  });

  test("message repair indexes build outside startup and permit writers while an old snapshot holds the build", async () => {
    await migrate();
    // Another replica holds the shared Mail build lease.
    const mutex = indexBuildMutex();
    const otherBuild = await mutex.acquire({ resource: "mail:indexes" });
    if (!otherBuild) throw new Error("Missing fixture index-build lease");
    try {
      expect(await buildMessageRepairIndexes()).toBe("busy");
    } finally {
      await mutex.release(otherBuild);
    }
    const snapshot = await sql.reserve();
    let building: ReturnType<typeof buildMessageRepairIndexes> | undefined;
    try {
      await snapshot`BEGIN ISOLATION LEVEL REPEATABLE READ`.simple();
      await snapshot`SELECT 1`.simple();
      building = buildMessageRepairIndexes();
      const deadline = Date.now() + 10_000;
      let waiting = false;
      while (Date.now() < deadline) {
        const [progress] = await sql<{ waiting: boolean }[]>`SELECT EXISTS (
          SELECT 1 FROM pg_stat_progress_create_index
          WHERE relid = 'mail.message_contents'::regclass AND phase = 'waiting for old snapshots'
        ) AS waiting`;
        if (progress?.waiting) {
          waiting = true;
          break;
        }
        await Bun.sleep(25);
      }
      expect(waiting).toBe(true);
      await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout = '2s'`.simple();
        // The lock every INSERT/UPDATE needs must stay available during construction.
        await tx`LOCK TABLE mail.message_contents IN ROW EXCLUSIVE MODE`.simple();
      });
      const started = performance.now();
      await migrate();
      expect(performance.now() - started).toBeLessThan(5_000);
    } finally {
      await snapshot`ROLLBACK`.simple();
      snapshot.release();
      await building;
    }
    expect(await building).toBe("built");
    expect(await buildMessageRepairIndexes()).toBe("ready");
    const otherTableBuild = await mutex.acquire({ resource: "mail:indexes" });
    if (!otherTableBuild) throw new Error("Missing fixture index-build lease");
    try {
      // Valid indexes need no lease and must not defer later startup work as busy.
      expect(await buildMessageRepairIndexes()).toBe("ready");
    } finally {
      await mutex.release(otherTableBuild);
    }
    for (const index of MESSAGE_REPAIR_INDEXES) {
      const [state] = await sql<{ valid: boolean }[]>`SELECT indisvalid AS valid FROM pg_index
        WHERE indexrelid = to_regclass(${`mail.${index.name}`})`;
      expect(state?.valid).toBe(true);
    }
  }, 30_000);

  test("leaves the optional BM25 index to installations with pg_textsearch", async () => {
    const [extension] = await sql<{ installed: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_textsearch') AS installed
    `;
    const outcome = await buildOptionalSearchIndex();
    const [index] = await sql<{ present: boolean }[]>`
      SELECT to_regclass('mail.message_contents_bm25_idx') IS NOT NULL AS present
    `;
    if (extension?.installed) {
      expect(["built", "ready"]).toContain(outcome);
      expect(index?.present).toBe(true);
    } else {
      expect(outcome).toBe("unavailable");
      expect(index?.present).toBe(false);
    }
  });

  test("builds the BM25 index once at a time without session locks, and replaces a broken one", async () => {
    const [extension] = await sql<{ available: boolean; installed: boolean }[]>`
      SELECT
        EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_textsearch') AS available,
        EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_textsearch') AS installed
    `;
    // Native-only servers still cover the fallback above. An extension-capable server must
    // exercise the build: a missing preload or failed template setup must never pass silently.
    if (!extension?.available) return;
    expect(extension.installed, "pg_textsearch is available but was not enabled by integration setup; check its preload").toBe(true);
    const index = async () => {
      const [row] = await sql<{ method: string | null; valid: boolean | null }[]>`
        SELECT
          (SELECT am.amname FROM pg_class c JOIN pg_am am ON am.oid = c.relam WHERE c.oid = to_regclass('mail.message_contents_bm25_idx')) AS method,
          (SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass('mail.message_contents_bm25_idx')) AS valid
      `;
      return row;
    };
    const buildRuns = async () => {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const [row] = await sql<{ pid: number }[]>`
          SELECT pid FROM pg_stat_progress_create_index WHERE index_relid = to_regclass('mail.message_contents_bm25_idx')
        `;
        if (row) return row.pid;
        await Bun.sleep(25);
      }
      throw new Error("The index build did not start");
    };
    const advisoryLocks = async () => {
      const [row] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM pg_locks
        WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
      `;
      return row?.count;
    };
    // An open write keeps a concurrent build waiting, so each check sees the build while it runs.
    const writer = await sql.reserve();
    const other = await sql.reserve();
    try {
      // An index of another kind under the name is replaced.
      await sql`DROP INDEX IF EXISTS mail.message_contents_bm25_idx`;
      await sql`CREATE INDEX message_contents_bm25_idx ON mail.message_contents (id)`;
      expect(await buildOptionalSearchIndex()).toBe("built");
      expect(await index()).toEqual({ method: "bm25", valid: true });

      // While one start builds, another one leaves the build alone, and neither holds a session lock.
      await sql`DROP INDEX mail.message_contents_bm25_idx`;
      await writer`BEGIN`.simple();
      await writer`LOCK TABLE mail.message_contents IN ROW EXCLUSIVE MODE`.simple();
      const build = buildOptionalSearchIndex();
      await buildRuns();
      expect(await buildOptionalSearchIndex()).toBe("busy");
      expect(await advisoryLocks()).toBe(0);
      await writer`COMMIT`.simple();
      expect(await build).toBe("built");
      expect(await index()).toEqual({ method: "bm25", valid: true });
      expect(await buildOptionalSearchIndex()).toBe("ready");

      // A build that another process still runs is left alone.
      await sql`DROP INDEX mail.message_contents_bm25_idx`;
      await writer`BEGIN`.simple();
      await writer`LOCK TABLE mail.message_contents IN ROW EXCLUSIVE MODE`.simple();
      const running = other`
        CREATE INDEX CONCURRENTLY message_contents_bm25_idx ON mail.message_contents USING bm25 (plain_text) WITH (text_config = 'simple')
      `
        .simple()
        .then(
          () => "built",
          () => "interrupted",
        );
      const pid = await buildRuns();
      expect(await buildOptionalSearchIndex()).toBe("busy");

      // An interrupted build leaves an invalid index, which the next start replaces.
      await sql`SELECT pg_cancel_backend(${pid}::int)`;
      expect(await running).toBe("interrupted");
      await writer`COMMIT`.simple();
      expect(await index()).toEqual({ method: "bm25", valid: false });
      expect(await buildOptionalSearchIndex()).toBe("built");
      expect(await index()).toEqual({ method: "bm25", valid: true });
    } finally {
      await writer`ROLLBACK`.simple();
      writer.release();
      other.release();
    }
  });

  test("builds the backfill activity index concurrently while foreground activity remains writable", async () => {
    await sql`DROP INDEX CONCURRENTLY IF EXISTS mail.activity_events_backfill_operation_idx`.simple();
    await migrate();
    const [before] = await sql<{ present: boolean }[]>`
      SELECT to_regclass('mail.activity_events_backfill_operation_idx') IS NOT NULL AS present`;
    expect(before?.present).toBe(false);
    const [mailbox] = await sql<{ id: string }[]>`
      INSERT INTO mail.mailboxes (short_id, name) VALUES (${newShortId()}, 'Concurrent activity index') RETURNING id`;
    const writer = await sql.reserve();
    const foreground = await sql.reserve();
    let build: ReturnType<typeof buildBackfillActivityIndex> | undefined;
    try {
      await writer`BEGIN`.simple();
      await writer`LOCK TABLE mail.activity_events IN ROW EXCLUSIVE MODE`.simple();
      build = buildBackfillActivityIndex();
      let started = false;
      for (let attempt = 0; attempt < 200; attempt++) {
        const progress = await sql`SELECT pid FROM pg_stat_progress_create_index
          WHERE datname = current_database() AND relid = 'mail.activity_events'::regclass`;
        if (progress.length) {
          started = true;
          break;
        }
        await Bun.sleep(25);
      }
      expect(started).toBe(true);
      // NOWAIT is a lock-compatibility guard, independent of machine speed.
      await foreground`BEGIN`.simple();
      await foreground`LOCK TABLE mail.activity_events IN ROW EXCLUSIVE MODE NOWAIT`.simple();
      const inserted = await foreground`INSERT INTO mail.activity_events (mailbox_id, actor_kind, action, outcome)
        VALUES (${mailbox!.id}::uuid, 'system', 'index.guard', 'confirmed') RETURNING id`;
      expect(inserted).toHaveLength(1);
      await foreground`COMMIT`.simple();
      await writer`COMMIT`.simple();
      expect(await build).toBe("built");
      expect(await buildBackfillActivityIndex()).toBe("ready");
      const [index] = await sql<{ valid: boolean; unique: boolean }[]>`
        SELECT indisvalid AND indisready AND indislive AS valid, indisunique AS unique
        FROM pg_index WHERE indexrelid = 'mail.activity_events_backfill_operation_idx'::regclass`;
      expect(index).toEqual({ valid: true, unique: true });
    } finally {
      await foreground`ROLLBACK`.simple();
      await writer`ROLLBACK`.simple();
      await build;
      foreground.release();
      writer.release();
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailbox!.id}::uuid`;
    }
  });

  test("builds the command target index once without session locks, and replaces an interrupted build", async () => {
    await migrate();
    const index = async () => {
      const [row] = await sql<{ oid: string; valid: boolean; definition: string }[]>`
        SELECT indexrelid::text AS oid, indisvalid AND indisready AND indislive AS valid,
          pg_get_indexdef(indexrelid) AS definition
        FROM pg_index WHERE indexrelid = to_regclass('mail.commands_message_target_idx')
      `;
      return row;
    };
    const expectValidIndex = async () => {
      const row = await index();
      expect(row?.valid).toBe(true);
      expect(row?.definition).toContain("USING btree (mailbox_id, ((target ->> 'remoteMessageRefId'::text)), kind)");
      expect(row?.definition).toContain("WHERE (target ? 'remoteMessageRefId'::text)");
      return row!;
    };
    const buildRuns = async () => {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const [row] = await sql<{ pid: number }[]>`
          SELECT pid FROM pg_stat_progress_create_index
          WHERE datname = current_database() AND relid = to_regclass('mail.commands')
        `;
        if (row) return row.pid;
        await Bun.sleep(25);
      }
      throw new Error("The command target index build did not start");
    };
    const expectNoAdvisoryLocks = async () => {
      const [row] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM pg_locks
        WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
      `;
      expect(row?.count).toBe(0);
    };

    expect(["built", "ready"]).toContain(await buildCommandTargetIndex());
    const first = await expectValidIndex();
    expect(await buildCommandTargetIndex()).toBe("ready");
    expect((await index())?.oid).toBe(first.oid);
    await expectNoAdvisoryLocks();

    const writer = await sql.reserve();
    const other = await sql.reserve();
    let build: ReturnType<typeof buildCommandTargetIndex> | undefined;
    let running: Promise<string> | undefined;
    let otherPid: number | undefined;
    try {
      const [backend] = await other<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      if (!backend) throw new Error("Missing reserved index build backend");
      otherPid = backend.pid;
      // A second Mail start cannot enter while the first holds the shared index-build lease.
      await sql`DROP INDEX CONCURRENTLY mail.commands_message_target_idx`.simple();
      await writer`BEGIN`.simple();
      await writer`LOCK TABLE mail.commands IN ROW EXCLUSIVE MODE`.simple();
      build = buildCommandTargetIndex();
      await buildRuns();
      expect(await buildCommandTargetIndex()).toBe("busy");
      await expectNoAdvisoryLocks();
      await writer`COMMIT`.simple();
      expect(await build).toBe("built");
      await expectValidIndex();

      // An operator's build runs without Mail's lease and must also be left alone.
      await sql`DROP INDEX CONCURRENTLY mail.commands_message_target_idx`.simple();
      await writer`BEGIN`.simple();
      await writer`LOCK TABLE mail.commands IN ROW EXCLUSIVE MODE`.simple();
      running = other`CREATE INDEX CONCURRENTLY commands_message_target_idx ON mail.commands (id)`.simple().then(
        () => "built",
        () => "interrupted",
      );
      const pid = await buildRuns();
      expect(await buildCommandTargetIndex()).toBe("busy");
      await expectNoAdvisoryLocks();
      await sql`SELECT pg_cancel_backend(${pid}::int)`;
      expect(await running).toBe("interrupted");
      running = undefined;
      await writer`COMMIT`.simple();
      const invalid = await index();
      expect(invalid?.valid).toBe(false);
      expect(await buildCommandTargetIndex()).toBe("built");
      const rebuilt = await expectValidIndex();
      expect(rebuilt.oid).not.toBe(invalid?.oid);
      expect(await buildCommandTargetIndex()).toBe("ready");
      expect((await index())?.oid).toBe(rebuilt.oid);
      await expectNoAdvisoryLocks();
    } finally {
      // Cancel the external build before releasing the writer, so it cannot finish with the wrong definition.
      if (running && otherPid !== undefined) {
        await sql`SELECT pg_cancel_backend(${otherPid}::int)`;
        await running;
      }
      await writer`ROLLBACK`.simple();
      await build;
      writer.release();
      other.release();
      // Later tests inherit a valid index even if an assertion above failed.
      expect(["built", "ready"]).toContain(await buildCommandTargetIndex());
      await expectValidIndex();
    }
  });

  test("turns each folder's sidebar switch into its display once, and preserves the legacy switch", async () => {
    await migrate();
    const [mailbox] = await sql<{ id: string }[]>`
      INSERT INTO mail.mailboxes (short_id, name) VALUES (${newShortId()}, 'Folder display migration') RETURNING id
    `;
    try {
      const [resource] = await sql<{ id: string }[]>`
        INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
        VALUES (${mailbox!.id}::uuid, '{}'::jsonb, '{}'::jsonb, ${"d".repeat(64)}, 'active')
        RETURNING id
      `;
      // The original sidebar-only shape has no display column.
      const folder = async (name: string, showInSidebar: boolean) => {
        const [row] = await sql<{ id: string }[]>`
          INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, show_in_sidebar)
          VALUES (${newShortId()}, ${resource!.id}::uuid, ${name}, ${name}, ${showInSidebar})
          RETURNING id
        `;
        return row!.id;
      };
      const displays = async () =>
        Object.fromEntries(
          (
            await sql<{ id: string; display: string }[]>`
              SELECT id, display FROM mail.folders WHERE remote_resource_id = ${resource!.id}::uuid
            `
          ).map((row) => [row.id, row.display]),
        );

      // The database before this update has no display yet.
      await sql`ALTER TABLE mail.folders DROP COLUMN display`;
      const shown = await folder("Shown", true);
      const hidden = await folder("Hidden", false);
      await migrate();
      expect(await displays()).toEqual({ [shown]: "everywhere", [hidden]: "hidden" });

      // Later starts keep every display, also one the switch cannot express.
      await sql`UPDATE mail.folders SET display = 'folder_only' WHERE id = ${shown}::uuid`;
      await migrate();
      expect(await displays()).toEqual({ [shown]: "folder_only", [hidden]: "hidden" });

      // The legacy switch remains writable, and new folders show their mail everywhere.
      const [switches] = await sql<{ show_in_sidebar: boolean }[]>`SELECT show_in_sidebar FROM mail.folders WHERE id = ${hidden}::uuid`;
      expect(switches).toEqual({ show_in_sidebar: false });
      const older = await folder("Older", true);
      expect((await displays())[older]).toBe("everywhere");

      const [shape] = await sql<{ versions: number }[]>`SELECT count(*)::int AS versions FROM mail.schema_migrations`;
      expect(shape).toEqual({ versions: 7 });
      const invalid = await sql`UPDATE mail.folders SET display = 'sidebar' WHERE id = ${shown}::uuid`.then(
        () => null,
        (error: unknown) => error,
      );
      expect(invalid).toMatchObject({ constraint: "folders_display_check" });
    } finally {
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailbox!.id}::uuid`;
    }
  });

  test("numbers new commands in lock order and keeps the commands stored before without rewriting them", async () => {
    await migrate();
    await sql`ALTER TABLE mail.commands DROP COLUMN queue_position`;
    const [mailbox] = await sql<{ id: string }[]>`
      INSERT INTO mail.mailboxes (short_id, name) VALUES (${newShortId()}, 'Queue position')
      RETURNING id
    `;
    const addCommand = async (key: string) => {
      const [command] = await sql<{ id: string }[]>`
        INSERT INTO mail.commands (mailbox_id, kind, actor_kind, idempotency_key, request_hash, target, payload, access_subject_kind)
        VALUES (${mailbox!.id}::uuid, 'sync_mailbox', 'system', ${key}, ${"0".repeat(64)}, '{}'::jsonb, '{}'::jsonb, 'system')
        RETURNING id
      `;
      return command!.id;
    };
    try {
      const stored = await addCommand("stored-before");
      const storage = async () =>
        (await sql<{ file: number }[]>`SELECT relfilenode::int AS file FROM pg_class WHERE oid = 'mail.commands'::regclass`)[0]!.file;
      const before = await storage();
      await migrate();
      await migrate();
      const first = await addCommand("accepted-first");
      const second = await addCommand("accepted-second");
      const positions = await sql<{ id: string; queue_position: string }[]>`
        SELECT id, queue_position::text FROM mail.commands WHERE mailbox_id = ${mailbox!.id}::uuid
      `;
      const position = (id: string) => BigInt(positions.find((row) => row.id === id)!.queue_position);
      expect(position(stored)).toBe(0n);
      expect(position(first)).toBeGreaterThan(0n);
      expect(position(second)).toBeGreaterThan(position(first));
      const [sequence] = await sql<{ cache_size: string }[]>`
        SELECT cache_size::text FROM pg_sequences WHERE schemaname = 'mail' AND sequencename = 'commands_queue_position_seq'
      `;
      expect({ cacheSize: sequence?.cache_size, rewritten: (await storage()) !== before }).toEqual({ cacheSize: "1", rewritten: false });
    } finally {
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailbox!.id}::uuid`;
    }
  });

  test("lets accounts own saved views after one start, a second one, and one that found only a part", async () => {
    const parts = () => sql<{ name: string; id: number }[]>`
      SELECT attname::text AS name, attnum::int AS id FROM pg_attribute
      WHERE attrelid = 'mail.saved_conversation_views'::regclass AND attname = 'owner_service_account_id' AND NOT attisdropped
      UNION ALL SELECT conname::text, oid::int FROM pg_constraint
      WHERE conrelid = 'mail.saved_conversation_views'::regclass AND conname LIKE '%owner_check'
      UNION ALL SELECT relname::text, oid::int FROM pg_class WHERE relname = 'saved_conversation_views_account_name_idx'
      ORDER BY name`;
    const names = async () => (await parts()).map((part) => part.name);
    const complete = ["owner_service_account_id", "saved_conversation_views_account_name_idx", "saved_conversation_views_one_owner_check"];
    const dropIndex = () => sql`DROP INDEX mail.saved_conversation_views_account_name_idx`.simple();
    const dropCheck = () =>
      sql`ALTER TABLE mail.saved_conversation_views DROP CONSTRAINT saved_conversation_views_one_owner_check`.simple();
    const oldCheck = () =>
      sql`ALTER TABLE mail.saved_conversation_views ADD CONSTRAINT saved_conversation_views_owner_check
        CHECK ((scope = 'private' AND owner_user_id IS NOT NULL) OR (scope = 'mailbox' AND owner_user_id IS NULL))`.simple();
    await migrate();
    expect(await names()).toEqual(complete);

    // Installed before accounts could own a view.
    await dropCheck();
    await sql`ALTER TABLE mail.saved_conversation_views DROP COLUMN owner_service_account_id`.simple();
    await oldCheck();
    expect(await names()).toEqual(["saved_conversation_views_owner_check"]);
    await migrate();
    const first = await parts();
    expect(first.map((part) => part.name)).toEqual(complete);
    // The second start replaces nothing.
    await migrate();
    expect(await parts()).toEqual(first);

    // Only the column is there, then the column without any check, then everything but the index.
    for (const interrupt of [[dropIndex, dropCheck, oldCheck], [dropIndex, dropCheck], [dropIndex]]) {
      for (const step of interrupt) await step();
      await migrate();
      expect(await names()).toEqual(complete);
    }
  });

  test("lets an Undo name who asked after one start, and a second one does not wait for a reader", async () => {
    const names = ["access_subject_id", "access_subject_kind", "actor_id", "actor_kind"];
    const columns = () => sql<{ name: string; id: number }[]>`
      SELECT attname::text AS name, attnum::int AS id FROM pg_attribute
      WHERE attrelid = 'mail.command_undo_requests'::regclass AND attname = ANY(${toPgTextArray(names)}::text[]) AND NOT attisdropped
      ORDER BY name`;
    // Installed before the columns, and a start that found only a part of them.
    for (const missing of [names, names.slice(2)]) {
      for (const name of missing) await sql.unsafe(`ALTER TABLE mail.command_undo_requests DROP COLUMN IF EXISTS ${name}`).simple();
      await migrate();
      expect((await columns()).map((column) => column.name)).toEqual(names);
    }
    const added = await columns();
    const reader = await sql.reserve();
    try {
      // A dump or a long read holds this lock. A start that wants to change the table would wait for it and fail.
      await reader`BEGIN`.simple();
      await reader`LOCK TABLE mail.command_undo_requests IN ACCESS SHARE MODE`.simple();
      await migrate();
    } finally {
      await reader`ROLLBACK`.simple();
      reader.release();
    }
    expect(await columns()).toEqual(added);
  }, 30_000);

  test("adds the empty place for compact originals beside running readers, without rewriting a message", async () => {
    await migrate();
    await sql`DROP TABLE mail.message_compact_sources`;
    const storage = async () =>
      (await sql<{ file: number }[]>`SELECT relfilenode::int AS file FROM pg_class WHERE oid = 'mail.message_contents'::regclass`)[0]!.file;
    const before = await storage();
    const other = await sql.reserve();
    try {
      // A dump or a long read holds this lock. The migration needs none that excludes it, so it does not wait.
      await other`BEGIN`.simple();
      await other`LOCK TABLE mail.message_contents IN ACCESS SHARE MODE`.simple();
      await Promise.all([addCompactSources(sql), addCompactSources(sql)]);
      await other`COMMIT`.simple();
      // Later starts take no lock at all: they pass even beside the strongest one.
      await other`BEGIN`.simple();
      await other`LOCK TABLE mail.message_contents IN ACCESS EXCLUSIVE MODE`.simple();
      await addCompactSources(sql);
    } finally {
      await other`ROLLBACK`.simple();
      other.release();
    }
    const [table] = await sql<{ rows: number; storage: string }[]>`
      SELECT (SELECT count(*)::int FROM mail.message_compact_sources) AS rows, attstorage AS storage
      FROM pg_attribute WHERE attrelid = 'mail.message_compact_sources'::regclass AND attname = 'bytes'`;
    expect({ ...table, rewritten: (await storage()) !== before }).toEqual({ rows: 0, storage: "e", rewritten: false });
  });

  test("orders conversation links with an uncached sequence, added without rewriting the links", async () => {
    await migrate();
    // Dropping the column also drops the sequence it owns, as in a database installed before them.
    await sql`ALTER TABLE mail.conversation_messages DROP COLUMN link_seq, DROP COLUMN linked_xid`;
    const storage = async () =>
      (await sql<{ file: number }[]>`SELECT relfilenode::int AS file FROM pg_class WHERE oid = 'mail.conversation_messages'::regclass`)[0]!
        .file;
    const before = await storage();
    await migrate();
    await migrate();
    // The workflow status fence reads the sequence's last value; a cached block would let a later
    // link of the view's own transaction count as seen.
    const [sequence] = await sql<{ cache_size: string; owner: string | null }[]>`
      SELECT s.cache_size::text, (
        SELECT a.attname FROM pg_depend d
        JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
        WHERE d.objid = 'mail.conversation_link_seq'::regclass AND d.deptype = 'a'
      )::text AS owner
      FROM pg_sequences s WHERE s.schemaname = 'mail' AND s.sequencename = 'conversation_link_seq'
    `;
    expect({ cacheSize: sequence?.cache_size, owner: sequence?.owner, rewritten: (await storage()) !== before }).toEqual({
      cacheSize: "1",
      owner: "link_seq",
      rewritten: false,
    });
  });

  test("lets a database installed before queue sender verifications as commands", async () => {
    await migrate();
    await sql`ALTER TABLE mail.commands DROP CONSTRAINT commands_kind_check`;
    await sql`
      ALTER TABLE mail.commands ADD CONSTRAINT commands_kind_check CHECK (kind = ANY (ARRAY[
        'set_flags', 'change_message_state', 'move', 'copy', 'delete', 'create_folder', 'rename_folder', 'delete_folder',
        'set_folder_subscription', 'send', 'sync_mailbox', 'sync_folder', 'discover_folders', 'verify_binding', 'rebuild_folder',
        'hydrate_missing', 'rebuild_search', 'rebuild_threads', 'reconcile_effect', 'retry_command', 'cancel_command'
      ]))
    `;
    const [mailbox] = await sql<{ id: string }[]>`
      INSERT INTO mail.mailboxes (short_id, name) VALUES (${newShortId()}, 'Sender verification')
      RETURNING id
    `;
    // A real promise: `expect().rejects` does not run a pending SQL query.
    const addCommand = async (kind: string) => {
      await sql`
        INSERT INTO mail.commands (mailbox_id, kind, actor_kind, idempotency_key, request_hash, target, payload, access_subject_kind)
        VALUES (${mailbox!.id}::uuid, ${kind}, 'system', ${crypto.randomUUID()}, ${"0".repeat(64)}, '{}'::jsonb, '{}'::jsonb, 'system')
      `;
    };
    try {
      await expect(addCommand("verify_sender_identity")).rejects.toThrow(/commands_kind_check/);
      await migrate();
      await migrate();
      await addCommand("verify_sender_identity");
      await expect(addCommand("unknown_kind")).rejects.toThrow(/commands_kind_check/);
    } finally {
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailbox!.id}::uuid`;
    }
  });

  test("moves the live updates of a database installed before into the platform outbox", async () => {
    await migrate();
    // The database before this update: Mail's own table, and the function that wrote to it.
    await sql`CREATE TABLE mail.live_invalidation_outbox (id uuid PRIMARY KEY DEFAULT gen_random_uuid())`;
    await sql`
      CREATE OR REPLACE FUNCTION mail.enqueue_live_invalidation(target_mailbox_id uuid, target_conversation_id uuid DEFAULT NULL)
      RETURNS uuid LANGUAGE sql AS $$ INSERT INTO mail.live_invalidation_outbox DEFAULT VALUES RETURNING id $$
    `.simple();
    const [mailbox] = await sql<{ id: string }[]>`
      INSERT INTO mail.mailboxes (short_id, name) VALUES (${newShortId()}, 'Live update migration') RETURNING id
    `;
    try {
      await migrate();
      await migrate();
      const [table] = await sql<{ exists: boolean }[]>`SELECT to_regclass('mail.live_invalidation_outbox') IS NOT NULL AS exists`;
      expect(table).toEqual({ exists: false });
      // The function keeps its historical SQL signature; incompatible old images are refused at startup.
      const [called] = await sql<{ id: string | null }[]>`SELECT mail.enqueue_live_invalidation(${mailbox!.id}::uuid)::text AS id`;
      expect(called).toEqual({ id: null });
      const pending = await sql<{ payload: unknown }[]>`
        SELECT payload FROM events.outbox WHERE app_id = 'mail' AND ordering_key = ${mailbox!.id}
      `;
      expect(pending).toEqual([{ payload: { v: 1, k: mailbox!.id, d: { conversationId: null } } }]);
    } finally {
      await sql`DELETE FROM events.outbox WHERE app_id = 'mail' AND ordering_key = ${mailbox!.id}`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailbox!.id}::uuid`;
    }
  });

  test("seeds the singleton rows a fresh installation needs", async () => {
    await migrate();
    const [security] = await sql<{ singleton: boolean; trusted: string[] }[]>`
      SELECT singleton, trusted_authserv_ids AS trusted FROM mail.security_settings
    `;
    expect(security).toEqual({ singleton: true, trusted: [] });
  });

  test("installs the extensions, functions and triggers the schema depends on", async () => {
    await migrate();
    const [shape] = await sql<{ extensions: number; functions: number; triggers: number; workflow_ai_table: boolean }[]>`
      SELECT
        (SELECT count(*)::int FROM pg_extension WHERE extname IN ('pgcrypto', 'pg_trgm', 'btree_gin')) AS extensions,
        (
          SELECT count(*)::int FROM pg_proc
          JOIN pg_namespace ON pg_namespace.oid = pg_proc.pronamespace
          WHERE pg_namespace.nspname = 'mail'
            AND pg_proc.proname IN (
              'enforce_provider_binding_mailbox', 'normalize_provider_binding_account_evidence',
              'protect_conversation_reference_allocation', 'guard_outbox_requested_at',
              'enqueue_live_invalidation', 'enqueue_activity_live_invalidation',
              'search_reference_matches', 'touch_updated_at', 'carry_conversation_keep',
              'reject_retired_rule_admission', 'reject_retired_rule_execution', 'reject_retired_rule_command',
              'reject_retired_reply_draft', 'reject_retired_reply_outbox',
              'enqueue_room_access_changed', 'enqueue_assignee_room_access_changed',
              'enqueue_message_room_access_changed', 'enqueue_mailbox_room_access_changed'
            )
        ) AS functions,
        (
          SELECT count(*)::int FROM pg_trigger
          JOIN pg_class ON pg_class.oid = pg_trigger.tgrelid
          JOIN pg_namespace ON pg_namespace.oid = pg_class.relnamespace
          WHERE pg_namespace.nspname = 'mail' AND NOT pg_trigger.tgisinternal
        ) AS triggers,
        to_regclass('ai.workflow_task') IS NOT NULL AS workflow_ai_table
    `;
    // Retained domain/retention functions and permanent retirement fences replace the old Undo invalidation hooks;
    // four access-hint functions and twelve narrowly scoped triggers revoke room writers without per-edit queries.
    // One more trigger moves the attachment file index with a message's date (attachment-file-index.ts).
    // A fence change archives a superseded sync claim on the remote resource.
    expect(shape).toEqual({ extensions: 3, functions: 18, triggers: 51, workflow_ai_table: true });
    const accessTriggers = await sql<{ table_name: string; trigger_name: string; enabled: string }[]>`
      SELECT pg_class.relname AS table_name, tgname AS trigger_name, tgenabled AS enabled
      FROM pg_trigger JOIN pg_class ON pg_class.oid = tgrelid
      JOIN pg_namespace ON pg_namespace.oid = pg_class.relnamespace
      WHERE pg_namespace.nspname = 'mail' AND tgname IN ('room_access_changed', 'room_access_updated')
      ORDER BY pg_class.relname, tgname`;
    expect(accessTriggers).toEqual(
      (
        [
          ["compose_templates", "room_access_changed"],
          ["compose_templates", "room_access_updated"],
          ["conversation_assignees", "room_access_changed"],
          ["conversation_messages", "room_access_changed"],
          ["conversation_messages", "room_access_updated"],
          ["conversations", "room_access_changed"],
          ["drafts", "room_access_changed"],
          ["mailbox_access", "room_access_changed"],
          ["mailbox_assigned_access", "room_access_changed"],
          ["mailboxes", "room_access_changed"],
          ["sender_identities", "room_access_changed"],
          ["sender_identities", "room_access_updated"],
        ] as const
      ).map(([table_name, trigger_name]) => ({ table_name, trigger_name, enabled: "O" })),
    );
    const [retention] = await sql<{ definition: string; enabled: string; correct_function: boolean }[]>`
      SELECT pg_get_triggerdef(oid) AS definition, tgenabled AS enabled,
        tgfoid = 'mail.trim_inserted_draft_document_revision()'::regprocedure AS correct_function FROM pg_trigger
      WHERE tgrelid = 'mail.draft_document_revisions'::regclass
        AND tgname = 'trim_draft_document_revisions' AND NOT tgisinternal
    `;
    expect(retention?.enabled).toBe("O");
    expect(retention?.definition).toContain("AFTER INSERT OR UPDATE OF state ON mail.draft_document_revisions");
    expect(retention?.definition).toContain("FOR EACH ROW EXECUTE FUNCTION");
    expect(retention?.correct_function).toBe(true);
  });

  test("gives every public resource a stable short ID next to its UUID key", async () => {
    await migrate();
    const [shape] = await sql<
      { tables: number; short_id_columns: number; nullable_columns: number; unique_indexes: number; uuid_primary_keys: number }[]
    >`
      WITH resource_tables(table_name) AS (
        SELECT unnest(ARRAY[
          'mailboxes', 'folders', 'message_contents', 'attachments', 'conversations', 'sender_identities',
          'drafts', 'outbox_submissions', 'draft_attachments', 'conversation_comments',
          'conversation_reminders', 'saved_conversation_views', 'local_tags', 'compose_templates',
          'automatic_reply_configurations', 'incoming_automations'
        ]::text[])
      )
      SELECT
        (SELECT count(*)::int FROM resource_tables) AS tables,
        (
          SELECT count(*)::int FROM information_schema.columns column_shape
          JOIN resource_tables resource USING (table_name)
          WHERE column_shape.table_schema = 'mail' AND column_shape.column_name = 'short_id'
            AND column_shape.is_nullable = 'NO'
        ) AS short_id_columns,
        (
          SELECT count(*)::int FROM information_schema.columns column_shape
          JOIN resource_tables resource USING (table_name)
          WHERE column_shape.table_schema = 'mail' AND column_shape.column_name = 'short_id'
            AND column_shape.is_nullable <> 'NO'
        ) AS nullable_columns,
        (
          SELECT count(*)::int FROM pg_index
          JOIN pg_class index_class ON index_class.oid = pg_index.indexrelid
          JOIN pg_class table_class ON table_class.oid = pg_index.indrelid
          JOIN pg_namespace ON pg_namespace.oid = table_class.relnamespace
          JOIN resource_tables resource ON resource.table_name = table_class.relname
          WHERE pg_namespace.nspname = 'mail' AND pg_index.indisunique
            AND index_class.relname LIKE '%short_id%'
        ) AS unique_indexes,
        (
          SELECT count(*)::int FROM information_schema.columns column_shape
          JOIN resource_tables resource USING (table_name)
          WHERE column_shape.table_schema = 'mail' AND column_shape.column_name = 'id'
            AND column_shape.data_type = 'uuid'
        ) AS uuid_primary_keys
    `;
    expect(shape).toEqual({
      tables: 16,
      short_id_columns: 16,
      nullable_columns: 0,
      unique_indexes: 16,
      uuid_primary_keys: 16,
    });
  });

  test("does not carry over the tables and columns the alpha model retired", async () => {
    await migrate();
    const [shape] = await sql<{ retired_tables: number; retired_columns: number }[]>`
      SELECT
        (
          SELECT count(*)::int FROM information_schema.tables
          WHERE table_schema = 'mail'
            AND table_name IN (
              'conversation_space_links', 'conversation_followers', 'conversation_comment_mentions',
              'reference_schemes', 'mail_rules', 'sender_rules', 'workflow_automations',
              'ai_automations', 'automation_steps'
            )
        ) AS retired_tables,
        (
          SELECT count(*)::int FROM information_schema.columns
          WHERE table_schema = 'mail'
            AND (
              (table_name = 'incoming_automations' AND column_name IN (
                'integration_credential_id', 'encrypted_integration_token', 'authority_migration_attempted_at'
              ))
              OR (table_name = 'conversations' AND column_name IN ('state', 'archived_at', 'follower_count'))
              OR (table_name = 'conversation_comments' AND column_name = 'reply_to_comment_id')
            )
        ) AS retired_columns
    `;
    expect(shape).toEqual({ retired_tables: 0, retired_columns: 0 });
  });

  test("keeps the invariants the runtime relies on", async () => {
    await migrate();
    const [shape] = await sql<
      {
        mailbox_owned_connections: boolean;
        reference_configuration_singleton: boolean;
        attachment_extractions: boolean;
        search_chunk_sources: number;
        workflow_profile: boolean;
      }[]
    >`
      SELECT
        to_regclass('mail.provider_connections_mailbox_active_idx') IS NOT NULL AS mailbox_owned_connections,
        EXISTS (
          SELECT 1 FROM pg_index
          JOIN pg_class index_class ON index_class.oid = pg_index.indexrelid
          JOIN pg_class table_class ON table_class.oid = pg_index.indrelid
          JOIN pg_namespace ON pg_namespace.oid = table_class.relnamespace
          WHERE pg_namespace.nspname = 'mail'
            AND table_class.relname = 'reference_number_configurations'
            AND pg_index.indisunique
        ) AS reference_configuration_singleton,
        to_regclass('mail.attachment_extractions') IS NOT NULL AS attachment_extractions,
        (
          SELECT count(*)::int FROM information_schema.columns
          WHERE table_schema = 'mail' AND table_name = 'message_search_chunks'
            AND column_name IN ('source_kind', 'attachment_id', 'blob_id', 'extractor_version')
        ) AS search_chunk_sources,
        to_regclass('mail.workflow_profile') IS NOT NULL AS workflow_profile
    `;
    expect(shape).toEqual({
      mailbox_owned_connections: true,
      reference_configuration_singleton: true,
      attachment_extractions: true,
      search_chunk_sources: 4,
      workflow_profile: true,
    });
  });
});
