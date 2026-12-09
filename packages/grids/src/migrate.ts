import { sql as defaultSql } from "@k2b/cloud";
import type { ReservedSQL, SQL, TransactionSQL } from "bun";
import { defineRetentionSchema } from "./v2/retention-schema";
import { defineV2Schema } from "./v2/schema-sql";
import { defineSqlConsoleSchema } from "./v2/sql-schema";
import { defineTransferSchema } from "./v2/transfer-schema";

// The Grids schema plus explicit, one-way upgrades from the preceding schema. IF NOT EXISTS does not reconcile existing
// columns or constraints, so schema changes need idempotent steps here, not just edited CREATEs. The old Grids' tables,
// views, functions and types move to `grids_legacy` unchanged; a later release removes that schema.
export const migrate = async (sql: SQL = defaultSql): Promise<void> => {
  const connection = await sql.reserve();
  let transactionStarted = false;
  try {
    await connection`BEGIN`.simple();
    transactionStarted = true;
    // The guard is transaction-scoped so that it also holds behind a
    // transaction pooler; the whole migration runs in this one transaction.
    await connection`SELECT pg_advisory_xact_lock(hashtextextended('grids:migrate', 0))`;
    await connection`CREATE SCHEMA IF NOT EXISTS grids`.simple();
    await renameFromPreview(connection);
    await defineV2Schema(connection);
    await defineRetentionSchema(connection);
    await defineTransferSchema(connection);
    await defineSqlConsoleSchema(connection);
    await connection`COMMIT`.simple();
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) await connection`ROLLBACK`.simple().catch(() => undefined);
    throw error;
  } finally {
    connection.release();
  }
};

/**
 * Grids took over the names of the old Grids: its tables lost their `v2_` prefix. Before the rename, everything of the
 * old Grids moves to `grids_legacy`, so `grids.bases` and the other names are free. Runs when the preview's tables are
 * still there, or when an old `grids.bases` (without `generation`) holds the name; otherwise it does nothing.
 */
const renameFromPreview = async (db: TransactionSQL | ReservedSQL): Promise<void> => {
  const [state] = await db<{ preview: boolean; old: boolean }[]>`
    SELECT to_regclass('grids.v2_bases') IS NOT NULL AS preview,
      to_regclass('grids.bases') IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('grids.bases') AND attname = 'generation' AND NOT attisdropped
      ) AS old`;
  if (!state?.preview && !state?.old) return;
  await db`CREATE SCHEMA IF NOT EXISTS grids_legacy`.simple();
  // Tables carry their indexes, triggers, constraints and owned sequences with them.
  const relations = await db<{ name: string; kind: string }[]>`
    SELECT c.relname AS name, c.relkind::text AS kind FROM pg_class c
    WHERE c.relnamespace = 'grids'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND c.relname NOT LIKE 'v2\_%'
      AND NOT (c.relkind = 'S' AND EXISTS (
        SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i')))`;
  const statement = { r: "TABLE", p: "TABLE", v: "VIEW", m: "MATERIALIZED VIEW", f: "FOREIGN TABLE", S: "SEQUENCE" } as const;
  for (const relation of relations) {
    const kind = statement[relation.kind as keyof typeof statement];
    await db.unsafe(`ALTER ${kind} grids.${quote(relation.name)} SET SCHEMA grids_legacy`);
  }
  const routines = await db<{ signature: string }[]>`
    SELECT p.oid::regprocedure::text AS signature FROM pg_proc p WHERE p.pronamespace = 'grids'::regnamespace`;
  for (const routine of routines) await db.unsafe(`ALTER ROUTINE ${routine.signature} SET SCHEMA grids_legacy`);
  const types = await db<{ name: string }[]>`
    SELECT t.typname AS name FROM pg_type t WHERE t.typnamespace = 'grids'::regnamespace AND t.typtype IN ('e', 'd', 'c', 'r')
      AND (t.typtype <> 'c' OR (SELECT c.relkind FROM pg_class c WHERE c.oid = t.typrelid) = 'c')`;
  for (const type of types) await db.unsafe(`ALTER TYPE grids.${quote(type.name)} SET SCHEMA grids_legacy`);
  // The preview's tables, their indexes, constraints and sequences take the names without `v2_`.
  const tables = await db<{ name: string }[]>`
    SELECT relname AS name FROM pg_class WHERE relnamespace = 'grids'::regnamespace AND relkind = 'r' AND relname LIKE 'v2\_%'`;
  for (const table of tables) {
    const constraints = await db<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint WHERE conrelid = ${`grids.${table.name}`}::regclass AND contype IN ('c', 'f', 'n')
        AND conname LIKE 'v2\_%'`;
    for (const constraint of constraints)
      await db.unsafe(
        `ALTER TABLE grids.${quote(table.name)} RENAME CONSTRAINT ${quote(constraint.name)} TO ${quote(withoutPrefix(constraint.name))}`,
      );
    await db.unsafe(`ALTER TABLE grids.${quote(table.name)} RENAME TO ${quote(withoutPrefix(table.name))}`);
  }
  // Index names include those of primary keys and unique constraints, which follow their index.
  const indexes = await db<{ name: string }[]>`
    SELECT relname AS name FROM pg_class WHERE relnamespace = 'grids'::regnamespace AND relkind IN ('i', 'S')
      AND (relname LIKE 'v2\_%' OR relname LIKE 'idx\_grids\_v2\_%')`;
  for (const index of indexes) {
    const kind = (
      await db<{ kind: string }[]>`SELECT relkind::text AS kind FROM pg_class WHERE oid = ${`grids.${index.name}`}::regclass`
    )[0]?.kind;
    await db.unsafe(
      `ALTER ${kind === "S" ? "SEQUENCE" : "INDEX"} grids.${quote(index.name)} RENAME TO ${quote(index.name.replace(/^(idx_grids_)?v2_/, "$1"))}`,
    );
  }
  // The base size setting lost its prefix too; an administrator's value moves with it.
  if ((await db<{ present: boolean }[]>`SELECT to_regclass('settings.entries') IS NOT NULL AS present`)[0]?.present) {
    await db`INSERT INTO settings.entries (key, value, updated_at)
      SELECT 'grids.base_bytes', value, updated_at FROM settings.entries WHERE key = 'grids.v2_base_bytes' ON CONFLICT (key) DO NOTHING`;
    await db`DELETE FROM settings.entries WHERE key = 'grids.v2_base_bytes'`;
  }
};

const withoutPrefix = (name: string): string => name.replace(/^v2_/, "");
const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;
