import type { SqlLimits, SqlResult } from "./sql-client";

export const SQL_TEST_NOW = Date.parse("2026-10-20T14:32:00Z");
export const SQL_TEST_RUN_ID = "00000000-0000-4000-8000-000000000001";
export const sqlTestLimits: SqlLimits = {
  profile: "normal",
  memoryBytes: 2_000_000_000,
  timeSeconds: 10,
  maxRows: 10_000,
  maxResultBytes: 4 * 1024 ** 2,
  queriesUsed: 12,
  queriesPerHour: 600,
  resetAt: "2026-10-20T15:00:00Z",
  baseSlots: 1,
  cloudSlots: 3,
  maxWaiting: 20,
  waitMs: 5000,
};
export const sqlTestResult: SqlResult = {
  runId: SQL_TEST_RUN_ID,
  columns: [{ name: "value", type: "UInt64" }],
  rows: [[1]],
  rowCount: 1,
  truncated: false,
  stats: { elapsedMs: 38, readRows: 1, readBytes: 100 },
  limits: sqlTestLimits,
};
