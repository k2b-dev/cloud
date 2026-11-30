import { afterAll, beforeAll, expect, test } from "bun:test";
import { requireInfraUrl, suiteFor, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { bindProcessApplicationId, clearProcessApplicationId } from "../_internal/process-identity";
import { sql } from "../runtime/clients";
import { createRsqlConnection } from "./rsql";
import { migrateRsqlSchema } from "./rsql-migration";

suiteFor("database", "rsql")("application RSQL namespaces", () => {
  let disposable: Awaited<ReturnType<typeof useFreshDatabase>>;
  const budgets = { statementMs: 15000, resultBytes: 262144, exportMs: 120000 };
  const objectId = `base_${crypto.randomUUID()}_test`;
  const connection = (app: string) => {
    clearProcessApplicationId();
    bindProcessApplicationId(app);
    const url = new URL(requireInfraUrl("rsql"));
    return createRsqlConnection(
      {
        url: url.toString().replace(/\/+$/, ""),
        token: process.env.RSQL_API_TOKEN ?? "cloud-code-test-token",
        allowedTargets: [url.hostname],
      },
      budgets,
    );
  };
  beforeAll(async () => {
    disposable = await useFreshDatabase("platform_rsql");
    await sql.begin(migrateRsqlSchema);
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
      const changed = createRsqlConnection({ url: "http://changed.test", token: "fixture", allowedTargets: [] }, budgets);
      await expect(changed.database(objectId)).rejects.toMatchObject({ code: "rsql_unavailable" });
    } finally {
      await a.remove();
      await b.remove();
    }
  });
});
