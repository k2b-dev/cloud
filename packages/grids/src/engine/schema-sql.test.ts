import { expect, test } from "bun:test";
import {
  checkSchemaStatements,
  checkSchemaTransaction,
  SQL_REQUEST_BYTES,
  SQL_STATEMENT_BYTES,
  schemaBatches,
  schemaRequestBytes,
} from "./schema-sql";
import type { Statement } from "./store";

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
