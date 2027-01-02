import { sql } from "@k2b/cloud";
import { logger, toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import { buildConcurrentIndexesInBackground } from "@k2b/cloud/services/concurrent-index";
import { addColumns, createIndexes, withTableLock } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";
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
  // An unchanged startup must not take a lock that waits behind another replica's search index build.
  await addColumns(sql, "notebooks.notes", {
    // Keep the Redis stream coordinates for cutover verification. The new log has its own opaque cursor.
    yjs_stream_cursor: "TEXT",
    yjs_history_incomplete: "BOOLEAN NOT NULL DEFAULT FALSE",
    yjs_restore_revision: "BIGINT NOT NULL DEFAULT 0",
    // The last sequence of a retired per-note Yjs topic captured by the shared log or the snapshot.
    yjs_legacy_seq: "BIGINT",
    short_id: "TEXT",
    title_projection_version: "SMALLINT NOT NULL DEFAULT 0",
    data_properties: "JSONB NOT NULL DEFAULT '{}'::jsonb",
    icon: "TEXT",
    cover_kind: "TEXT",
    cover_value: "TEXT",
    app_event_pending_since: "TIMESTAMPTZ",
    app_event_changed_at: "TIMESTAMPTZ",
    // The native search projection remains available without the optional BM25 ranker.
    search_document: `tsvector GENERATED ALWAYS AS (
      setweight(to_tsvector('simple', COALESCE(title, '')), 'A') ||
      setweight(to_tsvector('simple', COALESCE(content_md, '')), 'B')
    ) STORED`,
  });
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
  // A note's look (lib/note-appearance.ts): its symbol (`emoji:<one emoji>` or `ti:<Tabler name>`) and its cover, a
  // kind with its value (a palette key, or an attachment's short ID for an image). Kind and value come together.
  const coverChecked = async (db: SQL) =>
    (await db`SELECT 1 FROM pg_constraint WHERE conname = 'notes_cover_pair_chk' AND conrelid = 'notebooks.notes'::regclass`).length > 0;
  if (!(await coverChecked(sql)))
    await withTableLock(sql, "notebooks.notes", async (tx) => {
      if (await coverChecked(tx)) return;
      await tx`ALTER TABLE notebooks.notes ADD CONSTRAINT notes_cover_pair_chk CHECK (
        (cover_kind IS NULL) = (cover_value IS NULL) AND (cover_kind IS NULL OR cover_kind IN ('color', 'gradient', 'image'))
      )`.simple();
    });

  await createIndexes(sql, "notebooks.notes", [
    { name: "idx_notes_notebook", definition: "(notebook_id)" },
    { name: "idx_notes_parent", definition: "(parent_id)" },
    { name: "idx_notes_notebook_parent_position", definition: "(notebook_id, parent_id, position)" },
    { name: "idx_notes_short_id", definition: "(short_id)", unique: true },
    { name: "idx_notes_notebook_id", definition: "(notebook_id, id)" },
    { name: "idx_notes_notebook_updated", definition: "(notebook_id, updated_at DESC, id)" },
    { name: "idx_notes_updated", definition: "(updated_at DESC, id)" },
    { name: "idx_notes_notebook_list", definition: "(notebook_id, position, updated_at DESC, id DESC)" },
    { name: "idx_notes_notebook_parent_list", definition: "(notebook_id, parent_id, position, updated_at DESC, id DESC)" },
    { name: "idx_notes_notebook_created", definition: "(notebook_id, created_at, id)" },
    { name: "idx_notes_created", definition: "(created_at, id)" },
    { name: "idx_notes_search_document", definition: "USING GIN(search_document)" },
    { name: "idx_notes_app_event_pending", definition: "(app_event_pending_since, id) WHERE app_event_pending_since IS NOT NULL" },
  ]);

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
      await createIndexes(sql, "notebooks.notes", [
        {
          name: "notes_search_bm25_idx",
          definition: `USING bm25 (
            (COALESCE(title, '') || ' ' || COALESCE(title, '') || ' ' || COALESCE(content_md, ''))
          ) WITH (text_config='simple')`,
        },
      ]);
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

  // How the boxes of a kind look in one notebook (lib/callout-looks.ts); a kind without a row has its default look. The
  // reference makes Postgres lock `notebooks.notebooks` against writers while it creates the table, so this waits only
  // briefly and tries again; once the table exists, no start takes a lock. Who changed a look is in `activity_events`.
  await withTableLock(sql, "notebooks.notebooks", async (tx) => {
    await tx`
      CREATE TABLE IF NOT EXISTS notebooks.callout_looks (
        notebook_id UUID NOT NULL REFERENCES notebooks.notebooks(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CONSTRAINT callout_looks_kind_length CHECK (char_length(kind) BETWEEN 1 AND 120),
        word TEXT NOT NULL CONSTRAINT callout_looks_word_length CHECK (char_length(word) BETWEEN 1 AND 60),
        icon TEXT NOT NULL CONSTRAINT callout_looks_icon_name CHECK (char_length(icon) <= 64 AND icon ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
        color TEXT NOT NULL CONSTRAINT callout_looks_color CHECK (
          color IN ('blue', 'emerald', 'violet', 'orange', 'red', 'amber', 'zinc', 'cyan', 'rose') OR color ~ '^#[0-9a-f]{6}$'
        ),
        color_to TEXT CONSTRAINT callout_looks_color_to CHECK (
          color_to IN ('blue', 'emerald', 'violet', 'orange', 'red', 'amber', 'zinc', 'cyan', 'rose') OR color_to ~ '^#[0-9a-f]{6}$'
        ),
        angle SMALLINT CONSTRAINT callout_looks_angle CHECK (angle BETWEEN 0 AND 359),
        show_name BOOLEAN NOT NULL,
        PRIMARY KEY (notebook_id, kind),
        CONSTRAINT callout_looks_gradient CHECK ((color_to IS NULL) = (angle IS NULL))
      )
    `.simple();
  });
  console.log("  ✓ notebooks.callout_looks table");

  // The properties of a notebook's notes (lib/note-properties.ts): what a key is called and which kind its values have.
  // A note holds only keys and values, in its text, so nothing is filled in here. The lock is the same as above.
  await withTableLock(sql, "notebooks.notebooks", async (tx) => {
    await tx`
      CREATE TABLE IF NOT EXISTS notebooks.note_properties (
        notebook_id UUID NOT NULL REFERENCES notebooks.notebooks(id) ON DELETE CASCADE,
        key TEXT NOT NULL CONSTRAINT note_properties_key CHECK (key ~ '^[A-Za-z][A-Za-z0-9_-]{0,63}$'),
        name TEXT NOT NULL CONSTRAINT note_properties_name_length CHECK (char_length(name) BETWEEN 1 AND 60),
        kind TEXT NOT NULL CONSTRAINT note_properties_kind CHECK (kind IN ('text', 'number', 'euro', 'percent', 'date', 'checkbox', 'person', 'tags', 'link', 'created', 'updated', 'backlinks', 'links', 'files', 'tasks')),
        position INTEGER NOT NULL,
        PRIMARY KEY (notebook_id, key)
      )
    `.simple();
    // An installation that had the table before knows fewer kinds. Every row it holds fits the longer list.
    const [known] = await tx<{ complete: boolean }[]>`
      SELECT pg_get_constraintdef(oid) LIKE '%''person''%' AS complete FROM pg_constraint
      WHERE conrelid = 'notebooks.note_properties'::regclass AND conname = 'note_properties_kind'
    `;
    if (!known?.complete)
      await tx`
        ALTER TABLE notebooks.note_properties
          DROP CONSTRAINT IF EXISTS note_properties_kind,
          ADD CONSTRAINT note_properties_kind CHECK (kind IN ('text', 'number', 'euro', 'percent', 'date', 'checkbox', 'person', 'tags', 'link', 'created', 'updated', 'backlinks', 'links', 'files', 'tasks'))
      `.simple();
  });
  await createIndexes(sql, "notebooks.note_properties", [
    { name: "idx_note_properties_name", definition: "(notebook_id, lower(name))", unique: true },
  ]);
  console.log("  ✓ notebooks.note_properties table");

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
  const [projection] = await sql<{ column_default: string | null }[]>`
    SELECT column_default FROM information_schema.columns
    WHERE table_schema = 'notebooks' AND table_name = 'notes' AND column_name = 'title_projection_version'`;
  if (projection?.column_default !== "1") {
    await withTableLock(sql, "notebooks.notes", async (tx) => {
      await tx`ALTER TABLE notebooks.notes ALTER COLUMN title_projection_version SET DEFAULT 1`.simple();
    });
  }
  if (projectedTitles > 0) console.log(`  ✓ derived title backfill: ${projectedTitles} note(s)`);

  // The page list matches substrings, including inside words. The token index cannot serve those searches.
  // LIKE keeps working while the indexes build, including after an interrupted upgrade.
  await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`.simple();
  void buildConcurrentIndexesInBackground(
    [
      { table: "notebooks.notes", name: "idx_notes_title_trgm", definition: "USING gin (lower(title) gin_trgm_ops)" },
      { table: "notebooks.notes", name: "idx_notes_content_trgm", definition: "USING gin (lower(content_md) gin_trgm_ops)" },
    ],
    { log: logger("notebooks:migrate"), purpose: "notebook page search" },
  );
};
