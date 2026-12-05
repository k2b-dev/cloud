import { addColumns, createIndexes } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

/**
 * The base directory of Grids v2. The base itself (tables, rules, records) lives in its own rsql namespace, which
 * the platform places by the base id and its generation; Postgres keeps only the name, its icon and colour, the
 * stamps, generation, durable deletion intents and who may do what (`grids.v2_base_access` links platform grants in `auth.access`).
 */
export const defineV2Schema = async (sql: SQL): Promise<void> => {
  await sql`
    CREATE TABLE IF NOT EXISTS grids.v2_bases (
      id uuid DEFAULT gen_random_uuid() NOT NULL,
      name text NOT NULL,
      icon text DEFAULT 'database' NOT NULL,
      color text DEFAULT 'blue' NOT NULL,
      created_by uuid,
      created_at timestamp with time zone DEFAULT now() NOT NULL,
      updated_at timestamp with time zone DEFAULT now() NOT NULL,
      generation integer DEFAULT 0 NOT NULL,
      object text,
      CONSTRAINT v2_bases_pkey PRIMARY KEY (id),
      CONSTRAINT v2_bases_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
      CONSTRAINT v2_bases_name_chk CHECK (char_length(btrim(name)) BETWEEN 1 AND 200),
      CONSTRAINT v2_bases_icon_chk CHECK (icon ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(icon) <= 40),
      CONSTRAINT v2_bases_color_chk CHECK (color IN ('blue', 'emerald', 'violet', 'orange', 'red', 'amber', 'zinc', 'cyan', 'rose'))
    )
  `.simple();
  await sql`
    CREATE TABLE IF NOT EXISTS grids.v2_base_access (
      base_id uuid NOT NULL,
      access_id uuid NOT NULL,
      CONSTRAINT v2_base_access_pkey PRIMARY KEY (base_id, access_id),
      CONSTRAINT v2_base_access_base_fkey FOREIGN KEY (base_id) REFERENCES grids.v2_bases(id) ON DELETE CASCADE,
      CONSTRAINT v2_base_access_access_fkey FOREIGN KEY (access_id) REFERENCES auth.access(id) ON DELETE CASCADE
    )
  `.simple();
  // Where the base lives: its generation, and the rsql object its last restore built (the base id while none did).
  await addColumns(sql, "grids.v2_bases", {
    generation: "integer DEFAULT 0 NOT NULL",
    object: "text",
    deletion_id: "uuid",
    deleted_at: "timestamp with time zone",
    deleted_by: "text",
    purge_started_at: "timestamp with time zone",
    purge_started_by: "text",
    purge_failures: "integer DEFAULT 0 NOT NULL",
    purge_retry_at: "timestamp with time zone",
    initializing_at: "timestamp with time zone",
  });
  await createIndexes(sql, "grids.v2_bases", [{ name: "v2_bases_trash", definition: "(id) WHERE deleted_at IS NOT NULL" }]);
  await createIndexes(sql, "grids.v2_bases", [
    { name: "v2_bases_purge_retry", definition: "(purge_retry_at, purge_started_at, id) WHERE purge_started_at IS NOT NULL" },
  ]);
  await createIndexes(sql, "grids.v2_bases", [
    { name: "v2_bases_initializing", definition: "(initializing_at, id) WHERE initializing_at IS NOT NULL" },
  ]);
  // A committed record-purge intent survives either database failing after the other committed.
  await sql`CREATE TABLE IF NOT EXISTS grids.v2_record_purges (
    base_id uuid NOT NULL REFERENCES grids.v2_bases(id) ON DELETE CASCADE,
    generation integer NOT NULL,
    table_name text NOT NULL,
    row_id bigint NOT NULL,
    revision bigint NOT NULL,
    deletion_id uuid NOT NULL,
    started_at timestamptz NOT NULL DEFAULT now(),
    started_by text NOT NULL,
    completed_at timestamptz,
    PRIMARY KEY (base_id, generation, table_name, row_id, revision)
  )`.simple();
  await createIndexes(sql, "grids.v2_record_purges", [
    { name: "v2_record_purges_pending", definition: "(base_id, generation, table_name, row_id) WHERE completed_at IS NULL" },
  ]);
  // Only a missing index takes the table lock, not every start.
  await createIndexes(sql, "grids.v2_base_access", [{ name: "idx_grids_v2_base_access_access", definition: "(access_id)" }]);
  // File capabilities retain only metadata and receipts; bytes stay in the base, as with HTTP uploads.
  await sql`CREATE TABLE IF NOT EXISTS grids.v2_file_uploads (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    base_id uuid NOT NULL REFERENCES grids.v2_bases(id) ON DELETE CASCADE,
    operation_key text NOT NULL UNIQUE,
    request_hash text NOT NULL,
    actor_id text NOT NULL,
    subject jsonb NOT NULL,
    generation integer NOT NULL,
    schema_version integer NOT NULL,
    table_name text NOT NULL,
    field_name text NOT NULL,
    name text NOT NULL,
    media_type text NOT NULL,
    size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
    aborted boolean NOT NULL DEFAULT false,
    file jsonb,
    expires_at timestamptz NOT NULL,
    CHECK (NOT aborted OR file IS NULL)
  )`.simple();
  await createIndexes(sql, "grids.v2_file_uploads", [{ name: "v2_file_uploads_expiry", definition: "(expires_at,id)" }]);
};
