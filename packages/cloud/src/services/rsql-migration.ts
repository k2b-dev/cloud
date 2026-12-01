import type { SQL } from "bun";
import { buildConcurrentIndexesInBackground } from "./concurrent-index";
import { logger } from "./logging";
import { createIndexes } from "./migration-ddl";

const log = logger("cloud:rsql");
const PREFIX_INDEX = { name: "namespaces_app_object_c", table: "rsql.namespaces", definition: `(app_id, object_id COLLATE "C")` };

/** Called by Core under its migration lock, before applications start. */
export async function migrateRsqlSchema(tx: SQL) {
  await tx`CREATE SCHEMA IF NOT EXISTS rsql`.simple();
  const [before] = await tx<{ table: boolean; index: boolean }[]>`SELECT to_regclass(${PREFIX_INDEX.table}) IS NOT NULL AS table,
    EXISTS (SELECT 1 FROM pg_catalog.pg_index WHERE indexrelid = to_regclass(${`rsql.${PREFIX_INDEX.name}`}) AND indisvalid) AS index`;
  await tx`CREATE TABLE IF NOT EXISTS rsql.namespaces (
    app_id TEXT NOT NULL, object_id TEXT NOT NULL, namespace TEXT NOT NULL UNIQUE,
    server_url TEXT NOT NULL, PRIMARY KEY(app_id,object_id)
  )`.simple();
  // Listings by prefix compare ids as bytes; this index serves them under any database collation. A new, empty table
  // gets it at once; an installation that has placements builds it next to live writes, and listings work meanwhile.
  if (!before?.table) await createIndexes(tx, PREFIX_INDEX.table, [PREFIX_INDEX]);
  else if (!before.index) void buildConcurrentIndexesInBackground([PREFIX_INDEX], { log, purpose: "rsql object listings" });
  await tx`CREATE TABLE IF NOT EXISTS rsql.migrations(name TEXT PRIMARY KEY)`.simple();
}

export async function migrateRsqlSettings(tx: SQL) {
  // Match Core's migration and namespace lifecycle locks during the cutover.
  await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.code.migrate', 0))`;
  await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.code.database-lifecycle', 0))`;
  await migrateRsqlSchema(tx);
  const applied = await tx`INSERT INTO rsql.migrations(name) VALUES('code-settings-v1') ON CONFLICT DO NOTHING RETURNING name`;
  // The three settings form one connection. Never combine credentials or targets
  // from a legacy endpoint with an already configured platform endpoint.
  const existing = await tx`SELECT key FROM settings.entries WHERE key IN ('rsql.url','rsql.api_token','rsql.allowed_targets')`;
  if (applied.length && !existing.length) {
    await tx`INSERT INTO settings.entries(key,value,updated_at,updated_by)
    SELECT 'rsql.' || substring(key FROM length('core.code.rsql_') + 1),value,updated_at,updated_by
    FROM settings.entries WHERE key IN ('core.code.rsql_url','core.code.rsql_api_token','core.code.rsql_allowed_targets')
    ON CONFLICT DO NOTHING`;
    // Copy authenticated ciphertext intact, including unreadable rows. Removing
    // the retired names prevents stale values reappearing after an operator reset.
    await tx`DELETE FROM settings.entries WHERE key IN ('core.code.rsql_url','core.code.rsql_api_token','core.code.rsql_allowed_targets')`;
  }
  // The earlier Code migration can precede this step by many migrations. A
  // legacy replica may have committed another database in that interval.
  const [tables] = await tx<{ ready: boolean }[]>`SELECT to_regclass('code.databases') IS NOT NULL
    AND to_regclass('code.database_deletions') IS NOT NULL AS ready`;
  if (tables?.ready) await adoptCodeRsqlNamespaces(tx, "code-namespaces-v2");
}

/** Adopt the existing physical names; Code data and server placement never move. */
export async function migrateCodeRsqlNamespaces(tx: SQL) {
  await migrateRsqlSchema(tx);
  await adoptCodeRsqlNamespaces(tx, "code-namespaces-v1");
}

async function adoptCodeRsqlNamespaces(tx: SQL, receipt: string) {
  const applied = await tx`INSERT INTO rsql.migrations(name) VALUES(${receipt}) ON CONFLICT DO NOTHING RETURNING name`;
  if (!applied.length) return;
  await tx`INSERT INTO rsql.namespaces(app_id,object_id,namespace,server_url)
    SELECT 'core',namespace,namespace,server_url FROM code.databases
    UNION SELECT 'core',namespace,namespace,server_url FROM code.database_deletions
    ON CONFLICT DO NOTHING`;
}
