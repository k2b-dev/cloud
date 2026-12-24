import { addColumns, createIndexes } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

export async function defineRetentionSchema(db: SQL): Promise<void> {
  await db`CREATE TABLE IF NOT EXISTS grids.retention_policies (
    base_id uuid NOT NULL REFERENCES grids.bases(id) ON DELETE CASCADE,
    table_id uuid NOT NULL,
    table_name text NOT NULL CHECK (table_name ~ '^[a-z][a-z0-9_]{0,62}$'),
    minimum_days integer CHECK (minimum_days BETWEEN 1 AND 36500),
    revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_by text NOT NULL,
    PRIMARY KEY (base_id,table_id)
  )`.simple();
  // Hold history survives physical removal of the base and of its actors. Never cascade it away.
  await db`CREATE TABLE IF NOT EXISTS grids.preservation_holds (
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
  await createIndexes(db, "grids.preservation_holds", [
    { name: "holds_created", definition: "(base_id,created_at,id)" },
    { name: "holds_active_created", definition: "(base_id,created_at,id) WHERE released_at IS NULL" },
    { name: "holds_active_scope", definition: "(base_id,table_id) WHERE released_at IS NULL" },
  ]);
  // Like Hold history, this evidence must outlive the base and every restorable SQLite file.
  await db`CREATE TABLE IF NOT EXISTS grids.content_destructions (
    base_id uuid NOT NULL,
    job_id uuid NOT NULL,
    generation integer NOT NULL CHECK (generation >= 0),
    selection jsonb NOT NULL CHECK (jsonb_typeof(selection)='object'),
    state text NOT NULL CHECK (state IN ('pending','unknown','destroyed','cancelled','superseded')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    created_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    destroyed_at timestamptz,
    resolved_by text,
    superseded_version integer CHECK (superseded_version > 0),
    PRIMARY KEY (base_id,job_id),
    CHECK ((state='destroyed') = (destroyed_at IS NOT NULL)),
    CHECK ((state='superseded') = (superseded_version IS NOT NULL)),
    CHECK ((state IN ('destroyed','cancelled','superseded')) = (resolved_by IS NOT NULL))
  )`.simple();
  await createIndexes(db, "grids.content_destructions", [
    { name: "content_destructions_restore", definition: "(base_id,state) WHERE state IN ('pending','unknown','destroyed')" },
  ]);
  await addColumns(db, "grids.content_destructions", {
    archived_through: "bigint NOT NULL DEFAULT 0",
    archive_complete: "boolean NOT NULL DEFAULT false",
    started_by_claim: "jsonb",
  });
  // Content-free audit identity outlives retired objects, the base and every restorable file.
  await db`CREATE TABLE IF NOT EXISTS grids.copy_audit_metadata (
    base_id uuid NOT NULL, object text NOT NULL, audit_id bigint NOT NULL,
    table_id uuid NOT NULL, table_name text NOT NULL, row_id bigint NOT NULL,
    at timestamptz NOT NULL, actor text NOT NULL, operation text NOT NULL, event jsonb NOT NULL,
    PRIMARY KEY (base_id,object,audit_id)
  )`.simple();
  // Job outcomes and confirmations survive base removal, queue retention and process loss.
  await db`CREATE TABLE IF NOT EXISTS grids.destruction_jobs (
    id uuid PRIMARY KEY,
    base_id uuid NOT NULL,
    generation integer NOT NULL CHECK (generation >= 0),
    selection jsonb NOT NULL CHECK (jsonb_typeof(selection)='object'),
    authority jsonb NOT NULL CHECK (jsonb_typeof(authority)='object'),
    created_by text NOT NULL,
    status text NOT NULL CHECK (status IN ('queued','running','cancelling','done','failed','cancelled')),
    attempt integer NOT NULL DEFAULT 1 CHECK (attempt > 0),
    fence bigint NOT NULL DEFAULT 0 CHECK (fence BETWEEN 0 AND 9007199254740991),
    recoveries integer NOT NULL DEFAULT 0 CHECK (recoveries >= 0),
    results jsonb NOT NULL CHECK (jsonb_typeof(results)='array' AND jsonb_array_length(results) BETWEEN 1 AND 20),
    error text,
    dispatched_at timestamptz,
    heartbeat_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
  )`.simple();
  await createIndexes(db, "grids.destruction_jobs", [
    { name: "destruction_jobs_base", definition: "(base_id,created_at,id)" },
    { name: "destruction_jobs_recovery", definition: "(heartbeat_at,id) WHERE status IN ('queued','running','cancelling')" },
    { name: "destruction_jobs_active", definition: "(base_id) WHERE status IN ('queued','running','cancelling')", unique: true },
  ]);
}
