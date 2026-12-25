import { afterAll, beforeAll, expect } from "bun:test";
import { closePlatformClients, sql } from "../../packages/cloud/src/runtime/clients";
import { flushLogWrites, logger } from "../../packages/cloud/src/services/logging";
import { testFor, testInfra, useMigratedDatabase } from "../../scripts/fixtures/test-infra";
import { asAnotherRequest, bindTransactionPoolGuard, expectNoSecondPoolConnection } from "./transaction-pool-guard";

let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
let restore: (() => void) | undefined;
beforeAll(async () => {
  if (!testInfra.database) return;
  database = await useMigratedDatabase("transaction_pool_guard");
  restore = bindTransactionPoolGuard();
});
afterAll(async () => {
  if (!database) return;
  restore?.();
  await closePlatformClients();
  await database.drop();
});

const second = async (db: typeof sql = sql) => (await db<{ value: number }[]>`SELECT 1 AS value`)[0]?.value;

testFor("database")("refuses every way to take a second connection inside a transaction", async () => {
  const nested: Record<string, () => Promise<unknown>> = {
    "helper with a default client": () => second(),
    unsafe: async () => await sql.unsafe("SELECT 1"),
    begin: () => sql.begin(async (tx) => await tx`SELECT 1`),
    reserve: () => sql.reserve(),
    "work that nobody waits for": async () => {
      let refused: unknown;
      void second().catch((error: unknown) => {
        refused = error;
      });
      await Bun.sleep(0);
      if (refused) throw refused;
    },
  };
  for (const [name, work] of Object.entries(nested)) {
    const outcome = await sql
      .begin(async (tx) => {
        await tx`SELECT 1`;
        await work();
        return `${name} went through`;
      })
      .catch((error: Error) => error.message);
    expect(outcome).toStartWith("TRANSACTION_POOL_GUARD");
    expect(expectNoSecondPoolConnection).toThrow("TRANSACTION_POOL_GUARD");
  }
  expect(expectNoSecondPoolConnection).not.toThrow();
});

testFor("database")("remembers a refusal that the code under test caught", async () => {
  await sql.begin(async () => await second().catch(() => undefined));
  expect(expectNoSecondPoolConnection).toThrow("TRANSACTION_POOL_GUARD");
});

testFor("database")("lets everything else through", async () => {
  const source = `transaction-pool-guard-${crypto.randomUUID()}`;
  const value = await sql.begin(async (tx) => {
    // A fragment of the global client is part of the transaction's own query.
    const [row] = await tx<{ value: number }[]>`SELECT ${sql`40 + 2`}::int AS value`;
    expect(await second(tx)).toBe(1);
    expect(await asAnotherRequest(() => second())).toBe(1);
    logger(source).info("Logged beside the transaction");
    return row?.value;
  });
  expect(value).toBe(42);
  expect(await second()).toBe(1);
  await flushLogWrites();
  expect(await sql`SELECT 1 FROM logging.entries WHERE source = ${source}`).toHaveLength(1);
  expect(expectNoSecondPoolConnection).not.toThrow();
});
