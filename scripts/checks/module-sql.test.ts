import { expect, test } from "bun:test";
import { checkSource } from "./module-sql";

test.each([
  "const lease = sql`clock_timestamp()`;",
  "export const columns = sql`id, state`;",
  "const parts = { lease: sql<{ id: string }[]>`SELECT 1` };",
  "export const store = { columns: [sql`id`] };",
])("finds a fragment built when the module loads: %s", (source) => {
  const found = checkSource("store.ts", source);
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ file: "store.ts", line: 1 });
});

test.each([
  "const lease = () => sql`clock_timestamp()`;",
  "function columns() { return sql`id, state`; }",
  "export const store = { renew: async () => sql`UPDATE t SET x = 1` };",
  "class Store { read() { return sql`SELECT 1`; } }",
  "const other = tx`SELECT 1`;",
  "const text = `SELECT 1`;",
  "const [row] = await sql`SELECT 1`;",
])("leaves a fragment built when it runs: %s", (source) => {
  expect(checkSource("store.ts", source)).toEqual([]);
});
