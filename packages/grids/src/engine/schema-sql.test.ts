import { expect, test } from "bun:test";
import { STORED_TABLE_FIELDS_MAX } from "./schema";
import {
  allSql,
  checkSchemaStatements,
  checkSchemaTransaction,
  either,
  SQL_REQUEST_BYTES,
  SQL_STATEMENT_BYTES,
  schemaBatches,
  schemaRequestBytes,
  sumSql,
} from "./schema-sql";
import type { Statement } from "./store";

/** Read the generated operators with SQLite's left associativity, including unparenthesized regressions. */
const expressionHeight = (sql: string): number => {
  const tokens = sql.match(/\(|\)|\+|AND|OR|v\d+/g) ?? [];
  let at = 0;
  const operand = (): number => {
    if (tokens[at] !== "(") {
      if (!/^v\d+$/.test(tokens[at++] ?? "")) throw new Error("Expected generated term");
      return 1;
    }
    at++;
    const height = sequence();
    if (tokens[at++] !== ")") throw new Error("Unclosed expression");
    return height;
  };
  const sequence = (): number => {
    let height = operand();
    while (at < tokens.length && tokens[at] !== ")") {
      if (!["AND", "OR", "+"].includes(tokens[at++]!)) throw new Error("Expected generated operator");
      height = 1 + Math.max(height, operand());
    }
    return height;
  };
  return sequence();
};

test("schema-sized AND, OR and sum expressions have logarithmic height at the widest stored table", () => {
  const terms = Array.from({ length: STORED_TABLE_FIELDS_MAX }, (_, i) => `v${i}`);
  expect(expressionHeight(terms.join(" + "))).toBe(terms.length); // the former left-associated shape
  for (const compile of [allSql, either, sumSql]) {
    const sql = compile(terms);
    expect(expressionHeight(sql)).toBeLessThanOrEqual(1 + Math.ceil(Math.log2(terms.length)));
    expect(Array.from(sql.match(/v\d+/g) ?? [])).toEqual(terms);
    expect(compile([])).toBe(compile === allSql ? "1" : "0");
  }
});

test("schema SQL measures UTF-8 bytes and admits exactly the store's 64 KiB text limit", () => {
  expect(() => checkSchemaStatements([{ sql: "a".repeat(SQL_STATEMENT_BYTES) }])).not.toThrow();
  expect(() => checkSchemaStatements([{ sql: "é".repeat(SQL_STATEMENT_BYTES / 2 + 1) }])).toThrow(
    expect.objectContaining({ code: "schema" }),
  );
  expect(() => checkSchemaStatements([{ sql: "SELECT ?", params: Array(1001).fill(0) }])).toThrow(
    expect.objectContaining({ code: "schema" }),
  );
});

test("schema requests count Go's JSON escaping and envelope at the 1 MiB boundary", () => {
  const statement: Statement = { sql: "SELECT ?", params: ['<>&\u2028\u2029é"\n'] };
  expect(schemaRequestBytes([statement])).toBe(
    Buffer.byteLength('{"statements":[{"sql":"SELECT ?","params":["\\u003c\\u003e\\u0026\\u2028\\u2029é\\\"\\n"]}]}'),
  );
  const overhead = schemaRequestBytes([{ sql: "SELECT ?", params: [""] }]);
  const exact: Statement = { sql: "SELECT ?", params: ["a".repeat(SQL_REQUEST_BYTES - overhead)] };
  expect(() => checkSchemaTransaction([exact])).not.toThrow();
  expect(() => schemaBatches([exact, { sql: "SELECT 1" }])).not.toThrow();
  expect(schemaBatches([exact, { sql: "SELECT 1" }])).toHaveLength(2);
  expect(() => checkSchemaTransaction([exact, { sql: "SELECT 1" }])).toThrow(expect.objectContaining({ code: "schema" }));
  expect(() => schemaBatches([{ ...exact, params: [`${exact.params![0]}x`] }])).toThrow(expect.objectContaining({ code: "schema" }));
});

test("private preparation bounds bytes and statements without reordering or splitting an atomic change", () => {
  const statements: Statement[] = Array.from({ length: 101 }, (_, i) => ({ sql: "SELECT ?", params: [i] }));
  const batches = schemaBatches(statements);
  expect(batches.map((batch) => batch.length)).toEqual([100, 1]);
  expect(batches.flat()).toEqual(statements);
  expect(() => checkSchemaTransaction(statements)).toThrow(expect.objectContaining({ code: "schema" }));
});
