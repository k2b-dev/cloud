import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { type CodeDatabase, CodeDatabaseRequestSchema, type CodeKv, type CodeSdkBridge, generateCodeSdk } from "@k2b/cloud/code";
import { connectRsql } from "@k2b/cloud/services/rsql";
import { migrateRsqlSchema } from "@k2b/cloud/services/rsql-migration";
import { encryptValue } from "@k2b/cloud/services/settings/crypto";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { requireInfraUrl, suiteFor, useFreshDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { CODE_RSQL_BUDGETS, type CodeDatabaseClient, createCodeDatabaseClient } from "./database-client";

suiteFor(
  "database",
  "valkey",
  "rsql",
)("Code database adapter against released RSQL", () => {
  let client: CodeDatabaseClient;
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  const first = `code_test_${crypto.randomUUID().replaceAll("-", "")}`;
  const second = `${first}_other`;
  const deleted = `${first}_deleted`;
  const quota = 104857600;
  beforeAll(async () => {
    database = await useFreshDatabase("code_rsql");
    clearProcessApplicationId();
    bindProcessApplicationId("core");
    await sql.begin(migrateRsqlSchema);
    const url = new URL(requireInfraUrl("rsql"));
    await sql`CREATE SCHEMA settings; CREATE TABLE settings.entries(key TEXT PRIMARY KEY,value TEXT NOT NULL)`.simple();
    for (const [key, value] of Object.entries({
      "rsql.url": url.toString(),
      "rsql.api_token": process.env.RSQL_API_TOKEN ?? "cloud-code-test-token",
      "rsql.allowed_targets": [url.hostname],
    }))
      await sql`INSERT INTO settings.entries(key,value) VALUES(${key},${await encryptValue(value)})`;
    client = createCodeDatabaseClient(await connectRsql(CODE_RSQL_BUDGETS).snapshot());
    await client.create(first, quota, 15000);
    await client.create(second, quota, 15000);
  });
  afterAll(async () => {
    try {
      if (client) {
        await client.remove(first);
        await client.remove(second);
        await client.remove(deleted);
      }
    } finally {
      clearProcessApplicationId();
      await database?.drop();
    }
  });

  test("bound writes, injection input and an atomic batch retain only the intended rows", async () => {
    await client.execute(first, {
      operation: "db.exec",
      sql: "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)",
      params: [],
    });
    const injection = "x'); DROP TABLE notes; --";
    expect(await client.execute(first, { operation: "db.exec", sql: "INSERT INTO notes(body) VALUES (?)", params: [injection] })).toEqual({
      changes: 1,
    });
    expect(
      await client.execute(first, { operation: "db.query", sql: "SELECT body FROM notes WHERE body = ?", params: [injection] }),
    ).toEqual([{ body: injection }]);
    expect(
      await client.execute(first, {
        operation: "db.batch",
        statements: [
          { sql: "INSERT INTO notes(body) VALUES (?)", params: ["second"] },
          { sql: "INSERT INTO notes(body) VALUES (?)", params: ["third"] },
        ],
      }),
    ).toEqual([{ changes: 1 }, { changes: 1 }]);
    await expect(
      client.execute(first, {
        operation: "db.batch",
        statements: [
          { sql: "INSERT INTO notes(body) VALUES (?)", params: ["must roll back"] },
          { sql: "INSERT INTO missing_table(body) VALUES (?)", params: ["failure"] },
        ],
      }),
    ).rejects.toMatchObject({ code: "code_db_sql" });
    expect(await client.execute(first, { operation: "db.query", sql: "SELECT count(*) AS total FROM notes", params: [] })).toEqual([
      { total: 3 },
    ]);
  });

  test("namespace isolation also holds for SQL attempting to attach another database", async () => {
    await client.execute(first, { operation: "db.exec", sql: "CREATE TABLE isolation_marker (body TEXT)", params: [] });
    await expect(
      client.execute(second, { operation: "db.query", sql: "SELECT body FROM isolation_marker", params: [] }),
    ).rejects.toMatchObject({
      code: "code_db_sql",
    });
    await expect(
      client.execute(second, { operation: "db.exec", sql: "ATTACH DATABASE ? AS other", params: [first] }),
    ).rejects.toMatchObject({ code: "code_db_sql" });
  });

  test("kv uses the same SQLite namespace, survives runtime replacement and is included in exports", async () => {
    let instance = 0;
    const load = async (namespace: string) => {
      const sdk = generateCodeSdk([], { mode: "personal" });
      const runtime: { kv: CodeKv; db: CodeDatabase; __codeSdk: { bind(bridge: CodeSdkBridge): void } } = await import(
        `data:text/javascript;base64,${Buffer.from(`${sdk.runtime}\n// RSQL kv ${++instance}`).toString("base64")}`
      );
      runtime.__codeSdk.bind({
        call: (operation, input) => client.execute(namespace, CodeDatabaseRequestSchema.parse({ ...input, operation })),
      });
      return runtime;
    };
    const { kv, db } = await load(first);
    await kv.set("sync/position", { after: "message-1" });
    expect(await kv.get<{ after: string }>("sync/position")).toEqual({ after: "message-1" });
    expect(await db.query("SELECT key FROM code_kv")).toEqual([{ key: "sync/position" }]);
    expect(await (await load(first)).kv.get<{ after: string }>("sync/position")).toEqual({ after: "message-1" });
    expect(await (await load(second)).kv.get("sync/position")).toBeUndefined();
    expect(await kv.list("sync/")).toEqual(["sync/position"]);
    const snapshot = new Uint8Array(await (await client.export(first, quota)).arrayBuffer());
    // The exported snapshot contains the helper's ordinary table, including its durable row.
    const exported = Database.deserialize(snapshot);
    try {
      expect(exported.query("SELECT key, value FROM code_kv").all()).toEqual([
        { key: "sync/position", value: JSON.stringify({ after: "message-1" }) },
      ]);
    } finally {
      exported.close();
    }
    await kv.set("sync/second", { after: "message-2" });
    expect(await kv.list("sync/", { limit: 1 })).toEqual(["sync/position"]);
    expect(await kv.list("sync/", { limit: 1, after: "sync/position" })).toEqual(["sync/second"]);
    await kv.set("sync/\u{10FFFF}", true);
    await kv.set("sync/\u{10FFFF}/nested", true);
    expect(await kv.list("sync/\u{10FFFF}")).toEqual(["sync/\u{10FFFF}", "sync/\u{10FFFF}/nested"]);
    expect(await kv.list("absent/")).toEqual([]);
    expect(await kv.list("sync/", { after: "zzz" })).toEqual([]);
    await kv.delete("sync/position");
    expect(await kv.get("sync/position")).toBeUndefined();
  });

  test("RSQL enforces storage quota and the adapter bounds result bytes and statement time", async () => {
    await client.execute(first, { operation: "db.exec", sql: "CREATE TABLE quota_payload (body BLOB)", params: [] });
    const used = await client.size(first);
    await client.configure(first, used + 32768, 15000);
    await expect(
      client.execute(first, { operation: "db.exec", sql: "INSERT INTO quota_payload(body) VALUES (zeroblob(?))", params: [1048576] }),
    ).rejects.toMatchObject({ code: "code_db_full" });
    await client.configure(first, quota, 15000);
    await expect(
      client.execute(first, { operation: "db.query", sql: "SELECT hex(zeroblob(?)) AS body", params: [262144] }),
    ).rejects.toMatchObject({ code: "code_db_limit" });
    await client.configure(first, quota, 20);
    await expect(
      client.execute(first, {
        operation: "db.query",
        sql: "WITH RECURSIVE counter(x) AS (VALUES(0) UNION ALL SELECT x + 1 FROM counter WHERE x < ?) SELECT sum(x) AS total FROM counter",
        params: [1000000000],
      }),
    ).rejects.toMatchObject({ code: "code_db_timeout" });
  });

  test("export returns a consistent SQLite snapshot through the released RSQL export API", async () => {
    const response = await client.export(first, quota);
    const snapshot = new Uint8Array(await response.arrayBuffer());
    expect(new TextDecoder().decode(snapshot.subarray(0, 16))).toBe("SQLite format 3\0");
    expect(snapshot.byteLength).toBeLessThanOrEqual(quota);
  });

  test("configuring or querying a deleted namespace cannot recreate it", async () => {
    await client.create(deleted, quota, 15000);
    await client.remove(deleted);
    await expect(client.configure(deleted, quota, 15000)).rejects.toMatchObject({ code: "code_db_unavailable" });
    await expect(client.execute(deleted, { operation: "db.query", sql: "SELECT 1", params: [] })).rejects.toMatchObject({
      code: "code_db_unavailable",
    });
    await expect(
      client.execute(deleted, { operation: "db.exec", sql: "CREATE TABLE resurrected (id INTEGER)", params: [] }),
    ).rejects.toMatchObject({
      code: "code_db_unavailable",
    });
    await expect(client.size(deleted)).rejects.toMatchObject({ code: "code_db_unavailable" });
  });
});
