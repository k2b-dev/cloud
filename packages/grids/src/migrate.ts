import { sql as defaultSql } from "@k2b/cloud";
import type { SQL } from "bun";
import { defineRetentionSchema } from "./v2/retention-schema";
import { defineV2Schema } from "./v2/schema-sql";
import { defineSqlConsoleSchema } from "./v2/sql-schema";
import { defineTransferSchema } from "./v2/transfer-schema";

// The Grids schema plus explicit, one-way upgrades from the preceding schema. IF NOT EXISTS does not reconcile existing
// columns or constraints, so schema changes need idempotent steps here, not just edited CREATEs. The old Grids' tables
// stay as they are; a later release removes them.
export const migrate = async (sql: SQL = defaultSql): Promise<void> => {
  const connection = await sql.reserve();
  let transactionStarted = false;
  try {
    await connection`BEGIN`.simple();
    transactionStarted = true;
    // The guard is transaction-scoped so that it also holds behind a
    // transaction pooler; the whole migration runs in this one transaction.
    await connection`SELECT pg_advisory_xact_lock(hashtextextended('grids:migrate', 0))`;
    await connection`CREATE SCHEMA IF NOT EXISTS grids`.simple();
    await defineV2Schema(connection);
    await defineRetentionSchema(connection);
    await defineTransferSchema(connection);
    await defineSqlConsoleSchema(connection);
    await connection`COMMIT`.simple();
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) await connection`ROLLBACK`.simple().catch(() => undefined);
    throw error;
  } finally {
    connection.release();
  }
};
