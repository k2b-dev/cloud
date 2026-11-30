import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { suiteFor, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { bindProcessApplicationId, clearProcessApplicationId } from "../_internal/process-identity";
import { sql } from "../runtime/clients";
import { connectRsql } from "./rsql";
import { migrateCodeRsqlNamespaces, migrateRsqlSettings } from "./rsql-migration";
import { decryptValue, encryptValue } from "./settings/crypto";
import { invalidateSettingsCache } from "./settings/store";

suiteFor("database", "valkey")("platform RSQL upgrade", () => {
  let disposable: Awaited<ReturnType<typeof useFreshDatabase>>;
  beforeAll(async () => {
    disposable = await useFreshDatabase("rsql_settings");
    clearProcessApplicationId();
    bindProcessApplicationId("core");
  });
  const connection = () => connectRsql({ statementMs: 15000, resultBytes: 262144, exportMs: 120000 }).snapshot();
  beforeEach(async () => {
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    await sql`DROP SCHEMA IF EXISTS settings CASCADE; DROP SCHEMA IF EXISTS rsql CASCADE; DROP SCHEMA IF EXISTS code CASCADE;
      CREATE SCHEMA settings;
      CREATE TABLE settings.entries(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_by UUID);
      CREATE SCHEMA code;
      CREATE TABLE code.databases(namespace TEXT,server_url TEXT);
      CREATE TABLE code.database_deletions(namespace TEXT,server_url TEXT)`.simple();
  });
  afterAll(async () => {
    clearProcessApplicationId();
    await disposable?.drop();
  });
  test("copies the entire encrypted connection and adopts current and queued-deletion databases without moving data", async () => {
    const values = { url: "http://rsql:8080", api_token: "fixture-private-token", allowed_targets: ["rsql"] };
    for (const [key, value] of Object.entries(values))
      await sql`INSERT INTO settings.entries(key,value) VALUES(${`core.code.rsql_${key}`},${await encryptValue(value)})`;
    const before = await sql<{ key: string; value: string }[]>`SELECT key,value FROM settings.entries ORDER BY key`;
    await sql`INSERT INTO code.databases VALUES('code_c_existing','http://rsql:8080')`;
    await sql`INSERT INTO code.database_deletions VALUES('code_c_deleted','http://rsql:8080')`;
    await sql.begin(async (tx) => {
      await migrateRsqlSettings(tx);
      await migrateCodeRsqlNamespaces(tx);
    });
    const after = await sql<{ key: string; value: string }[]>`SELECT key,value FROM settings.entries ORDER BY key`;
    expect(after).toEqual(before.map((row) => ({ ...row, key: row.key.replace("core.code.rsql_", "rsql.") })));
    for (const row of after) expect(await decryptValue(row.value)).toEqual(new Map(Object.entries(values)).get(row.key.slice(5)));
    expect((await connection()).serverUrl).toBe(values.url);
    expect(
      await sql<
        { app_id: string; object_id: string; namespace: string }[]
      >`SELECT app_id,object_id,namespace FROM rsql.namespaces ORDER BY namespace`,
    ).toEqual([
      { app_id: "core", object_id: "code_c_deleted", namespace: "code_c_deleted" },
      { app_id: "core", object_id: "code_c_existing", namespace: "code_c_existing" },
    ]);
    await sql`DELETE FROM settings.entries WHERE key='rsql.api_token'`;
    await sql.begin(migrateRsqlSettings);
    expect(await sql`SELECT key FROM settings.entries WHERE key='rsql.api_token'`).toHaveLength(0);
  });
  test("unreadable ciphertext is carried intact instead of silently falling back to defaults", async () => {
    await sql`INSERT INTO settings.entries(key,value) VALUES('core.code.rsql_api_token','unreadable-fixture')`;
    await sql.begin(migrateRsqlSettings);
    expect(await sql<{ key: string; value: string }[]>`SELECT key,value FROM settings.entries`).toEqual([
      { key: "rsql.api_token", value: "unreadable-fixture" },
    ]);
    await expect(connection()).rejects.toMatchObject({ code: "rsql_unavailable" });
  });
  test("a partial platform connection is never combined with legacy credentials or targets", async () => {
    await sql`INSERT INTO settings.entries(key,value) VALUES('rsql.url','new-fixture'),('core.code.rsql_api_token','old-fixture')`;
    await sql.begin(migrateRsqlSettings);
    expect(await sql<{ key: string; value: string }[]>`SELECT key,value FROM settings.entries ORDER BY key`).toEqual([
      { key: "core.code.rsql_api_token", value: "old-fixture" },
      { key: "rsql.url", value: "new-fixture" },
    ]);
  });
  test("retiring the old settings also adopts databases created after the first namespace migration", async () => {
    await sql.begin(migrateCodeRsqlNamespaces);
    await sql`INSERT INTO code.databases VALUES('code_c_late','http://rsql:8080')`;
    await sql`INSERT INTO code.database_deletions VALUES('code_c_late_deleted','http://rsql:8080')`;
    await sql.begin(migrateRsqlSettings);
    expect(await sql<{ namespace: string }[]>`SELECT namespace FROM rsql.namespaces ORDER BY namespace`).toEqual([
      { namespace: "code_c_late" },
      { namespace: "code_c_late_deleted" },
    ]);
  });
  test("cached value reads reject unreadable targets instead of accepting the default allowlist", async () => {
    await sql`INSERT INTO settings.entries(key,value) VALUES('rsql.url',${await encryptValue("http://rsql:8080")}),
      ('rsql.api_token',${await encryptValue("fixture-token")}),('rsql.allowed_targets','unreadable-fixture')`;
    await expect(connection()).rejects.toMatchObject({ code: "rsql_unavailable" });
  });
});
