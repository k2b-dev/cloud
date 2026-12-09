import { sql } from "@k2b/cloud";
import { createIndexes } from "@k2b/cloud/services/migration-ddl";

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
    sha256 text NOT NULL,
    media_type text,
    created_at timestamptz NOT NULL DEFAULT now(),
    pinned boolean NOT NULL DEFAULT false,
    metadata jsonb
  )`.simple();
  await createIndexes(sql, "filesv2.s3_revisions", [
    { name: "filesv2_s3_revisions_entry", definition: "(entry_id, created_at DESC, id DESC)" },
    { name: "filesv2_s3_revisions_object", definition: "(object_key)" },
  ]);
  // An object whose last revision went away waits here until the installation's deletion delay has passed. The
  // maintenance sweep takes due rows in `due_at` order, so a long queue of waiting rows costs a claim nothing.
  await sql`CREATE TABLE IF NOT EXISTS filesv2.s3_object_deletions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    object_key text NOT NULL,
    due_at timestamptz NOT NULL,
    attempts int NOT NULL DEFAULT 0,
    last_error text
  )`.simple();
  await createIndexes(sql, "filesv2.s3_object_deletions", [{ name: "filesv2_s3_deletions_due", definition: "(due_at)" }]);
}
