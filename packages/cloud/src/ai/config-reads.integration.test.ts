import { beforeAll, expect, test } from "bun:test";
import { Hono } from "hono";
import { meterSql, type SqlMeter } from "../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { aiConfigRequestScope } from "./config-reads";
import { listAiCredentialProviderIds } from "./credentials";
import { aiModelCatalog } from "./model-catalog";
import { inferenceProvider } from "./quota-provider";
import { aiQuotas } from "./quotas";
import { readAiSettingsState } from "./settings";

// What one request costs in reads of the AI configuration: a page asks for the model settings, the providers and the
// quota rules from several of its parts, and each table is read once for all of them.
const TABLES = ["ai.providers", "ai.models", "ai.model_variants", "ai.model_assignments", "ai.provider_credentials", "ai.cost_config"];

const app = new Hono().use("*", aiConfigRequestScope).all("/ai", async (c) => {
  // The parts of one page, each asking on its own, partly at the same time.
  await Promise.all([readAiSettingsState(), readAiSettingsState(), aiModelCatalog.providers(), aiQuotas.config()]);
  await readAiSettingsState();
  await Promise.all([aiQuotas.config(), listAiCredentialProviderIds(), aiModelCatalog.providers(undefined, false)]);
  return c.body(null, 204);
});
// The same GET, also reading inside a transaction and by id: those never come from the memo.
app.get("/bypass", async (c) => {
  await aiModelCatalog.providers();
  await sql.begin(async (tx) => {
    await aiModelCatalog.providers(tx);
    await aiQuotas.config(tx);
  });
  await aiQuotas.config();
  await aiModelCatalog.provider("no-such-provider").catch(() => null);
  return c.body(null, 204);
});

const readsPerTable = (statements: string[]) =>
  Object.fromEntries(
    TABLES.map((table) => [
      table,
      statements.filter((statement) => new RegExp(`FROM ${table.replace(".", "\\.")}\\b`).test(statement)).length,
    ]),
  );

databaseSuite()("the AI configuration in one request", () => {
  let meter: SqlMeter;
  beforeAll(async () => {
    await useMigratedDatabase("ai_config_reads");
  }, 60_000);

  const measure = async (method: string, path = "/ai") => {
    meter = await meterSql();
    try {
      return readsPerTable(
        await meter.during(async () => {
          expect((await app.request(`https://cloud.example.test${path}`, { method })).status).toBe(204);
        }),
      );
    } finally {
      await meter.close();
    }
  };

  test("a GET reads each configuration table once, however many of its parts ask", async () => {
    expect(await measure("GET")).toEqual(Object.fromEntries(TABLES.map((table) => [table, 1])));
  });

  test("two requests share nothing: the second reads every table again", async () => {
    const first = await measure("GET");
    const second = await measure("GET");
    expect(second).toEqual(first);
    expect(Object.values(second).every((count) => count === 1)).toBe(true);
  });

  test("a request that writes reads the configuration every time it asks", async () => {
    const reads = await measure("POST");
    for (const table of TABLES) expect(reads[table]).toBeGreaterThan(1);
  });
  test("a transaction and a read by id read every time, also inside a GET", async () => {
    const reads = await measure("GET", "/bypass");
    // Once from the memo, once in the transaction, once by id.
    expect(reads["ai.providers"]).toBe(3);
    // Once from the memo, once in the transaction.
    expect(reads["ai.provider_credentials"]).toBe(2);
    expect(reads["ai.cost_config"]).toBe(2);
  });

  test("model resolution uses the installation unit for reads and writes, regardless of provider currency", async () => {
    const id = "example-units";
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile) VALUES(${id},'local','user') RETURNING id`;
    if (!user) throw new Error("Missing test user");
    await aiModelCatalog.createProvider({ id, type: "ollama", label: "Test", dataBoundary: "private" }, user.id);
    await aiModelCatalog.createModels(
      id,
      [
        {
          id,
          label: "Priced",
          providerModel: "example",
          contextWindow: 32768,
          maxOutputTokens: 2048,
          pricing: { inputPerMillion: 2, outputPerMillion: 8, cacheReadPerMillion: 1, cacheWritePerMillion: 4 },
        },
      ],
      user.id,
    );
    const stale = (await readAiSettingsState()).profiles.find((p) => p.id === id);
    const saved = await aiQuotas.save({ ...(await aiQuotas.config()), unit: "Credits" }, user.id);
    const profile = (await readAiSettingsState()).profiles.find((p) => p.id === id);
    if (!profile || !stale) throw new Error("Missing model");
    expect(profile.priceUnit).toBe("Credits");
    expect((await measure("GET"))["ai.cost_config"]).toBe(1);

    let requests = 0;
    const run = async (model: typeof profile) => {
      const wrapped = inferenceProvider(
        {
          name: "fixture",
          family: "openai-compatible",
          model: id,
          capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: true },
          async *stream() {
            requests++;
            yield {
              type: "usage",
              usage: { input: 100, output: 10, total: 110, cacheRead: 30, cacheWrite: 20, reportedCost: { amount: 1.75, currency: "USD" } },
            };
          },
        },
        model,
        { kind: "background", task: id },
      );
      for await (const _event of wrapped.stream({ messages: [] })) {
      }
    };
    await expect(run(stale)).rejects.toMatchObject({ name: "RequestBlockedError" });
    await run(profile);
    expect(requests).toBe(1);
    const [row] = await sql`SELECT pricing->>'currency' AS unit,cost::float8,reported_cost::float8,reported_currency
      FROM ai.inference_calls WHERE task=${id}`;
    expect(row).toEqual({ unit: "Credits", cost: 0.00029, reported_cost: 1.75, reported_currency: "USD" });
    await expect(aiQuotas.save({ ...saved, unit: "EUR" }, user.id)).rejects.toMatchObject({ code: "quota_conflict" });
  });
  test("the request's answer is frozen, so no caller changes what the next one gets", async () => {
    let frozen: boolean[] = [];
    const check = new Hono().use("*", aiConfigRequestScope).get("/", async (c) => {
      const [quotas, credentials] = await Promise.all([aiQuotas.config(), listAiCredentialProviderIds()]);
      frozen = [Object.isFrozen(quotas), Object.isFrozen(quotas.rules), Object.isFrozen(credentials)];
      return c.body(null, 204);
    });
    expect((await check.request("https://cloud.example.test/")).status).toBe(204);
    expect(frozen).toEqual([true, true, true]);
  });
});
