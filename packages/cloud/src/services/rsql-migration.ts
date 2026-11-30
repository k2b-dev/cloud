import type { SQL } from "bun";

/** Called by Core under its migration lock, before applications start. */
export async function migrateRsqlSchema(tx: SQL) {
  await tx`CREATE SCHEMA IF NOT EXISTS rsql`.simple();
  await tx`CREATE TABLE IF NOT EXISTS rsql.namespaces (
    app_id TEXT NOT NULL, object_id TEXT NOT NULL, namespace TEXT NOT NULL UNIQUE,
    server_url TEXT NOT NULL, PRIMARY KEY(app_id,object_id)
  )`.simple();
  await tx`CREATE TABLE IF NOT EXISTS rsql.migrations(name TEXT PRIMARY KEY)`.simple();
}

export async function migrateRsqlSettings(tx: SQL) {
  await migrateRsqlSchema(tx);
  const applied = await tx`INSERT INTO rsql.migrations(name) VALUES('code-settings-v1') ON CONFLICT DO NOTHING RETURNING name`;
  if (!applied.length) return;
  // The three settings form one connection. Never combine credentials or targets
  // from a legacy endpoint with an already configured platform endpoint.
  const existing = await tx`SELECT key FROM settings.entries WHERE key IN ('rsql.url','rsql.api_token','rsql.allowed_targets')`;
  if (existing.length) return;
  await tx`INSERT INTO settings.entries(key,value,updated_at,updated_by)
    SELECT 'rsql.' || substring(key FROM length('core.code.rsql_') + 1),value,updated_at,updated_by
    FROM settings.entries WHERE key IN ('core.code.rsql_url','core.code.rsql_api_token','core.code.rsql_allowed_targets')
    ON CONFLICT DO NOTHING`;
  // Copy authenticated ciphertext intact, including unreadable rows. Removing
  // the retired names prevents stale values reappearing after an operator reset.
  await tx`DELETE FROM settings.entries WHERE key IN ('core.code.rsql_url','core.code.rsql_api_token','core.code.rsql_allowed_targets')`;
}

/** Adopt the existing physical names; Code data and server placement never move. */
export async function migrateCodeRsqlNamespaces(tx: SQL) {
  await migrateRsqlSchema(tx);
  const applied = await tx`INSERT INTO rsql.migrations(name) VALUES('code-namespaces-v1') ON CONFLICT DO NOTHING RETURNING name`;
  if (!applied.length) return;
  await tx`INSERT INTO rsql.namespaces(app_id,object_id,namespace,server_url)
    SELECT 'core',namespace,namespace,server_url FROM code.databases
    UNION SELECT 'core',namespace,namespace,server_url FROM code.database_deletions
    ON CONFLICT DO NOTHING`;
}
