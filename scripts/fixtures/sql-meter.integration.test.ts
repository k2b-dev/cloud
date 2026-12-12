import { afterAll, beforeAll, expect } from "bun:test";
import type { SQL } from "bun";
// A live binding: the meter rebinds this handle through itself and back.
import { closePlatformClients, createSql, sql } from "../../packages/cloud/src/runtime/clients";
import { logger } from "../../packages/cloud/src/services/logging";
import { testFor, testInfra, useMigratedDatabase } from "../../scripts/fixtures/test-infra";
import { meterSql } from "./sql-meter";

let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
beforeAll(async () => {
  if (testInfra.database) database = await useMigratedDatabase("sql_meter");
});
afterAll(async () => {
  if (!database) return;
  await closePlatformClients();
  await database.drop();
});

testFor("database")("drains earlier error logs before a window but counts logs produced by the measured path", async () => {
  const source = `sql-meter-${crypto.randomUUID()}`;
  const meter = await meterSql();
  try {
    // The error is observed synchronously, but its SQL insert is fire-and-forget.
    // Do not yield between the previous operation's log and the next window.
    logger(source).error("Previous operation failed", { code: "MalformedSharedTextEventError" });
    const statements = await meter.during(async () => {
      await sql`SELECT 1 AS measured_path`;
    });
    expect(statements).toEqual(["SELECT 1 AS measured_path"]);
    expect(await sql`SELECT 1 FROM logging.entries WHERE source=${source} AND message='Previous operation failed'`).toHaveLength(1);

    const logged = await meter.during(async () => {
      logger(source).error("Measured operation failed");
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toStartWith("INSERT INTO logging.entries");
    expect(await sql`SELECT 1 FROM logging.entries WHERE source=${source} AND message='Measured operation failed'`).toHaveLength(1);
  } finally {
    await meter.close();
    await sql`DELETE FROM logging.entries WHERE source=${source}`;
  }
});

testFor("database")("a failed measured operation drains its error log before the next window", async () => {
  const source = `sql-meter-${crypto.randomUUID()}`;
  const meter = await meterSql();
  const failure = new Error("Measured operation failed");
  try {
    let caught: unknown;
    try {
      await meter.during(async () => {
        logger(source).error(failure.message);
        throw failure;
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(failure);
    expect(await meter.during(async () => {})).toEqual([]);
    expect(await sql`SELECT 1 FROM logging.entries WHERE source=${source}`).toHaveLength(1);
  } finally {
    await meter.close();
    await sql`DELETE FROM logging.entries WHERE source=${source}`;
  }
});

testFor("database")("records each statement of the platform handle, transactions included, and nothing outside the window", async () => {
  const meter = await meterSql();
  try {
    await sql`SELECT 1`;
    const statements = await meter.during(async () => {
      await sql`SELECT ${1}::int AS one`;
      await sql`SELECT ${2}::int AS two`;
      await sql.begin(async (tx) => {
        await tx`SELECT 3`;
      });
    });
    expect(statements.map((statement) => statement.split(" ")[0]?.toUpperCase())).toEqual([
      "SELECT",
      "SELECT",
      "BEGIN",
      "SELECT",
      "COMMIT",
    ]);
    expect(statements[0]).toContain("AS one");
    expect(statements[1]).toContain("AS two");
    expect(await meter.during(async () => {})).toEqual([]);
  } finally {
    await meter.close();
  }
  // Closed: the platform handle reaches the database directly again.
  expect(await sql`SELECT 1 AS direct`).toHaveLength(1);
});

// #4494: a later meter or query must never reach a proxy port that has closed.
testFor("database")("opens and closes any number of meters in one process, and every handle queries after each", async () => {
  let lazy: SQL | undefined;
  try {
    for (let round = 0; round < 4; round++) {
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => {
          // A domain module's lazy pool, created while the meter is open.
          lazy ??= createSql({ max: 2 });
          await lazy`SELECT ${round}::int AS lazy`;
          await sql`SELECT ${round}::int AS platform`;
        });
        expect(statements).toHaveLength(2);
      } finally {
        await meter.close();
      }
      expect(await sql<{ direct: number }[]>`SELECT ${round}::int AS direct`).toEqual([{ direct: round }]);
      // Two at once: the pool opens a new connection, not only its idle one.
      expect(await Promise.all([lazy!`SELECT 1 AS one`, lazy!`SELECT 2 AS two`])).toEqual([[{ one: 1 }], [{ two: 2 }]]);
    }
  } finally {
    await lazy?.close();
  }
});

testFor("database")("overlapping meters closed out of order leave the handle on the database", async () => {
  const first = await meterSql();
  const second = await meterSql();
  // A test that timed out closes its meter after the next test opened one.
  await first.close();
  expect(await second.during(() => sql`SELECT 1`)).toHaveLength(1);
  await second.close();
  await second.close();
  expect(await sql<{ direct: number }[]>`SELECT 1 AS direct`).toEqual([{ direct: 1 }]);
  const third = await meterSql();
  try {
    expect(await third.during(() => sql`SELECT 1`)).toHaveLength(1);
  } finally {
    await third.close();
  }
  expect(await sql<{ direct: number }[]>`SELECT 1 AS direct`).toEqual([{ direct: 1 }]);
});
