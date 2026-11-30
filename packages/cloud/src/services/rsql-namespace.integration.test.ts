import { afterAll, beforeAll, expect, test } from "bun:test";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { migrateRsqlSchema } from "./rsql-migration";
import { forgetRsqlNamespace, resolveRsqlNamespace } from "./rsql-namespace";

databaseSuite()("RSQL placement cache", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  beforeAll(async () => {
    database = await useFreshDatabase("rsql_cache");
    await sql.begin(migrateRsqlSchema);
  });
  afterAll(async () => {
    forgetRsqlNamespace("cache-move", "object");
    for (let n = 0; n <= 256; n++) forgetRsqlNamespace("cache-lru", String(n));
    await database?.drop();
  });

  test("a different requested server refreshes a stale process placement once", async () => {
    await sql`INSERT INTO rsql.namespaces VALUES('cache-move','object','old_namespace','http://old.test')`;
    expect(await resolveRsqlNamespace("cache-move", "object", "http://old.test")).toBe("old_namespace");
    await sql`UPDATE rsql.namespaces SET namespace='new_namespace',server_url='http://new.test' WHERE app_id='cache-move'`;
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        expect(await resolveRsqlNamespace("cache-move", "object", "http://new.test")).toBe("new_namespace");
        expect(await resolveRsqlNamespace("cache-move", "object", "http://new.test")).toBe("new_namespace");
      });
      expect(statements).toHaveLength(1);
      expect(statements[0]).toStartWith("SELECT namespace,server_url");
    } finally {
      await meter.close();
    }
  });

  test("the 256-entry process cache evicts the least recently used placement", async () => {
    await sql`INSERT INTO rsql.namespaces(app_id,object_id,namespace,server_url)
      SELECT 'cache-lru',n::text,'lru_' || n,'http://cache.test' FROM generate_series(0,256) AS n`;
    for (let n = 0; n < 256; n++) await resolveRsqlNamespace("cache-lru", String(n), "http://cache.test");
    await resolveRsqlNamespace("cache-lru", "0", "http://cache.test");
    await resolveRsqlNamespace("cache-lru", "256", "http://cache.test");
    const meter = await meterSql();
    try {
      expect(
        await meter.during(async () => {
          expect(await resolveRsqlNamespace("cache-lru", "0", "http://cache.test")).toBe("lru_0");
        }),
      ).toEqual([]);
      const statements = await meter.during(async () => {
        expect(await resolveRsqlNamespace("cache-lru", "1", "http://cache.test")).toBe("lru_1");
      });
      expect(statements).toHaveLength(1);
      expect(statements[0]).toStartWith("SELECT namespace,server_url");
    } finally {
      await meter.close();
    }
  });
});
