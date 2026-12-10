import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createRsqlClient } from "@k2b/rsql";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, suiteFor, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { bindProcessApplicationId, clearProcessApplicationId } from "../_internal/process-identity";
import { sql } from "../runtime/clients";
import { connectRsql, RsqlCapabilityError } from "./rsql";
import { migrateCodeRsqlNamespaces, migrateRsqlSchema } from "./rsql-migration";
import { placedObjectsQuery } from "./rsql-namespace";
import { encryptValue } from "./settings/crypto";
import { invalidateSettingsCache, writeKey } from "./settings/store";

suiteFor(
  "database",
  "valkey",
  "rsql",
)("application RSQL namespaces", () => {
  let disposable: Awaited<ReturnType<typeof useFreshDatabase>>;
  const budgets = { statementMs: 15000, resultBytes: 262144, exportMs: 120000 };
  const objectId = `base_${crypto.randomUUID()}_test`;
  const connection = (app: string) => {
    clearProcessApplicationId();
    bindProcessApplicationId(app);
    return connectRsql(budgets);
  };
  beforeAll(async () => {
    disposable = await useFreshDatabase("platform_rsql");
    await sql.begin(migrateRsqlSchema);
    await sql`CREATE SCHEMA settings; CREATE TABLE settings.entries(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TIMESTAMPTZ DEFAULT now(),updated_by UUID);
      CREATE SCHEMA code; CREATE TABLE code.databases(namespace TEXT,server_url TEXT); CREATE TABLE code.database_deletions(namespace TEXT,server_url TEXT)`.simple();
  });
  beforeEach(async () => {
    const url = new URL(requireInfraUrl("rsql"));
    for (const [key, value] of Object.entries({
      "rsql.url": url.toString().replace(/\/+$/, ""),
      "rsql.api_token": process.env.RSQL_API_TOKEN ?? "cloud-code-test-token",
      "rsql.allowed_targets": [url.hostname],
    }))
      await sql`INSERT INTO settings.entries(key,value) VALUES(${key},${await encryptValue(value)}) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`;
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
  });
  afterAll(async () => {
    clearProcessApplicationId();
    await disposable?.drop();
  });
  test("apps share a connection while object keys, raw namespace names and SQL cannot cross app ownership", async () => {
    const appA = connection("rsql-test-a");
    const a = await appA.database(objectId);
    const appB = connection("rsql-test-b");
    const b = await appB.database(objectId);
    try {
      expect(a.name).not.toBe(b.name);
      expect(a.name).toHaveLength(64);
      expect((await a.create(104857600, 15000)).ok).toBe(true);
      expect((await b.create(104857600, 15000)).ok).toBe(true);
      expect((await a.query.exec({ sql: "CREATE TABLE marker (value TEXT)", params: [] })).ok).toBe(true);
      expect((await a.query.exec({ sql: "INSERT INTO marker VALUES (?)", params: ["private"] })).ok).toBe(true);
      const same = await appA.database(objectId);
      expect(same.name).toBe(a.name);
      expect((await same.query.run({ sql: "SELECT value FROM marker", params: [] })).ok).toBe(true);
      expect((await b.query.run({ sql: "SELECT value FROM marker", params: [] })).ok).toBe(false);
      const forged = await appB.database(a.name);
      expect(forged.name).not.toBe(a.name);
      expect((await forged.query.run({ sql: "SELECT value FROM marker", params: [] })).status).toBe(404);
      expect((await b.query.exec({ sql: "ATTACH DATABASE ? AS other", params: [a.name] })).ok).toBe(false);
      const health = await a.overview.get();
      expect(health.ok).toBe(true);
      if (health.ok) expect(health.data.storage.used_bytes).toBeGreaterThan(0);
      await writeKey("rsql.url", "http://changed.test");
      const changed = connectRsql(budgets);
      await expect(changed.database(objectId)).rejects.toMatchObject({ code: "rsql_unavailable" });
    } finally {
      await a.remove();
      await b.remove();
    }
  });
  test("warm object access performs no Postgres statements", async () => {
    const app = connection("rsql-meter");
    const database = await app.database(objectId);
    await database.create(104857600, 15000);
    const meter = await meterSql();
    try {
      expect(
        await meter.during(async () => {
          for (let n = 0; n < 3; n++) {
            expect(connectRsql(budgets)).toBe(app);
            const current = await app.database(objectId, { signal: new AbortController().signal });
            expect((await current.query.run({ sql: "SELECT 1 AS value", params: [] })).ok).toBe(true);
            expect((await current.purge()).ok).toBe(true);
          }
        }),
      ).toEqual([]);
    } finally {
      await meter.close();
      await database.remove();
    }
  });
  test("removal preserves placement for endpoint 404 and clears it only for authoritative namespace absence", async () => {
    let code = "not_found";
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => Response.json({ error: code, message: "Fixture absence" }, { status: 404 }),
    });
    try {
      await writeKey("rsql.url", server.url.toString());
      await writeKey("rsql.allowed_targets", ["127.0.0.1"]);
      const app = connection("rsql-delete-evidence");
      const database = await app.database(objectId);
      await sql`INSERT INTO rsql.namespaces(app_id,object_id,namespace,server_url)
        VALUES('rsql-delete-evidence',${objectId},${database.name},${server.url.toString().replace(/\/+$/, "")})`;
      expect(await database.remove()).toMatchObject({ ok: false, status: 404, error: { error: "not_found" } });
      expect(await app.objects(objectId)).toEqual([objectId]);
      code = "namespace_not_found";
      expect(await database.remove()).toMatchObject({ ok: false, status: 404, error: { error: "namespace_not_found" } });
      expect(await app.objects(objectId)).toEqual([]);
    } finally {
      await sql`DELETE FROM rsql.namespaces WHERE app_id='rsql-delete-evidence'`;
      await server.stop(true);
    }
  });
  test("purge stays app-scoped and refuses FTS databases without storage protection", async () => {
    const app = connection("rsql-purge-disabled");
    const database = await app.database(objectId);
    expect((await database.create(1048576, 15000)).ok).toBe(true);
    try {
      expect((await database.query.exec({ sql: "CREATE VIRTUAL TABLE search USING fts5(value)" })).ok).toBe(true);
      expect((await database.query.exec({ sql: "INSERT INTO search VALUES ('retained')" })).ok).toBe(true);
      const refused = await database.purge();
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect([refused.status, refused.error.error]).toEqual([409, "fts_purge_disabled"]);
      expect((await database.configure(1048576, 15000, { ftsSecureDelete: true })).ok).toBe(true);
      const late = await database.purge();
      expect(late.ok).toBe(false);
      if (!late.ok) expect([late.status, late.error.error]).toEqual([409, "fts_residue"]);
      const other = connection("rsql-purge-other");
      expect((await (await other.database(objectId)).purge()).status).toBe(404);
      expect((await (await other.database(database.name)).purge()).status).toBe(404);
      const read = await database.query.run({ sql: "SELECT value FROM search" });
      expect(read.ok && read.data.data).toEqual([{ value: "retained" }]);
    } finally {
      await database.remove();
    }
  });
  test("FTS protection survives explicit configuration and duplication; imported FTS provenance is refused", async () => {
    const app = connection("rsql-purge-protected");
    const source = await app.database(objectId);
    const copyId = `${objectId}_copy`;
    const copy = await app.database(copyId);
    const imported = await app.database(`${objectId}_imported`);
    try {
      const created = await source.create(1048576, 15000, { ftsSecureDelete: true });
      expect(created.ok).toBe(true);
      if (created.ok) expect(created.data.config?.fts_secure_delete).toBe(true);
      const compatible = await source.configure(2097152, 15000);
      expect(compatible.ok).toBe(true);
      if (compatible.ok) expect(compatible.data.config).toMatchObject({ max_db_size: 2097152, fts_secure_delete: true });
      expect((await imported.create(1048576, 15000, { ftsSecureDelete: true })).ok).toBe(true);
      expect((await source.query.exec({ sql: "CREATE VIRTUAL TABLE search USING fts5(value)" })).ok).toBe(true);
      expect((await source.query.exec({ sql: "INSERT INTO search VALUES ('erased')" })).ok).toBe(true);
      const resized = await source.configure(2097152, 15000, { ftsSecureDelete: true });
      expect(resized.ok).toBe(true);
      if (resized.ok) expect(resized.data.config).toMatchObject({ max_db_size: 2097152, fts_secure_delete: true });
      // @ts-expect-error Untyped callers can pass null instead of omitting the storage option.
      const nullable = await source.configure(2097152, 15000, null);
      expect(nullable.ok).toBe(true);
      if (nullable.ok) expect(nullable.data.config?.fts_secure_delete).toBe(true);
      expect((await source.duplicate(copyId)).ok).toBe(true);
      const snapshot = await source.export();
      if (!snapshot.ok || !snapshot.data.body) throw new Error("No snapshot");
      expect((await imported.import(snapshot.data.body)).ok).toBe(true);
      for (const database of [source, copy]) {
        expect((await database.query.exec({ sql: "DELETE FROM search" })).ok).toBe(true);
        expect((await database.purge()).ok).toBe(true);
        const read = await database.query.run({ sql: "SELECT value FROM search" });
        expect(read.ok && read.data.data).toEqual([]);
      }
      const unverified = await imported.purge();
      expect(unverified.ok).toBe(false);
      if (!unverified.ok) expect([unverified.status, unverified.error.error]).toEqual([409, "fts_residue"]);
      // Explicit policies change protection; omitted policies preserve the server's current value.
      expect((await source.configure(1048576, 15000, { ftsSecureDelete: false })).ok).toBe(true);
      const unprotected = await source.configure(2097152, 15000);
      expect(unprotected.ok).toBe(true);
      if (unprotected.ok) expect(unprotected.data.config).toMatchObject({ max_db_size: 2097152, fts_secure_delete: false });
      const reset = await source.purge();
      expect(reset.ok).toBe(false);
      if (!reset.ok) expect([reset.status, reset.error.error]).toEqual([409, "fts_purge_disabled"]);
      const abort = new AbortController();
      const cancelled = await app.database(objectId, { signal: abort.signal });
      abort.abort();
      await expect(cancelled.purge()).rejects.toMatchObject({ code: "rsql_unavailable" });
    } finally {
      await source.remove();
      await copy.remove();
      await imported.remove();
    }
  });
  test("protected creation refuses servers that do not confirm the requested capability", async () => {
    let response: object = { name: "old-server" };
    let requests = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        requests++;
        return Response.json(response, { status: 201 });
      },
    });
    try {
      await writeKey("rsql.url", server.url.toString());
      await writeKey("rsql.allowed_targets", ["127.0.0.1"]);
      const database = await connection("rsql-capability").database(objectId);
      for (const reply of [{ name: "old-server" }, { config: { fts_secure_delete: false } }]) {
        response = reply;
        await expect(database.create(1048576, 15000, { ftsSecureDelete: true })).rejects.toBeInstanceOf(RsqlCapabilityError);
        await expect(database.create(1048576, 15000, { ftsSecureDelete: true })).rejects.toMatchObject({ code: "rsql_fts_unsupported" });
      }
      response = { config: { fts_secure_delete: true } };
      expect((await database.create(1048576, 15000, { ftsSecureDelete: true })).ok).toBe(true);
      const before = requests;
      await expect(database.configure(0, 15000)).rejects.toBeInstanceOf(TypeError);
      await expect(database.configure(2097152, 15001, { ftsSecureDelete: true })).rejects.toBeInstanceOf(TypeError);
      expect(requests).toBe(before);
    } finally {
      await server.stop(true);
    }
  });
  test("configuration without a policy stops if the current namespace configuration cannot be read", async () => {
    const methods: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        methods.push(request.method);
        return Response.json({ error: "database_busy", message: "retry shortly" }, { status: 503 });
      },
    });
    try {
      await writeKey("rsql.url", server.url.toString());
      await writeKey("rsql.allowed_targets", ["127.0.0.1"]);
      const database = await connection("rsql-config-read").database(objectId);
      const result = await database.configure(2097152, 15000);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.error).toBe("database_busy");
      expect(methods).toEqual(["GET"]);
    } finally {
      await server.stop(true);
    }
  });
  test("adopted Code databases read through their original physical namespace", async () => {
    const url = new URL(requireInfraUrl("rsql"));
    const legacy = `code_c_adopted_${crypto.randomUUID().replaceAll("-", "")}`;
    const raw = createRsqlClient({ url: url.toString(), token: process.env.RSQL_API_TOKEN ?? "cloud-code-test-token" });
    expect((await raw.namespaces.create({ name: legacy })).ok).toBe(true);
    const app = connection("core");
    try {
      expect((await raw.ns(legacy).query.exec({ sql: "CREATE TABLE marker(value TEXT)", params: [] })).ok).toBe(true);
      expect((await raw.ns(legacy).query.exec({ sql: "INSERT INTO marker VALUES (?)", params: ["old data"] })).ok).toBe(true);
      await sql`INSERT INTO code.databases VALUES(${legacy},${url.toString().replace(/\/+$/, "")})`;
      await sql.begin(migrateCodeRsqlNamespaces);
      const adopted = await app.database(legacy);
      expect(adopted.name).toBe(legacy);
      const result = await adopted.query.run({ sql: "SELECT value FROM marker", params: [] });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.data.data).toEqual([{ value: "old data" }]);
      await adopted.remove();
    } finally {
      await raw.namespaces.delete(legacy);
    }
  });
  test("duplicate copies a database into a new object of the same app and refuses an existing target", async () => {
    const app = connection("rsql-duplicate");
    const source = await app.database(objectId);
    const copyId = `${objectId}_copy`;
    await source.create(104857600, 15000);
    try {
      expect((await source.query.exec({ sql: "CREATE TABLE t (v TEXT)", params: [] })).ok).toBe(true);
      expect((await source.query.exec({ sql: "INSERT INTO t VALUES ('kept')", params: [] })).ok).toBe(true);
      expect((await source.duplicate(copyId)).ok).toBe(true);
      await source.query.exec({ sql: "UPDATE t SET v = 'changed'", params: [] });
      const copy = await app.database(copyId);
      expect(copy.name).not.toBe(source.name);
      const read = await copy.query.run({ sql: "SELECT v FROM t", params: [] });
      expect(read.ok && read.data.data).toEqual([{ v: "kept" }]);
      expect((await source.duplicate(copyId)).ok).toBe(false);
      // Another app reaches neither the copy nor its placement.
      expect((await connection("rsql-duplicate-other").database(copyId)).name).not.toBe(copy.name);
      await copy.remove();
    } finally {
      await source.remove();
    }
  });
  test("stream import replaces only an existing object of this app and keeps its quota", async () => {
    const app = connection("rsql-import");
    const source = await app.database(`${objectId}_source`);
    const target = await app.database(`${objectId}_target`);
    const quota = 1048576;
    expect((await source.create(quota, 15000)).ok).toBe(true);
    expect((await target.create(quota, 15000)).ok).toBe(true);
    try {
      expect((await source.query.exec({ sql: "CREATE TABLE marker(value TEXT)" })).ok).toBe(true);
      expect((await source.query.exec({ sql: "INSERT INTO marker VALUES ('kept')" })).ok).toBe(true);
      const snapshot = await source.export();
      if (!snapshot.ok || !snapshot.data.body) throw new Error("No snapshot");
      expect((await target.import(snapshot.data.body)).ok).toBe(true);
      const read = await target.query.run({ sql: "SELECT value FROM marker" });
      expect(read.ok && read.data.data).toEqual([{ value: "kept" }]);
      const overview = await target.overview.get();
      expect(overview.ok && overview.data.storage.quota_bytes).toBe(quota);
      const other = await connection("rsql-import-other").database(target.name);
      let cancelled = false;
      const denied = await other.import(
        new ReadableStream({
          cancel() {
            cancelled = true;
          },
        }),
      );
      expect(denied.ok).toBe(false);
      expect(denied.status).toBe(404);
      expect(cancelled).toBe(true);
      const untouched = await target.query.run({ sql: "SELECT value FROM marker" });
      expect(untouched.ok && untouched.data.data).toEqual([{ value: "kept" }]);
    } finally {
      await source.remove();
      await target.remove();
    }
  });
  test("stream import aborts a blocked producer and quota overflow preserves the target", async () => {
    const app = connection("rsql-import-bounds");
    const id = `${objectId}_bounds`;
    const target = await app.database(id);
    expect((await target.create(1048576, 15000)).ok).toBe(true);
    try {
      expect((await target.query.exec({ sql: "CREATE TABLE marker(value TEXT)" })).ok).toBe(true);
      expect((await target.query.exec({ sql: "INSERT INTO marker VALUES ('original')" })).ok).toBe(true);
      await expect(
        target.import(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(1048577));
            },
          }),
        ),
      ).rejects.toMatchObject({ code: "rsql_limit" });
      const controller = new AbortController();
      const cancellable = await app.database(id, { signal: controller.signal });
      let cancelled = false;
      let began: () => void = () => {};
      const started = new Promise<void>((resolve) => {
        began = resolve;
      });
      const pending = cancellable.import(
        new ReadableStream(
          {
            pull() {
              began();
              return new Promise<void>(() => {});
            },
            cancel() {
              cancelled = true;
            },
          },
          { highWaterMark: 0 },
        ),
      );
      await started;
      controller.abort();
      await expect(pending).rejects.toMatchObject({ code: "rsql_unavailable" });
      expect(cancelled).toBe(true);
      const read = await target.query.run({ sql: "SELECT value FROM marker" });
      expect(read.ok && read.data.data).toEqual([{ value: "original" }]);
    } finally {
      await target.remove();
    }
  });
  test("objects lists an app's own placed objects by prefix, page by page, and forgets a removed one", async () => {
    const app = connection("rsql-objects");
    const prefix = `${objectId}:copy:`;
    const names = Array.from({ length: 5 }, (_, n) => `${prefix}${n}`);
    for (const name of names)
      await sql`INSERT INTO rsql.namespaces(app_id,object_id,namespace,server_url) VALUES('rsql-objects',${name},${`objects_${name.length}_${names.indexOf(name)}`},'http://objects.test')`;
    await sql`INSERT INTO rsql.namespaces(app_id,object_id,namespace,server_url) VALUES('rsql-objects-other',${names[0]},'objects_other','http://objects.test'),
      ('rsql-objects',${`${objectId}:copyx`},'objects_near','http://objects.test')`;
    const all: string[] = [];
    for (
      let page = await app.objects(prefix, { limit: 2 });
      page.length;
      page = await app.objects(prefix, { limit: 2, after: page.at(-1) })
    )
      all.push(...page);
    expect(all).toEqual(names);
    await sql`DELETE FROM rsql.namespaces WHERE app_id = 'rsql-objects' AND object_id = ${names[2]}`;
    expect(await app.objects(prefix)).toEqual(names.filter((_, n) => n !== 2));
    await sql`DELETE FROM rsql.namespaces WHERE app_id IN ('rsql-objects', 'rsql-objects-other')`;
  });
  test("objects reads only its prefix's range of the index, also under a database collation other than C", async () => {
    const [db] = await sql<{ collation: string }[]>`SELECT datcollate AS collation FROM pg_database WHERE datname = current_database()`;
    // The guard means something only where ids do not already compare as bytes; Cloud's test servers use en_US.utf8.
    expect(db?.collation).not.toBe("C");
    await sql`INSERT INTO rsql.namespaces(app_id,object_id,namespace,server_url)
      SELECT 'rsql-plan', 'base_' || lpad(n::text, 6, '0') || ':backup:v1', 'plan_' || n, 'http://plan.test' FROM generate_series(1, 20000) n`;
    await sql`ANALYZE rsql.namespaces`;
    try {
      for (const prefix of ["base_010000:", "nothing_here:"]) {
        const plan = (await sql<{ "QUERY PLAN": string }[]>`EXPLAIN ${placedObjectsQuery("rsql-plan", prefix, "", 100)}`)
          .map((row) => row["QUERY PLAN"])
          .join("\n");
        expect(plan).not.toContain("Seq Scan");
        expect(plan).toContain("namespaces_app_object_c");
        expect(plan).toMatch(/Index Cond: .*object_id/);
      }
      expect(await connection("rsql-plan").objects("base_010000:")).toEqual(["base_010000:backup:v1"]);
      expect(await connection("rsql-plan").objects("nothing_here:")).toEqual([]);
    } finally {
      await sql`DELETE FROM rsql.namespaces WHERE app_id = 'rsql-plan'`;
    }
  });
  test("a reused handle observes setting invalidation and remove clears cached placement", async () => {
    const app = connection("rsql-invalidation");
    const original = await app.snapshot();
    const database = await app.database(objectId);
    await database.create(104857600, 15000);
    await database.remove();
    await writeKey("rsql.url", "http://changed.test");
    const changed = await app.snapshot();
    expect(changed.serverUrl).toBe("http://changed.test");
    expect(changed).not.toBe(original);
    expect((await app.database(objectId)).name).toBe(database.name);
  });
});
