import { expect } from "bun:test";
import { SQL } from "bun";
import { createMigratedDatabase, testFor } from "../../../scripts/fixtures/test-infra";
import { migrate } from "./migrate";

const dbTest = testFor("database");

// Tables, columns, indexes and constraints of a schema, by name and definition.
const catalog = async (db: SQL, schema: string) => ({
  columns: await db`
    SELECT c.relname AS "table", a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS "notNull",
      pg_get_expr(d.adbin, d.adrelid) AS "default", a.attidentity AS identity
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE c.relnamespace = ${schema}::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY 1, 2`,
  indexes: await db`SELECT indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname = ${schema} ORDER BY 1`,
  constraints: await db`
    SELECT c.relname AS "table", k.conname AS name, pg_get_constraintdef(k.oid) AS definition
    FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid WHERE c.relnamespace = ${schema}::regnamespace ORDER BY 1, 2`,
  sequences: await db`SELECT sequencename AS name FROM pg_sequences WHERE schemaname = ${schema} ORDER BY 1`,
});

// The names the preview release used: every table, index, constraint and sequence had a `v2_` prefix.
const restorePreviewNames = async (db: SQL): Promise<void> => {
  const constraints = await db<{ table: string; name: string }[]>`
    SELECT c.relname AS "table", k.conname AS name FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
    WHERE c.relnamespace = 'grids'::regnamespace AND k.contype IN ('c', 'f', 'n')`;
  for (const { table, name } of constraints) await db.unsafe(`ALTER TABLE grids.${table} RENAME CONSTRAINT ${name} TO v2_${name}`);
  const relations = await db<{ name: string; kind: string }[]>`
    SELECT relname AS name, relkind::text AS kind FROM pg_class WHERE relnamespace = 'grids'::regnamespace AND relkind IN ('r', 'i', 'S')`;
  for (const { name, kind } of relations) {
    const statement = kind === "r" ? "TABLE" : kind === "i" ? "INDEX" : "SEQUENCE";
    const previous = name.startsWith("idx_grids_") ? name.replace("idx_grids_", "idx_grids_v2_") : `v2_${name}`;
    await db.unsafe(`ALTER ${statement} grids.${name} RENAME TO ${previous}`);
  }
};

// An installation that ran the preview next to the old Grids: the old Grids' objects move to grids_legacy, the
// preview's tables keep their rows under the final names, and the result equals a new installation. A second run
// changes nothing.
dbTest("the migration moves the old Grids aside and gives the preview's tables their final names", async () => {
  const fresh = await createMigratedDatabase("grids_migrate_fresh");
  const upgraded = await createMigratedDatabase("grids_migrate_upgraded");
  const freshDb = new SQL(fresh.url);
  const db = new SQL(upgraded.url);
  try {
    await migrate(freshDb);
    const expected = await catalog(freshDb, "grids");

    await migrate(db);
    await restorePreviewNames(db);
    await db`INSERT INTO grids.v2_bases (id, name) VALUES ('00000000-0000-4000-8000-0000000000b1', 'Neue Base')`;
    await db`INSERT INTO grids.v2_sql_runs (base_id, owner, sql, summary) VALUES ('00000000-0000-4000-8000-0000000000b1', 'user', 'SELECT 1', '{}')`;
    await db`INSERT INTO settings.entries (key, value) VALUES ('grids.v2_base_bytes', 'stored')`;
    await db`CREATE TABLE grids.bases (id uuid PRIMARY KEY, name text NOT NULL)`.simple();
    await db`INSERT INTO grids.bases (id, name) VALUES ('00000000-0000-4000-8000-0000000000a1', 'Alte Base')`;
    await db`CREATE VIEW grids.base_names AS SELECT name FROM grids.bases`.simple();
    await db`CREATE SEQUENCE grids.record_numbers`.simple();
    await db`CREATE TYPE grids.field_kind AS ENUM ('text', 'number')`.simple();
    await db`CREATE FUNCTION grids.canonical_text(value text) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT lower(value)'`.simple();

    await migrate(db);
    await migrate(db);

    expect(await catalog(db, "grids")).toEqual(expected);
    expect([...(await db`SELECT name, generation FROM grids.bases`)]).toEqual([{ name: "Neue Base", generation: 0 }]);
    expect([...(await db`SELECT sql FROM grids.sql_runs`)]).toEqual([{ sql: "SELECT 1" }]);
    expect([...(await db`SELECT key, value FROM settings.entries WHERE key LIKE 'grids.%base_bytes'`)]).toEqual([
      { key: "grids.base_bytes", value: "stored" },
    ]);
    expect([...(await db`SELECT name FROM grids_legacy.base_names`)]).toEqual([{ name: "Alte Base" }]);
    const legacy = await db<{ name: string }[]>`
      SELECT relname AS name FROM pg_class WHERE relnamespace = 'grids_legacy'::regnamespace AND relkind IN ('r', 'v', 'S') ORDER BY 1`;
    expect(legacy.map((row) => row.name)).toEqual(["base_names", "bases", "record_numbers"]);
    const [moved] = await db<{ type: boolean; routine: boolean }[]>`
      SELECT to_regtype('grids_legacy.field_kind') IS NOT NULL AS type,
        to_regprocedure('grids_legacy.canonical_text(text)') IS NOT NULL AS routine`;
    expect(moved).toEqual({ type: true, routine: true });
  } finally {
    await freshDb.close();
    await db.close();
    await fresh.drop();
    await upgraded.drop();
  }
});

// A new installation and one that already has the final names: the migration creates nothing in grids_legacy.
dbTest("the migration leaves an installation with the final names alone", async () => {
  const database = await createMigratedDatabase("grids_migrate_final");
  const db = new SQL(database.url);
  try {
    await migrate(db);
    const before = await catalog(db, "grids");
    await migrate(db);
    expect(await catalog(db, "grids")).toEqual(before);
    expect((await db`SELECT to_regnamespace('grids_legacy') IS NULL AS absent`)[0]).toEqual({ absent: true });
  } finally {
    await db.close();
    await database.drop();
  }
});
