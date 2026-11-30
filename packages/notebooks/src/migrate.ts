import { sql } from "@k2b/cloud";
import { toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import { createIndexes } from "@k2b/cloud/services/migration-ddl";
import { deriveNoteTitle } from "./lib/note-title";
import { type BackfilledShortIdTable, backfillShortIds } from "./lib/short-id";

export const migrate = async (): Promise<void> => {
  await sql`CREATE SCHEMA IF NOT EXISTS notebooks`.simple();
  console.log("  ✓ notebooks schema");

  // No foreign key: deletion hints must survive removal of their notebook.
  await sql`CREATE TABLE IF NOT EXISTS notebooks.workspace_outbox (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    notebook_id UUID NOT NULL,
    payload JSONB NOT NULL,
    attempts INT NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    claimed_until TIMESTAMPTZ,
    last_error TEXT
  )`.simple();
  await sql`CREATE INDEX IF NOT EXISTS workspace_outbox_busy ON notebooks.workspace_outbox (notebook_id)
    WHERE claimed_until IS NOT NULL OR attempts > 0`.simple();

  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.notebooks (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL,
      description TEXT,
      icon TEXT,
      default_note_title_template TEXT NOT NULL DEFAULT 'New Document',
      created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  // `short_id`: 6-character readable ID used in URLs and markdown link
  // schemes (`note://`, `attach://`). Nullable to allow the migration
  // path on existing rows; the startup backfill below fills any NULLs
  // and `service/notebooks.ts` always sets it on INSERT going forward.
  await sql`ALTER TABLE notebooks.notebooks ADD COLUMN IF NOT EXISTS short_id TEXT`.simple();
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_notebooks_short_id ON notebooks.notebooks(short_id)`.simple();
  // Remove the obsolete execution flag, never authored Markdown or snapshots.
  await sql`ALTER TABLE notebooks.notebooks DROP COLUMN IF EXISTS scripts_enabled`.simple();
  await sql`
    ALTER TABLE notebooks.notebooks
    ADD COLUMN IF NOT EXISTS default_presentation_mode TEXT NOT NULL DEFAULT 'write'
      CHECK (default_presentation_mode IN ('book', 'write', 'readonly'))
  `.simple();
  await sql`
    ALTER TABLE notebooks.notebooks
    ADD COLUMN IF NOT EXISTS default_note_title_template TEXT NOT NULL DEFAULT 'New Document'
  `.simple();
  // The permission needed to delete notes; existing notebooks keep letting every writer delete.
  await sql`
    ALTER TABLE notebooks.notebooks
    ADD COLUMN IF NOT EXISTS note_delete_permission TEXT NOT NULL DEFAULT 'write'
      CHECK (note_delete_permission IN ('write', 'admin'))
  `.simple();
  console.log("  ✓ notebooks.notebooks table");

  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.notebook_access (
      notebook_id UUID NOT NULL REFERENCES notebooks.notebooks(id) ON DELETE CASCADE,
      access_id UUID NOT NULL REFERENCES auth.access(id) ON DELETE CASCADE,
      PRIMARY KEY (notebook_id, access_id)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notebook_access_access
    ON notebooks.notebook_access(access_id)
  `.simple();
  console.log("  ✓ notebooks.notebook_access table");

  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.notes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      notebook_id UUID NOT NULL REFERENCES notebooks.notebooks(id) ON DELETE CASCADE,
      parent_id UUID REFERENCES notebooks.notes(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      title_projection_version SMALLINT NOT NULL DEFAULT 1,
      position INT NOT NULL DEFAULT 0,
      yjs_snapshot BYTEA,
      yjs_stream_ms BIGINT,
      yjs_stream_seq BIGINT,
      yjs_snapshot_at TIMESTAMPTZ,
      content_md TEXT,
      data_properties JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      locked_at TIMESTAMPTZ DEFAULT NULL
    )
  `.simple();
  // Redis stream coordinates remain available for cutover verification. The new
  // log has its own opaque cursor and sequence; never reinterpret old coordinates.
  await sql`ALTER TABLE notebooks.notes ADD COLUMN IF NOT EXISTS yjs_stream_cursor TEXT`.simple();
  await sql`ALTER TABLE notebooks.notes ADD COLUMN IF NOT EXISTS yjs_history_incomplete BOOLEAN NOT NULL DEFAULT FALSE`.simple();
  await sql`ALTER TABLE notebooks.notes ADD COLUMN IF NOT EXISTS yjs_restore_revision BIGINT NOT NULL DEFAULT 0`.simple();
  // Sequence of a retired per-note Yjs topic already captured by the shared
  // log or the snapshot; NULL means none. Cleared when that topic is deleted.
  await sql`ALTER TABLE notebooks.notes ADD COLUMN IF NOT EXISTS yjs_legacy_seq BIGINT`.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notes_notebook
    ON notebooks.notes(notebook_id)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notes_parent
    ON notebooks.notes(parent_id)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notes_notebook_parent_position
    ON notebooks.notes(notebook_id, parent_id, position)
  `.simple();
  await sql`ALTER TABLE notebooks.notes ADD COLUMN IF NOT EXISTS short_id TEXT`.simple();
  await sql`
    ALTER TABLE notebooks.notes
    ADD COLUMN IF NOT EXISTS title_projection_version SMALLINT NOT NULL DEFAULT 0
  `.simple();
  await sql`
    ALTER TABLE notebooks.notes
    ADD COLUMN IF NOT EXISTS data_properties JSONB NOT NULL DEFAULT '{}'::jsonb
  `.simple();
  await sql`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'notes_data_properties_object_chk'
          AND conrelid = 'notebooks.notes'::regclass
      ) THEN
        ALTER TABLE notebooks.notes
        ADD CONSTRAINT notes_data_properties_object_chk
        CHECK (jsonb_typeof(data_properties) = 'object');
      END IF;
    END $$
  `.simple();
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_short_id ON notebooks.notes(short_id)`.simple();
  // A note's look (lib/note-appearance.ts): its symbol (`emoji:<one emoji>` or `ti:<Tabler name>`) and its cover, a
  // kind with its value (a palette key, or an attachment's short ID for an image). Kind and value come together.
  await sql`ALTER TABLE notebooks.notes ADD COLUMN IF NOT EXISTS icon TEXT`.simple();
  await sql`ALTER TABLE notebooks.notes ADD COLUMN IF NOT EXISTS cover_kind TEXT`.simple();
  await sql`ALTER TABLE notebooks.notes ADD COLUMN IF NOT EXISTS cover_value TEXT`.simple();
  await sql`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'notes_cover_pair_chk' AND conrelid = 'notebooks.notes'::regclass
      ) THEN
        ALTER TABLE notebooks.notes
        ADD CONSTRAINT notes_cover_pair_chk CHECK (
          (cover_kind IS NULL) = (cover_value IS NULL)
          AND (cover_kind IS NULL OR cover_kind IN ('color', 'gradient', 'image'))
        );
      END IF;
    END $$
  `.simple();

  await sql`
    CREATE INDEX IF NOT EXISTS idx_notes_notebook_id
    ON notebooks.notes(notebook_id, id)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notes_notebook_updated
    ON notebooks.notes(notebook_id, updated_at DESC, id)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notes_updated
    ON notebooks.notes(updated_at DESC, id)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notes_notebook_list
    ON notebooks.notes(notebook_id, position, updated_at DESC, id DESC)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notes_notebook_parent_list
    ON notebooks.notes(notebook_id, parent_id, position, updated_at DESC, id DESC)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notes_notebook_created
    ON notebooks.notes(notebook_id, created_at, id)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notes_created
    ON notebooks.notes(created_at, id)
  `.simple();

  // Canonical search projection. `simple` keeps mixed-language notebooks
  // predictable; title lexemes rank above body lexemes. This native GIN path
  // is always available and remains the correctness baseline even when an
  // optional BM25 ranker is installed.
  await sql`
    ALTER TABLE notebooks.notes
    ADD COLUMN IF NOT EXISTS search_document tsvector
    GENERATED ALWAYS AS (
      setweight(to_tsvector('simple', COALESCE(title, '')), 'A') ||
      setweight(to_tsvector('simple', COALESCE(content_md, '')), 'B')
    ) STORED
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notes_search_document
    ON notebooks.notes USING GIN(search_document)
  `.simple();

  // pg_textsearch is an optional ranking accelerator. Production operators
  // install and preload the extension; dev and older PostgreSQL versions use
  // the native GIN index above. Failure to prepare this optional index must
  // never prevent Notebooks from starting.
  try {
    const [extension] = await sql<{ available: boolean; installed: boolean; server_version: number }[]>`
      SELECT
        EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_textsearch') AS available,
        EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_textsearch') AS installed,
        current_setting('server_version_num')::int AS server_version
    `;
    let installed = extension?.installed ?? false;
    if (!installed && extension?.available && extension.server_version >= 170000) {
      await sql`CREATE EXTENSION IF NOT EXISTS pg_textsearch`.simple();
      installed = true;
    }
    if (installed) {
      await sql
        .unsafe(`
          CREATE INDEX IF NOT EXISTS notes_search_bm25_idx
          ON notebooks.notes USING bm25 (
            (COALESCE(title, '') || ' ' || COALESCE(title, '') || ' ' || COALESCE(content_md, ''))
          ) WITH (text_config='simple')
        `)
        .simple();
      console.log("  ✓ notebooks optional BM25 search index");
    }
  } catch (error) {
    console.warn("  ! notebooks optional BM25 search index unavailable; native PostgreSQL FTS remains active", error);
  }
  console.log("  ✓ notebooks.notes table");

  await sql`CREATE TABLE IF NOT EXISTS notebooks.data_migrations (
    name TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`.simple();
  // Legacy positions followed creation order, while readers always saw title order.
  // Mark and normalize atomically so restarts preserve later hand orders.
  await sql.begin(async (tx) => {
    const inserted = await tx`INSERT INTO notebooks.data_migrations (name)
      VALUES ('note-order-alphabetical-default') ON CONFLICT DO NOTHING RETURNING name`;
    if (inserted.length) await tx`UPDATE notebooks.notes SET position = 0 WHERE position <> 0`;
  });

  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.annotations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      note_id UUID NOT NULL REFERENCES notebooks.notes(id) ON DELETE CASCADE,
      start_rel BYTEA NOT NULL, end_rel BYTEA NOT NULL, restore_revision BIGINT NOT NULL,
      quote TEXT NOT NULL CHECK (char_length(quote) BETWEEN 1 AND 2000),
      prefix TEXT NOT NULL CHECK (char_length(prefix) <= 32),
      suffix TEXT NOT NULL CHECK (char_length(suffix) <= 32),
      body TEXT NOT NULL CHECK (char_length(body) <= 5000),
      suggestion TEXT CHECK (char_length(suggestion) <= 2000),
      suggestion_state TEXT CHECK (suggestion_state IN ('open', 'accepted', 'rejected')),
      suggestion_state_by_kind TEXT CHECK (suggestion_state_by_kind IN ('user', 'service_account')),
      suggestion_state_by_id UUID, suggestion_state_by_name TEXT, suggestion_state_at TIMESTAMPTZ,
      suggestion_state_via TEXT CHECK (suggestion_state_via IN ('assistant', 'mcp')),
      state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'resolved', 'accepted')),
      state_by_kind TEXT CHECK (state_by_kind IN ('user', 'service_account')),
      state_by_id UUID, state_by_name TEXT, state_at TIMESTAMPTZ,
      state_via TEXT CHECK (state_via IN ('assistant', 'mcp')),
      author_kind TEXT NOT NULL CHECK (author_kind IN ('user', 'service_account')),
      author_id UUID NOT NULL, author_name TEXT NOT NULL, author_avatar_hash TEXT,
      via TEXT CHECK (via IN ('assistant', 'mcp')),
      idempotency_key TEXT NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 200),
      payload_hash TEXT NOT NULL, request_id TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      edited_at TIMESTAMPTZ, deleted_at TIMESTAMPTZ,
      CHECK (length(trim(body)) > 0 OR (suggestion IS NOT NULL AND suggestion <> quote)),
      CONSTRAINT annotations_suggestion_presence_check CHECK ((suggestion IS NULL) = (suggestion_state IS NULL)),
      UNIQUE (note_id, author_kind, author_id, idempotency_key)
    )
  `.simple();
  await sql`CREATE INDEX IF NOT EXISTS annotations_note_page ON notebooks.annotations(note_id, created_at, id)`.simple();
  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.annotation_replies (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      annotation_id UUID NOT NULL REFERENCES notebooks.annotations(id) ON DELETE CASCADE,
      author_kind TEXT NOT NULL CHECK (author_kind IN ('user', 'service_account')),
      author_id UUID NOT NULL, author_name TEXT NOT NULL, author_avatar_hash TEXT,
      via TEXT CHECK (via IN ('assistant', 'mcp')),
      body TEXT NOT NULL CHECK (char_length(body) <= 5000),
      suggestion TEXT CHECK (char_length(suggestion) <= 2000),
      suggestion_state TEXT CHECK (suggestion_state IN ('open', 'accepted', 'rejected')),
      suggestion_state_by_kind TEXT CHECK (suggestion_state_by_kind IN ('user', 'service_account')),
      suggestion_state_by_id UUID, suggestion_state_by_name TEXT, suggestion_state_at TIMESTAMPTZ,
      suggestion_state_via TEXT CHECK (suggestion_state_via IN ('assistant', 'mcp')),
      idempotency_key TEXT NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 200),
      payload_hash TEXT NOT NULL, request_id TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      edited_at TIMESTAMPTZ, deleted_at TIMESTAMPTZ,
      CONSTRAINT annotation_replies_content_check CHECK (length(trim(body)) > 0 OR suggestion IS NOT NULL),
      CONSTRAINT annotation_replies_suggestion_presence_check CHECK ((suggestion IS NULL) = (suggestion_state IS NULL)),
      UNIQUE (annotation_id, author_kind, author_id, idempotency_key)
    )
  `.simple();
  await sql`CREATE INDEX IF NOT EXISTS annotation_replies_page ON notebooks.annotation_replies(annotation_id, created_at, id)`.simple();
  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.annotation_operations (
      id UUID PRIMARY KEY,
      annotation_id UUID NOT NULL REFERENCES notebooks.annotations(id) ON DELETE CASCADE,
      -- Keep the target UUID in durable history even if a reply is later removed.
      reply_id UUID,
      via TEXT CHECK (via IN ('assistant', 'mcp')),
      kind TEXT NOT NULL CHECK (kind IN ('accept', 'undo')),
      expected_text TEXT NOT NULL, before_text TEXT NOT NULL, after_text TEXT NOT NULL,
      source_start_rel BYTEA NOT NULL, source_end_rel BYTEA NOT NULL,
      start_rel BYTEA, end_rel BYTEA, prepared_update BYTEA,
      restore_revision BIGINT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'conflict', 'failed')),
      current_text TEXT, actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'service_account')),
      actor_id UUID NOT NULL, actor_name TEXT NOT NULL, request_id TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS annotation_operations_pending
    ON notebooks.annotation_operations(annotation_id) WHERE status = 'pending'`.simple();
  console.log("  ✓ notebooks annotations, replies and operations tables");

  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.note_comments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      short_id TEXT NOT NULL UNIQUE,
      note_id UUID NOT NULL REFERENCES notebooks.notes(id) ON DELETE CASCADE,
      author_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      author_display_name TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_note_comments_note_created
    ON notebooks.note_comments(note_id, created_at DESC, id DESC)
  `.simple();
  console.log("  ✓ notebooks.note_comments table");

  await sql`ALTER TABLE notebooks.notebooks ADD COLUMN IF NOT EXISTS homepage_note_id UUID`.simple();
  await sql`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'fk_notebooks_homepage_note'
      ) THEN
        ALTER TABLE notebooks.notebooks
        ADD CONSTRAINT fk_notebooks_homepage_note
        FOREIGN KEY (homepage_note_id)
        REFERENCES notebooks.notes(id)
        ON DELETE SET NULL;
      END IF;
    END $$;
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notebooks_homepage_note
    ON notebooks.notebooks(homepage_note_id)
  `.simple();
  console.log("  ✓ notebooks homepage note column");

  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.note_versions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      note_id UUID NOT NULL REFERENCES notebooks.notes(id) ON DELETE CASCADE,
      yjs_snapshot BYTEA NOT NULL,
      content_md TEXT,
      created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  await sql`ALTER TABLE notebooks.note_versions ADD COLUMN IF NOT EXISTS recovery_original BOOLEAN NOT NULL DEFAULT FALSE`.simple();
  await sql`ALTER TABLE notebooks.note_versions DROP COLUMN IF EXISTS title`.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_note_versions_note
    ON notebooks.note_versions(note_id, created_at DESC)
  `.simple();
  console.log("  ✓ notebooks.note_versions table");

  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.activity_events (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      notebook_id UUID NOT NULL REFERENCES notebooks.notebooks(id) ON DELETE CASCADE,
      note_id UUID REFERENCES notebooks.notes(id) ON DELETE SET NULL,
      note_version_id UUID REFERENCES notebooks.note_versions(id) ON DELETE SET NULL,
      actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'service_account', 'system')),
      actor_id UUID,
      action TEXT NOT NULL CHECK (char_length(action) BETWEEN 1 AND 200),
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
      bucket_started_at TIMESTAMPTZ,
      occurrence_count INTEGER NOT NULL DEFAULT 1 CHECK (occurrence_count > 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT activity_events_actor_shape CHECK (
        (actor_kind = 'system' AND actor_id IS NULL)
        OR (actor_kind <> 'system' AND actor_id IS NOT NULL)
      )
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notebooks_activity_notebook
    ON notebooks.activity_events(notebook_id, last_occurred_at DESC, id DESC)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notebooks_activity_note
    ON notebooks.activity_events(note_id, last_occurred_at DESC, id DESC)
    WHERE note_id IS NOT NULL
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_notebooks_activity_version
    ON notebooks.activity_events(note_version_id) WHERE note_version_id IS NOT NULL
  `.simple();
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_notebooks_activity_bucket
    ON notebooks.activity_events(note_id, actor_kind, actor_id, action, bucket_started_at)
    WHERE bucket_started_at IS NOT NULL
  `.simple();
  console.log("  ✓ notebooks.activity_events table");

  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.note_version_contributors (
      version_id UUID NOT NULL REFERENCES notebooks.note_versions(id) ON DELETE CASCADE,
      actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'service_account')),
      actor_id UUID NOT NULL,
      PRIMARY KEY (version_id, actor_kind, actor_id)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_note_version_contributors_actor
    ON notebooks.note_version_contributors(actor_kind, actor_id, version_id)
  `.simple();
  console.log("  ✓ notebooks.note_version_contributors table");

  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.note_links (
      source_note_id UUID NOT NULL REFERENCES notebooks.notes(id) ON DELETE CASCADE,
      target_note_id UUID NOT NULL REFERENCES notebooks.notes(id) ON DELETE CASCADE,
      PRIMARY KEY (source_note_id, target_note_id)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_note_links_target
    ON notebooks.note_links(target_note_id)
  `.simple();
  console.log("  ✓ notebooks.note_links table");

  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.attachments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      notebook_id UUID NOT NULL REFERENCES notebooks.notebooks(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes BIGINT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('image', 'file')),
      content BYTEA NOT NULL,
      created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_attachments_notebook
    ON notebooks.attachments(notebook_id)
  `.simple();
  await sql`ALTER TABLE notebooks.attachments ADD COLUMN IF NOT EXISTS short_id TEXT`.simple();
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_attachments_short_id ON notebooks.attachments(short_id)`.simple();
  // The attachments view pages a notebook's files newest first (service/attachments.ts): the index holds that order.
  await createIndexes(sql, "notebooks.attachments", [
    { name: "idx_attachments_notebook_created", definition: "(notebook_id, created_at DESC, id DESC)" },
  ]);
  console.log("  ✓ notebooks.attachments table");

  // Index table for `#tag` references inside note bodies. Reindexed on
  // every note save (and periodically by the scheduler — see
  // `service/reindex-scheduler.ts`). Notebook id denormalised so
  // notebook-scoped aggregations don't need a JOIN through `notes`.
  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.note_tags (
      note_id     UUID NOT NULL REFERENCES notebooks.notes(id) ON DELETE CASCADE,
      notebook_id UUID NOT NULL REFERENCES notebooks.notebooks(id) ON DELETE CASCADE,
      tag         TEXT NOT NULL,
      PRIMARY KEY (note_id, tag)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_note_tags_nb_tag
    ON notebooks.note_tags(notebook_id, tag)
  `.simple();
  // text_pattern_ops makes prefix LIKE 'pre%' fast (byte compare instead
  // of locale collation) — used by tag-picker autocomplete.
  await sql`
    CREATE INDEX IF NOT EXISTS idx_note_tags_nb_prefix
    ON notebooks.note_tags(notebook_id, tag text_pattern_ops)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_note_tags_tag_note
    ON notebooks.note_tags(tag, note_id)
  `.simple();
  console.log("  ✓ notebooks.note_tags table");

  // Per-user starred notes. Favorites are intentionally user-scoped
  // instead of notebook-global so collaborators do not fight over one
  // shared navigation preference.
  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.note_favorites (
      user_id     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      notebook_id UUID NOT NULL REFERENCES notebooks.notebooks(id) ON DELETE CASCADE,
      note_id     UUID NOT NULL REFERENCES notebooks.notes(id) ON DELETE CASCADE,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, note_id)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_note_favorites_user_notebook
    ON notebooks.note_favorites(user_id, notebook_id, created_at DESC)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_note_favorites_note
    ON notebooks.note_favorites(note_id)
  `.simple();
  console.log("  ✓ notebooks.note_favorites table");

  // One S3-compatible snapshot configuration per notebook. Credentials
  // are encrypted at rest in the service layer and never returned
  // through the API after save. The previous account/target tables were
  // never released; drop them to keep the model intentionally small.
  await sql`DROP TABLE IF EXISTS notebooks.backup_targets`.simple();
  await sql`DROP TABLE IF EXISTS notebooks.backup_accounts`.simple();
  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.s3_snapshot_configs (
      notebook_id UUID PRIMARY KEY REFERENCES notebooks.notebooks(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      endpoint TEXT NOT NULL DEFAULT '',
      region TEXT NOT NULL DEFAULT 'us-east-1',
      bucket TEXT NOT NULL DEFAULT '',
      access_key_id TEXT NOT NULL DEFAULT '',
      secret_access_key TEXT NOT NULL DEFAULT '',
      updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  await sql`CREATE INDEX IF NOT EXISTS idx_s3_snapshot_configs_enabled ON notebooks.s3_snapshot_configs(enabled)`.simple();
  console.log("  ✓ notebooks.s3_snapshot_configs table");

  // Index table for `attach://<shortId>` references inside note bodies.
  // Replaces the previous `LIKE '%attach://...'` scan in
  // `attachment.usageCount` with an O(log N) lookup.
  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.note_attachments (
      note_id       UUID NOT NULL REFERENCES notebooks.notes(id) ON DELETE CASCADE,
      notebook_id   UUID NOT NULL REFERENCES notebooks.notebooks(id) ON DELETE CASCADE,
      attachment_id UUID NOT NULL REFERENCES notebooks.attachments(id) ON DELETE CASCADE,
      PRIMARY KEY (note_id, attachment_id)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_note_attachments_attachment
    ON notebooks.note_attachments(attachment_id)
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_note_attachments_nb
    ON notebooks.note_attachments(notebook_id, attachment_id)
  `.simple();
  console.log("  ✓ notebooks.note_attachments table");

  await sql`ALTER TABLE notebooks.notes ADD COLUMN IF NOT EXISTS app_event_pending_since TIMESTAMPTZ`.simple();
  await sql`ALTER TABLE notebooks.notes ADD COLUMN IF NOT EXISTS app_event_changed_at TIMESTAMPTZ`.simple();
  await sql`CREATE INDEX IF NOT EXISTS idx_notes_app_event_pending
    ON notebooks.notes(app_event_pending_since, id) WHERE app_event_pending_since IS NOT NULL`.simple();
  await sql`CREATE TABLE IF NOT EXISTS notebooks.app_event_sweep (
    singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton), last_swept_at TIMESTAMPTZ
  )`.simple();
  await sql`INSERT INTO notebooks.app_event_sweep(singleton) VALUES (true) ON CONFLICT DO NOTHING`;

  // Pages a new page starts from, owned by one notebook; built-in templates live in code. Pages made from one keep no
  // link to it.
  await sql`
    CREATE TABLE IF NOT EXISTS notebooks.page_templates (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      short_id TEXT NOT NULL CONSTRAINT page_templates_short_id_format CHECK (short_id ~ '^[0-9A-Za-z]{6}$'),
      notebook_id UUID NOT NULL REFERENCES notebooks.notebooks(id) ON DELETE CASCADE,
      name TEXT NOT NULL CONSTRAINT page_templates_name_length CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
      content_md TEXT NOT NULL CONSTRAINT page_templates_content_length CHECK (char_length(content_md) <= 2097152),
      created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_page_templates_short_id ON notebooks.page_templates(short_id)`.simple();
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_page_templates_notebook_name
    ON notebooks.page_templates(notebook_id, lower(name))
  `.simple();
  console.log("  ✓ notebooks.page_templates table");

  // Short-id backfill — fills `short_id` for any rows created before
  // the column existed (or before the new code path was deployed).
  // Idempotent: each call is just a `WHERE short_id IS NULL` SELECT.
  // The UNIQUE index above guarantees we never write duplicates.
  // Keep at the END of `migrate()` so the columns + indexes exist
  // before we try to populate them.
  const tables: BackfilledShortIdTable[] = ["notebook", "note", "attachment", "comment"];
  for (const table of tables) {
    const filled = await backfillShortIds(table);
    if (filled > 0) console.log(`  ✓ short_id backfill: ${filled} ${table}(s)`);
  }

  let projectedTitles = 0;
  while (true) {
    const rows = await sql<{ id: string; content_md: string | null }[]>`
      SELECT id, content_md
      FROM notebooks.notes
      WHERE title_projection_version < 1
      ORDER BY id
      LIMIT 500
    `;
    if (rows.length === 0) break;

    const ids = toPgUuidArray(rows.map((row) => row.id));
    const titles = toPgTextArray(rows.map((row) => deriveNoteTitle(row.content_md)));
    await sql`
      UPDATE notebooks.notes AS note
      SET title = projected.title,
          title_projection_version = 1
      FROM unnest(${ids}::uuid[], ${titles}::text[]) AS projected(id, title)
      WHERE note.id = projected.id
    `;
    projectedTitles += rows.length;
  }
  await sql`ALTER TABLE notebooks.notes ALTER COLUMN title_projection_version SET DEFAULT 1`.simple();
  if (projectedTitles > 0) console.log(`  ✓ derived title backfill: ${projectedTitles} note(s)`);
};
