import { sql } from "@k2b/cloud";
import { addColumns, createIndexes } from "@k2b/cloud/services/migration-ddl";

/**
 * Files on S3: Postgres holds the tree and every revision, S3 holds the bytes under keys that are never overwritten.
 * Paths sort with the C collation, the byte order S3 lists in, so a subtree is one index range.
 */
export async function migrateS3Store() {
  await sql`CREATE TABLE IF NOT EXISTS filesv2.s3_entries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    root text NOT NULL,
    path text COLLATE "C" NOT NULL CHECK (path <> '' AND path !~ '(^|/)(\\.{1,2})?(/|$)'),
    parent text COLLATE "C" NOT NULL,
    directory boolean NOT NULL,
    size bigint NOT NULL DEFAULT 0 CHECK (size >= 0),
    revision_id uuid,
    modified timestamptz NOT NULL DEFAULT now(),
    UNIQUE (root, path),
    CHECK (directory = (revision_id IS NULL))
  )`.simple();
  await createIndexes(sql, "filesv2.s3_entries", [{ name: "filesv2_s3_children", definition: "(root, parent, path)" }]);
  await sql`CREATE TABLE IF NOT EXISTS filesv2.s3_revisions (
    id uuid PRIMARY KEY,
    entry_id uuid NOT NULL REFERENCES filesv2.s3_entries(id) ON DELETE CASCADE,
    object_key text NOT NULL,
    size bigint NOT NULL CHECK (size >= 0),
    -- Known for single-request writes; a browser upload in parts has a hash per segment only.
    sha256 text,
    media_type text,
    created_at timestamptz NOT NULL DEFAULT now(),
    pinned boolean NOT NULL DEFAULT false,
    metadata jsonb,
    -- Set when a newer revision replaced this one: it is then a version of the file, as Filegate keeps them.
    retired_at timestamptz
  )`.simple();
  await createIndexes(sql, "filesv2.s3_revisions", [
    { name: "filesv2_s3_revisions_entry", definition: "(entry_id, created_at DESC, id DESC)" },
    { name: "filesv2_s3_revisions_object", definition: "(object_key)" },
  ]);
  // An object whose last revision went away waits here until the installation's deletion delay has passed. The
  // maintenance sweep takes due rows in `due_at` order, so a long queue of waiting rows costs a claim nothing. An object
  // that lost several references has a row for each; the sweep looks the others up and waits for the latest.
  await sql`CREATE TABLE IF NOT EXISTS filesv2.s3_object_deletions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    object_key text NOT NULL,
    due_at timestamptz NOT NULL,
    attempts int NOT NULL DEFAULT 0,
    last_error text
  )`.simple();
  await createIndexes(sql, "filesv2.s3_object_deletions", [
    { name: "filesv2_s3_deletions_due", definition: "(due_at)" },
    { name: "filesv2_s3_deletions_object", definition: "(object_key)" },
  ]);
  // The one pass that applies changed version numbers to every file: whether it still runs, and the last file it did.
  await sql`CREATE TABLE IF NOT EXISTS filesv2.version_pass (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    pending boolean NOT NULL DEFAULT false,
    after_id uuid
  )`.simple();
  await sql`INSERT INTO filesv2.version_pass (singleton) VALUES (true) ON CONFLICT DO NOTHING`;
  // Files whose versions maintenance looks at again: a try failed, somebody worked on the file, or more is left to do.
  // Without a foreign key, because a deleted file then never waits for maintenance; its row goes with the next look.
  await sql`CREATE TABLE IF NOT EXISTS filesv2.version_checks (
    entry_id uuid PRIMARY KEY,
    due_at timestamptz NOT NULL DEFAULT now(),
    attempts int NOT NULL DEFAULT 0,
    last_error text
  )`.simple();
  await createIndexes(sql, "filesv2.version_checks", [{ name: "filesv2_version_checks_due", definition: "(due_at)" }]);
  // A browser upload in parts: one S3 multipart upload per session, one row per received segment.
  await sql`CREATE TABLE IF NOT EXISTS filesv2.s3_upload_sessions (
    id uuid PRIMARY KEY,
    root text NOT NULL,
    path text COLLATE "C" NOT NULL,
    size bigint NOT NULL CHECK (size >= 0),
    chunk_size int NOT NULL CHECK (chunk_size > 0),
    idempotency_key text,
    options jsonb NOT NULL,
    object_key text NOT NULL,
    upload_id text,
    state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','committed','aborted','expired')),
    result jsonb,
    expires_at timestamptz NOT NULL,
    terminal_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (root, idempotency_key)
  )`.simple();
  // Requests with the upload link: when all that were used have come back, see `countedRead` in `service/s3-sessions.ts`.
  await addColumns(sql, "filesv2.s3_upload_sessions", { requests_until: "timestamptz" });
  await createIndexes(sql, "filesv2.s3_upload_sessions", [
    { name: "filesv2_s3_sessions_open", definition: "(expires_at) WHERE state = 'open'" },
    { name: "filesv2_s3_sessions_terminal", definition: "(terminal_at) WHERE terminal_at IS NOT NULL" },
  ]);
  await sql`CREATE TABLE IF NOT EXISTS filesv2.s3_upload_segments (
    session_id uuid NOT NULL REFERENCES filesv2.s3_upload_sessions(id) ON DELETE CASCADE,
    index int NOT NULL CHECK (index >= 0 AND index < 10000),
    size int NOT NULL CHECK (size >= 0),
    hash text NOT NULL,
    etag text NOT NULL,
    PRIMARY KEY (session_id, index)
  )`.simple();
}
