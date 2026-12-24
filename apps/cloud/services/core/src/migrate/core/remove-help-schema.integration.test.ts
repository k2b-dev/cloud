import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useFreshDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { migrate } from "./remove-help-schema";

// Final Help DDL from 5a24369ecd^:packages/cloud/src/services/help/store.ts.
// Help defined no functions, sequences, triggers or explicit grants. Its optional
// pg_textsearch extension belongs to the operator and must never be dropped.
const formerHelp = async () => {
  await sql`CREATE SCHEMA help`.simple();
  await sql`CREATE TABLE help.corpora (
    app_id text NOT NULL, manifest_hash text NOT NULL, base_locale text NOT NULL,
    last_seen_at timestamptz NOT NULL DEFAULT now(), unregistered_at timestamptz,
    PRIMARY KEY (app_id, manifest_hash)
  )`.simple();
  // Earlier installations retain this index from before ba07d4a80c.
  await sql`CREATE INDEX help_expiry_idx ON help.corpora(last_seen_at)`.simple();
  await sql`CREATE TABLE help.documents (
    app_id text NOT NULL, manifest_hash text NOT NULL, locale text NOT NULL, document_id text NOT NULL,
    title text NOT NULL, description text, icon text, sort_order integer NOT NULL,
    markdown text NOT NULL, search_text text NOT NULL, search_config text NOT NULL,
    search_document tsvector NOT NULL, kind text NOT NULL DEFAULT 'task', needs text,
    next_id text, related text[] NOT NULL DEFAULT '{}',
    PRIMARY KEY (app_id, manifest_hash, locale, document_id),
    FOREIGN KEY (app_id, manifest_hash) REFERENCES help.corpora ON DELETE CASCADE
  )`.simple();
  await sql`CREATE INDEX help_search_idx ON help.documents USING gin(search_document)`.simple();
  const [extension] = await sql<{ installed: boolean }[]>`SELECT EXISTS (
    SELECT FROM pg_extension WHERE extname = 'pg_textsearch') AS installed`;
  if (extension?.installed) {
    for (const config of ["english", "german", "simple"]) {
      await sql
        .unsafe(`CREATE INDEX help_bm25_${config}_idx ON help.documents
        USING bm25(search_text) WITH (text_config='${config}') WHERE search_config='${config}'`)
        .simple();
    }
  }
  await sql`INSERT INTO help.corpora(app_id, manifest_hash, base_locale, last_seen_at)
    VALUES ('legacy', 'old', 'en', '2026-01-01T00:00:00Z')`;
  await sql`INSERT INTO help.documents(app_id, manifest_hash, locale, document_id, title, sort_order,
    markdown, search_text, search_config, search_document)
    VALUES ('legacy', 'old', 'en', 'start', 'Start', 0, 'Old article', 'Old article', 'english',
      to_tsvector('english', 'Old article'))`;
  const indexes = await sql<{ name: string; method: string }[]>`SELECT c.relname AS name, am.amname AS method
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_am am ON am.oid = c.relam
    WHERE n.nspname = 'help' AND c.relkind = 'i' AND c.relname LIKE 'help_bm25_%' ORDER BY c.relname`;
  expect(indexes.map(({ name, method }) => ({ name, method }))).toEqual(
    extension?.installed
      ? [
          { name: "help_bm25_english_idx", method: "bm25" },
          { name: "help_bm25_german_idx", method: "bm25" },
          { name: "help_bm25_simple_idx", method: "bm25" },
        ]
      : [],
  );
  console.info("[help cleanup] BM25 indexes before cleanup:", indexes.map(({ name }) => name).join(", ") || "none (native-only server)");
  return indexes.map(({ name }) => name);
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("removed Help schema", () => {
  let disposable: Awaited<ReturnType<typeof useFreshDatabase>>;
  let setup: () => Promise<void>;
  beforeAll(async () => {
    disposable = await useFreshDatabase("remove_help_schema");
    // Fresh databases do not inherit extensions installed in the runner's database.
    // An extension-capable server must exercise BM25; a missing preload must fail.
    const [extension] = await sql<{ available: boolean }[]>`SELECT EXISTS (
      SELECT FROM pg_available_extensions WHERE name = 'pg_textsearch') AS available`;
    if (extension?.available) await sql`CREATE EXTENSION IF NOT EXISTS pg_textsearch`.simple();
    setup = (await import("../../runtime-helpers")).runCoreSetup;
  });
  afterAll(async () => {
    await sql.close();
    await disposable?.drop();
  });

  test("Core setup handles fresh, upgraded and repeated installations while preserving other schemas", async () => {
    await setup();
    expect((await sql`SELECT to_regnamespace('help') IS NULL AS absent`)[0]?.absent).toBe(true);
    const bm25Indexes = await formerHelp();
    await sql`CREATE SCHEMA help_survivor`.simple();
    await sql`CREATE TABLE help_survivor.documents(id integer PRIMARY KEY, body text)`.simple();
    await sql`INSERT INTO help_survivor.documents VALUES (1, 'Keep this')`;
    const extensions = await sql`SELECT extname FROM pg_extension ORDER BY extname`;
    await setup();
    await setup();
    expect((await sql`SELECT to_regnamespace('help') IS NULL AS absent`)[0]?.absent).toBe(true);
    for (const name of bm25Indexes) expect((await sql`SELECT to_regclass(${`help.${name}`}) IS NULL AS absent`)[0]?.absent).toBe(true);
    console.info(`[help cleanup] BM25 indexes after cleanup: 0 (${bm25Indexes.length} removed)`);
    expect<unknown>(await sql`SELECT * FROM help_survivor.documents`).toEqual([{ id: 1, body: "Keep this" }]);
    expect(await sql`SELECT extname FROM pg_extension ORDER BY extname`).toEqual(extensions);
    const meter = await meterSql();
    try {
      const statements = await meter.during(() => migrate());
      expect(statements).toEqual(["SELECT EXISTS (SELECT FROM pg_namespace WHERE nspname = 'help') AS present"]);
    } finally {
      await meter.close();
    }
  }, 120_000);

  test("unexpected Help objects and external dependencies roll back without deleting data", async () => {
    await formerHelp();
    await sql`CREATE FUNCTION help.keep() RETURNS integer LANGUAGE sql AS 'SELECT 1'`.simple();
    await expect(migrate()).rejects.toThrow();
    expect((await sql`SELECT title FROM help.documents`)[0]?.title).toBe("Start");
    expect((await sql`SELECT help.keep() AS value`)[0]?.value).toBe(1);
    await sql`DROP FUNCTION help.keep()`.simple();
    await sql`CREATE SCHEMA IF NOT EXISTS help_survivor`.simple();
    await sql`CREATE VIEW help_survivor.legacy AS SELECT title FROM help.documents`.simple();
    await expect(migrate()).rejects.toThrow();
    expect((await sql`SELECT title FROM help_survivor.legacy`)[0]?.title).toBe("Start");
    await sql`DROP VIEW help_survivor.legacy`.simple();
    await migrate();
    expect((await sql`SELECT to_regnamespace('help') IS NULL AS absent`)[0]?.absent).toBe(true);
  });

  test("concurrent cleanup rechecks the schema after the other transaction commits", async () => {
    await formerHelp();
    await Promise.all([migrate(), migrate()]);
    expect((await sql`SELECT to_regnamespace('help') IS NULL AS absent`)[0]?.absent).toBe(true);
  });
});
