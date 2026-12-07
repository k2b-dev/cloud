import { beforeAll, expect, test } from "bun:test";
import type { SQL } from "bun";
import { initializeTestPlatform, suiteFor } from "../../../../scripts/fixtures/test-infra";
import { type BoundedTransactionErrors, withBoundedTransaction } from "./bounded-transaction";
import { createSql } from "./clients";

class Ended extends Error {}
const errors: BoundedTransactionErrors = {
  unavailable: () => new Ended("unavailable"),
  expired: () => new Ended("expired"),
  forbidden: () => new Ended("forbidden"),
};
const BUDGET_MS = 1_000;
const key = `bounded-transaction-${crypto.randomUUID()}`;

/** Another session that holds one advisory lock until `release` runs. */
const holdLock = async (db: SQL, lock: number) => {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = () => {};
  const holding = new Promise<void>((resolve) => {
    held = resolve;
  });
  const done = db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${key}, ${lock}))`;
    held();
    await released;
  });
  await holding;
  return { release, done };
};

suiteFor("database")("bounded transaction", () => {
  beforeAll(async () => {
    await initializeTestPlatform("bounded-transaction-test");
  });

  test("ends within its budget while waiting for a pool connection and across several lock waits", async () => {
    const pool = createSql({ max: 1 });
    const first = createSql({ max: 1 });
    const second = createSql({ max: 1 });
    try {
      // The only pool connection is taken: the reservation itself ends with the budget, with the signal's reason.
      const lease = await pool.reserve();
      let started = performance.now();
      try {
        await expect(withBoundedTransaction(pool, { budgetMs: BUDGET_MS, errors }, async () => 1)).rejects.toMatchObject({
          name: "TimeoutError",
        });
        expect(performance.now() - started).toBeLessThan(BUDGET_MS + 500);
      } finally {
        lease.release();
      }

      // One lock is held for most of the budget, the next one throughout: the second wait gets only what is left.
      const a = await holdLock(first, 1);
      const b = await holdLock(second, 2);
      const early = setTimeout(a.release, BUDGET_MS * 0.6);
      // if the bound ever goes missing, the holders still let go and the test fails instead of hanging
      const watchdog = setTimeout(b.release, BUDGET_MS * 5);
      started = performance.now();
      try {
        await expect(
          withBoundedTransaction(pool, { budgetMs: BUDGET_MS, errors }, async (tx) => {
            await tx`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 1))`;
            await tx`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 2))`;
            return 1;
          }),
        ).rejects.toThrow("unavailable");
        expect(performance.now() - started).toBeLessThan(BUDGET_MS + 500);
      } finally {
        clearTimeout(early);
        clearTimeout(watchdog);
        a.release();
        b.release();
        await Promise.all([a.done, b.done]);
      }

      // The pool hands out a usable connection afterwards, outside any ended transaction.
      expect(
        await withBoundedTransaction(pool, { budgetMs: BUDGET_MS, errors }, async (tx) => {
          const [row] = await tx<{ open: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 1)) AS open`;
          return row?.open;
        }),
      ).toBe(true);
    } finally {
      await Promise.all([pool.close(), first.close(), second.close()]);
    }
  }, 30_000);
});
