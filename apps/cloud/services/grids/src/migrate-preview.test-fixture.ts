// The Grids preview's schema as release af6411ee17 created it, verbatim from its four schema files, with the `v2_`
// names the rename in `migrate.ts` takes over. Only `migrate.integration.test.ts` uses it.
import { addColumns, createIndexes } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

/**
 * The base directory of Grids v2. The base itself (tables, rules, records) lives in its own rsql namespace, which
 * the platform places by the base id and its generation; Postgres keeps only the name, its icon and colour, the
 * stamps, generation, durable deletion intents and who may do what (`grids.v2_base_access` links platform grants in `auth.access`).
 */
const previewDirectorySchema = async (sql: SQL): Promise<void> => {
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

async function previewRetentionSchema(db: SQL): Promise<void> {
  await db`CREATE TABLE IF NOT EXISTS grids.v2_retention_policies (
    base_id uuid NOT NULL REFERENCES grids.v2_bases(id) ON DELETE CASCADE,
    table_id uuid NOT NULL,
    table_name text NOT NULL CHECK (table_name ~ '^[a-z][a-z0-9_]{0,62}$'),
    minimum_days integer CHECK (minimum_days BETWEEN 1 AND 36500),
    revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_by text NOT NULL,
    PRIMARY KEY (base_id,table_id)
  )`.simple();
  // Hold history survives physical removal of the base and of its actors. Never cascade it away.
  await db`CREATE TABLE IF NOT EXISTS grids.v2_preservation_holds (
    id uuid PRIMARY KEY,
    base_id uuid NOT NULL,
    table_id uuid,
    table_name text CHECK (table_name ~ '^[a-z][a-z0-9_]{0,62}$'),
    reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000 AND reason=btrim(reason)),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    created_by text NOT NULL,
    released_at timestamptz,
    released_by text,
    release_reason text CHECK (char_length(release_reason) BETWEEN 1 AND 1000 AND release_reason=btrim(release_reason)),
    CHECK ((table_id IS NULL) = (table_name IS NULL)),
    CHECK ((released_at IS NULL AND released_by IS NULL AND release_reason IS NULL)
      OR (released_at IS NOT NULL AND released_by IS NOT NULL AND release_reason IS NOT NULL AND released_at>=created_at))
  )`.simple();
  await createIndexes(db, "grids.v2_preservation_holds", [
    { name: "v2_holds_created", definition: "(base_id,created_at,id)" },
    { name: "v2_holds_active_created", definition: "(base_id,created_at,id) WHERE released_at IS NULL" },
    { name: "v2_holds_active_scope", definition: "(base_id,table_id) WHERE released_at IS NULL" },
  ]);
}

async function previewTransferSchema(db: SQL): Promise<void> {
  await db`CREATE TABLE IF NOT EXISTS grids.v2_transfer_owners (
    owner text PRIMARY KEY, last_served_at timestamptz NOT NULL DEFAULT 'epoch'
  )`.simple();
  await db`
    CREATE TABLE IF NOT EXISTS grids.v2_transfers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner text NOT NULL,
      subject jsonb NOT NULL,
      actor_id text,
      actor_user_id uuid,
      request_key uuid NOT NULL,
      kind text NOT NULL CHECK (kind IN ('export','import')),
      source_base_id uuid,
      target_base_id uuid,
      name text NOT NULL,
      file_name text NOT NULL,
      max_bytes bigint NOT NULL CHECK (max_bytes > 0),
      expected_bytes bigint,
      bytes bigint NOT NULL DEFAULT 0,
      input_chunks integer NOT NULL DEFAULT 0,
      output_chunks integer NOT NULL DEFAULT 0,
      status text NOT NULL CHECK (status IN ('uploading','queued','running','ready','failed','cancelled','expired')),
      stage text NOT NULL DEFAULT 'upload' CHECK (stage IN ('upload','snapshot','validate','install','publish','done')),
      attempt integer NOT NULL DEFAULT 1,
      recoveries integer NOT NULL DEFAULT 0,
      reserved_bytes bigint NOT NULL DEFAULT 0,
      dispatched_at timestamptz,
      queue_failed_at timestamptz,
      checks jsonb NOT NULL DEFAULT '[]',
      error text,
      candidate text,
      run_token uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      UNIQUE(owner,request_key)
    )
  `.simple();
  // The import core can deploy first. Older intents have no recoverable actor UID;
  // preserve their known user identity rather than inventing an actor from their owner.
  await addColumns(db, "grids.v2_transfers", {
    actor_id: "text",
    recoveries: "integer NOT NULL DEFAULT 0",
    reserved_bytes: "bigint NOT NULL DEFAULT 0",
    dispatched_at: "timestamptz",
    queue_failed_at: "timestamptz",
  });
  await db`INSERT INTO grids.v2_transfer_owners(owner) SELECT DISTINCT owner FROM grids.v2_transfers
    ON CONFLICT(owner) DO NOTHING`;
  await createIndexes(db, "grids.v2_transfer_owners", [{ name: "v2_transfer_owners_fair", definition: "(last_served_at,owner)" }]);
  await db`
    CREATE TABLE IF NOT EXISTS grids.v2_transfer_chunks (
      transfer_id uuid NOT NULL REFERENCES grids.v2_transfers(id) ON DELETE CASCADE,
      side text NOT NULL CHECK (side IN ('input','output')),
      part integer NOT NULL CHECK (part >= 0),
      body bytea NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 1048576),
      PRIMARY KEY(transfer_id,side,part)
    )
  `.simple();
  // The core retained input even after publication. Count those bytes until expiry;
  // imports published by the new worker have no input chunks and stay unreserved.
  await db`UPDATE grids.v2_transfers t SET reserved_bytes=greatest(1048576,
      CASE WHEN kind='export' AND status<>'ready' THEN max_bytes
        WHEN kind='export' THEN bytes ELSE expected_bytes END)
    WHERE reserved_bytes=0 AND expires_at>now() AND status<>'expired'
      AND (kind='export' OR status<>'ready' OR EXISTS (
        SELECT 1 FROM grids.v2_transfer_chunks c WHERE c.transfer_id=t.id AND c.side='input'))`;
  await createIndexes(db, "grids.v2_transfers", [
    { name: "v2_transfers_pending", definition: "(updated_at,id) WHERE status IN ('queued','running')" },
    { name: "v2_transfers_owner", definition: "(owner,created_at DESC,id DESC)" },
    { name: "v2_transfers_expiry", definition: "(expires_at,id) WHERE status <> 'expired'" },
    {
      name: "v2_transfers_owner_budget",
      definition: "(owner,expires_at) INCLUDE (status,reserved_bytes) WHERE reserved_bytes>0 AND status<>'expired'",
    },
    { name: "v2_transfers_source", definition: "(source_base_id,id) WHERE kind = 'export'" },
    {
      name: "v2_transfers_private_target",
      definition: "(target_base_id,expires_at) WHERE kind = 'import' AND status IN ('uploading','queued','running','failed','cancelled')",
    },
    { name: "v2_transfers_owner_pending", definition: "(owner,created_at,id) WHERE status IN ('uploading','queued','running')" },
  ]);
}

/**
 * What the SQL console keeps per person and base: saved queries (at most 100) and the last 50 runs. Both belong to the
 * person, not to the base, so they live here and not in the base's file; deleting the base deletes them.
 */
const previewSqlConsoleSchema = async (db: SQL): Promise<void> => {
  await db`
    CREATE TABLE IF NOT EXISTS grids.v2_sql_saved (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      base_id uuid NOT NULL REFERENCES grids.v2_bases(id) ON DELETE CASCADE,
      owner text NOT NULL,
      name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
      sql text NOT NULL CHECK (octet_length(sql) BETWEEN 1 AND 16384),
      rows integer CHECK (rows >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`.simple();
  await db`
    CREATE TABLE IF NOT EXISTS grids.v2_sql_runs (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      base_id uuid NOT NULL REFERENCES grids.v2_bases(id) ON DELETE CASCADE,
      owner text NOT NULL,
      sql text NOT NULL CHECK (octet_length(sql) BETWEEN 1 AND 16384),
      ran_at timestamptz NOT NULL DEFAULT now(),
      summary jsonb NOT NULL
    )`.simple();
  await createIndexes(db, "grids.v2_sql_saved", [{ name: "v2_sql_saved_owner", definition: "(base_id, owner, updated_at DESC, id)" }]);
  await createIndexes(db, "grids.v2_sql_runs", [{ name: "v2_sql_runs_owner", definition: "(base_id, owner, id DESC)" }]);
};

export const definePreviewSchema = async (db: SQL): Promise<void> => {
  await db`CREATE SCHEMA IF NOT EXISTS grids`.simple();
  await previewDirectorySchema(db);
  await previewRetentionSchema(db);
  await previewTransferSchema(db);
  await previewSqlConsoleSchema(db);
};
