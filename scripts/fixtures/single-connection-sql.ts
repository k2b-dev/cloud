import { bindPlatformClients, createSql, redis } from "../../packages/cloud/src/runtime/clients";
import { meterSql } from "./sql-meter";

/** Give the platform one connection while `work` runs. PostgreSQL's own statistics of that connection then hold everything it did. */
export const withSingleConnectionSql = async <T>(work: (pool: ReturnType<typeof createSql>) => Promise<T>): Promise<T> => {
  const pool = createSql({ max: 1 });
  const restore = bindPlatformClients({ sql: pool, redis });
  try {
    return await work(pool);
  } finally {
    restore();
    await pool.close();
  }
};

/** Meter a real single-connection pool. Services must resolve the platform client at call time, as with meterSql(). */
export const measureSingleConnectionSql = async (work: () => Promise<unknown>): Promise<string[]> => {
  const meter = await meterSql();
  try {
    return await withSingleConnectionSql(async (pool) => {
      // A nested global-pool read must fail the test instead of leaving a transaction waiting forever.
      const watchdog = setTimeout(() => void pool.close({ timeout: 0 }), 2_000);
      try {
        return await meter.during(work);
      } finally {
        clearTimeout(watchdog);
      }
    });
  } finally {
    await meter.close();
  }
};
