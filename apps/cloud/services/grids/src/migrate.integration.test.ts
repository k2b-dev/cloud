import { expect } from "bun:test";
import { SQL } from "bun";
import { createMigratedDatabase, testFor } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "./migrate";
import { definePreviewSchema } from "./migrate-preview.test-fixture";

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

// The old Grids as far as the migration cares: a table that holds the name `grids.bases`, with a row, a view on it, a
// free sequence, a type and a function.
// The test template runs every app's migration, so the installation starts without the schema the template made.
const createOldGrids = async (db: SQL): Promise<void> => {
  await db`DROP SCHEMA IF EXISTS grids CASCADE`.simple();
  await db`CREATE SCHEMA grids`.simple();
  await db`CREATE TABLE grids.bases (id uuid PRIMARY KEY, name text NOT NULL)`.simple();
  await db`INSERT INTO grids.bases (id, name) VALUES ('00000000-0000-4000-8000-0000000000a1', 'Alte Base')`;
  await db`CREATE VIEW grids.base_names AS SELECT name FROM grids.bases`.simple();
  await db`CREATE SEQUENCE grids.record_numbers`.simple();
  await db`CREATE TYPE grids.field_kind AS ENUM ('text', 'number')`.simple();
  await db`CREATE FUNCTION grids.canonical_text(value text) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT lower(value)'`.simple();
};

const expectOldGridsInLegacy = async (db: SQL): Promise<void> => {
  expect([...(await db`SELECT name FROM grids_legacy.base_names`)]).toEqual([{ name: "Alte Base" }]);
  const legacy = await db<{ name: string }[]>`
    SELECT relname AS name FROM pg_class WHERE relnamespace = 'grids_legacy'::regnamespace AND relkind IN ('r', 'v', 'S') ORDER BY 1`;
  expect(legacy.map((row) => row.name)).toEqual(["base_names", "bases", "record_numbers"]);
  const [moved] = await db<{ type: boolean; routine: boolean }[]>`
    SELECT to_regtype('grids_legacy.field_kind') IS NOT NULL AS type,
      to_regprocedure('grids_legacy.canonical_text(text)') IS NOT NULL AS routine`;
  expect(moved).toEqual({ type: true, routine: true });
};

// An installation that ran the preview (its schema as release af6411ee17 created it) next to the old Grids: the old
// Grids' objects move to grids_legacy, the preview's tables keep their rows under the final names, and the result equals a new installation. A second run
// changes nothing.
dbTest("the migration moves the old Grids aside and gives the preview's tables their final names", async () => {
  const fresh = await createMigratedDatabase("grids_migrate_fresh");
  const upgraded = await createMigratedDatabase("grids_migrate_upgraded");
  const freshDb = new SQL(fresh.url);
  const db = new SQL(upgraded.url);
  try {
    await migrate(freshDb);
    const expected = await catalog(freshDb, "grids");

    await createOldGrids(db);
    await definePreviewSchema(db);
    await db`INSERT INTO grids.v2_bases (id, name) VALUES ('00000000-0000-4000-8000-0000000000b1', 'Neue Base')`;
    await db`INSERT INTO grids.v2_sql_runs (base_id, owner, sql, summary) VALUES ('00000000-0000-4000-8000-0000000000b1', 'user', 'SELECT 1', '{}')`;
    await db`INSERT INTO settings.entries (key, value) VALUES ('grids.v2_base_bytes', 'stored')`;

    await migrate(db);
    await migrate(db);

    expect(await catalog(db, "grids")).toEqual(expected);
    expect([...(await db`SELECT name, generation FROM grids.bases`)]).toEqual([{ name: "Neue Base", generation: 0 }]);
    expect([...(await db`SELECT sql FROM grids.sql_runs`)]).toEqual([{ sql: "SELECT 1" }]);
    expect([...(await db`SELECT key, value FROM settings.entries WHERE key LIKE 'grids.%base_bytes'`)]).toEqual([
      { key: "grids.base_bytes", value: "stored" },
    ]);
    await expectOldGridsInLegacy(db);
  } finally {
    await freshDb.close();
    await db.close();
    await fresh.drop();
    await upgraded.drop();
  }
});

// An installation that never ran the preview: only the old Grids holds `grids.bases`. It moves aside, and the
// migration creates a new installation's schema.
dbTest("the migration moves the old Grids aside also where the preview never ran", async () => {
  const fresh = await createMigratedDatabase("grids_migrate_fresh_old");
  const upgraded = await createMigratedDatabase("grids_migrate_old_only");
  const freshDb = new SQL(fresh.url);
  const db = new SQL(upgraded.url);
  try {
    await migrate(freshDb);
    await createOldGrids(db);
    await db`CREATE TABLE grids._cloud_probe (id integer PRIMARY KEY)`.simple();
    await migrate(db);
    await migrate(db);
    // The platform's own objects in the app's schema stay where the platform looks for them.
    expect((await db`SELECT to_regclass('grids._cloud_probe') IS NOT NULL AS stays`)[0]).toEqual({ stays: true });
    await db`DROP TABLE grids._cloud_probe`.simple();
    expect(await catalog(db, "grids")).toEqual(await catalog(freshDb, "grids"));
    expect([...(await db`SELECT count(*)::int AS n FROM grids.bases`)]).toEqual([{ n: 0 }]);
    await expectOldGridsInLegacy(db);
  } finally {
    await freshDb.close();
    await db.close();
    await fresh.drop();
    await upgraded.drop();
  }
});

// A running preview that holds a table lock: the rename gives up after the migration lock wait instead of queueing
// every Grids query behind it, keeps the preview's names, and succeeds on the next start.
dbTest("the migration gives up on a held table lock and renames on the next start", async () => {
  const database = await createMigratedDatabase("grids_migrate_locked");
  const db = new SQL(database.url);
  const holder = new SQL(database.url);
  let release = () => {};
  try {
    await db`DROP SCHEMA IF EXISTS grids CASCADE`.simple();
    await db`CREATE SCHEMA grids`.simple();
    await definePreviewSchema(db);
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked = () => {};
    const lockTaken = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holding = holder.begin(async (tx) => {
      await tx`LOCK TABLE grids.v2_bases IN ACCESS SHARE MODE`.simple();
      locked();
      await released;
    });
    await lockTaken;
    const started = performance.now();
    await expect(migrate(db)).rejects.toThrow(/lock timeout/);
    expect(performance.now() - started).toBeLessThan(10_000);
    // One transaction: the tables renamed before the wait are back under their preview names too.
    expect(
      (await db`SELECT to_regclass('grids.v2_bases') IS NOT NULL AND to_regclass('grids.v2_sql_runs') IS NOT NULL AS kept`)[0],
    ).toEqual({
      kept: true,
    });
    release();
    await holding;
    await migrate(db);
    expect((await db`SELECT to_regclass('grids.v2_bases') IS NULL AND to_regclass('grids.bases') IS NOT NULL AS renamed`)[0]).toEqual({
      renamed: true,
    });
  } finally {
    release();
    await holder.close();
    await db.close();
    await database.drop();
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
