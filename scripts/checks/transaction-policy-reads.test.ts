import { expect, test } from "bun:test";
import { checkTransactionPolicyReads } from "./transaction-policy-reads";

const imports = `import { sharedWorkstationIdleSeconds as idle } from "./session/shared-workstation";
import { sql as pool } from "./runtime/clients";
import { withBoundedTransaction as bounded, withBoundedTransactionLease as lease } from "./runtime/bounded-transaction";`;
const check = (body: string) => checkTransactionPolicyReads("service.ts", `${imports}\n${body}`);

test("detects cold-cache pool reads in Bun and bounded callbacks and explicit transaction helpers", () => {
  expect(check("sql.begin(async (connection) => idle());")).toHaveLength(1);
  expect(check("bounded(db, options, async (connection) => idle());")).toHaveLength(1);
  expect(check("lease(db, signal, async (connection) => idle(), beforeQuery, options);")).toHaveLength(1);
  expect(check("const run = async (tx: SQL) => idle(); db.begin(run);")).toHaveLength(1);
  expect(check("function read(tx: TransactionSQL) { return idle(); }")).toHaveLength(1);
  expect(check("function checkIdle(row: Row, sid: string, query: typeof sql) { return idle(); }")).toHaveLength(1);
});

test("rejects explicit global-pool and undefined sources inside a transaction", () => {
  expect(check("sql.begin(async (tx) => idle(pool));")).toHaveLength(1);
  expect(check("sql.begin(async (tx) => idle({ cacheMissDb: pool }));")).toHaveLength(1);
  expect(check("sql.begin(async (tx) => idle(undefined));")).toHaveLength(1);
});

test("accepts cached or locked transaction reads, preflight reads, fragments and deferred closures", () => {
  expect(check("sql.begin(async (tx) => idle({ cacheMissDb: tx }));")).toEqual([]);
  expect(check("const read = async (tx: SQL) => idle(tx);")).toEqual([]);
  expect(check("const read = async (tx: SQL) => idle({ cacheMissDb: tx });")).toEqual([]);
  expect(check("const before = await idle(); sql.begin(async (tx) => tx`SELECT ${before}`);")).toEqual([]);
  expect(check("sql.begin(async (tx) => () => idle());")).toEqual([]);
  expect(check("const read = async (tx?: SQL) => idle();")).toEqual([]);
});

test("checks only the imported known policy reader", () => {
  expect(checkTransactionPolicyReads("service.ts", "sql.begin(async (tx) => sharedWorkstationIdleSeconds());")).toEqual([]);
  expect(
    checkTransactionPolicyReads("service.ts", 'import * as settings from "./settings"; sql.begin(async (tx) => settings.get("key"));'),
  ).toEqual([]);
});
