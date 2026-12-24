import { GridsDbError, type Statement } from "./store";

/** Fixed rsql SQL API limits, including its JSON request envelope (RSQL 1.3.0). */
export const SQL_STATEMENT_BYTES = 64 * 1024;
export const SQL_REQUEST_BYTES = 1024 * 1024;
export const SQL_TRANSACTION_STATEMENTS = 100;
const SQL_PARAMETERS = 1000;

/** The actual actor/schema envelope, shared by writes and their preflight reservations. */
export function writeEnvelope(version: number, actor: string, now: string, statements: Statement[]): Statement[] {
  return [
    {
      sql: "INSERT INTO grids_meta (key, value) VALUES ('expect', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      params: [String(version)],
    },
    { sql: "UPDATE grids_context SET actor = ?, now = ? WHERE id = 1", params: [actor, now] },
    ...statements,
    { sql: "UPDATE grids_context SET actor = NULL, now = NULL WHERE id = 1" },
    { sql: "DELETE FROM grids_meta WHERE key = 'expect'" },
  ];
}
export const WRITE_CONTEXT_STATEMENTS = writeEnvelope(0, "", "", []).length;

/** Associative schema-sized expressions must not grow SQLite's expression depth linearly. */
function balanced(terms: readonly string[], operator: "AND" | "OR" | "+"): string {
  if (!terms.length) return operator === "AND" ? "1" : "0";
  if (terms.length === 1) return `(${terms[0]})`;
  const middle = Math.floor(terms.length / 2);
  return `(${balanced(terms.slice(0, middle), operator)} ${operator} ${balanced(terms.slice(middle), operator)})`;
}
export const either = (terms: readonly string[]): string => balanced(terms, "OR");
export const allSql = (terms: readonly string[]): string => balanced(terms, "AND");
export const sumSql = (terms: readonly string[]): string => balanced(terms, "+");

// The server re-encodes JSON with Go's HTML escaping before checking the request budget.
export const schemaRequestBytes = (statements: Statement[]) =>
  Buffer.byteLength(
    JSON.stringify({ statements }).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`),
  );

/** Refuse generated SQL before sending it to storage. Stored-schema parsing has no SQL budget check. */
export function checkSchemaStatements(statements: Statement[]): void {
  for (const statement of statements) {
    if (Buffer.byteLength(statement.sql) > SQL_STATEMENT_BYTES) {
      const object = /CREATE (?:TRIGGER|TABLE|INDEX) "([^"]+)"/.exec(statement.sql)?.[1];
      throw new GridsDbError(
        `The schema generates more than ${SQL_STATEMENT_BYTES} bytes of SQL${object ? ` for ${object}` : ""}; simplify its fields, formulas or rules.`,
        "schema",
      );
    }
    if ((statement.params?.length ?? 0) > SQL_PARAMETERS || schemaRequestBytes([statement]) > SQL_REQUEST_BYTES)
      throw new GridsDbError("The schema is too large for one storage request; simplify its fields, formulas or rules.", "schema");
  }
}

/** Published schema changes remain one atomic transaction. */
export function checkSchemaTransaction(statements: Statement[]): void {
  checkSchemaStatements(statements);
  if (statements.length > SQL_TRANSACTION_STATEMENTS || schemaRequestBytes(statements) > SQL_REQUEST_BYTES)
    throw new GridsDbError("Too many schema changes for one storage request; save them in parts.", "schema");
}

/** Only unpublished objects may be prepared in multiple transactions. The final schema marker stays last. */
export function schemaBatches(statements: Statement[]): Statement[][] {
  checkSchemaStatements(statements);
  const batches: Statement[][] = [];
  let batch: Statement[] = [];
  let bytes = schemaRequestBytes([]);
  for (const statement of statements) {
    const entryBytes = schemaRequestBytes([statement]) - schemaRequestBytes([]);
    if (batch.length && (batch.length === SQL_TRANSACTION_STATEMENTS || bytes + 1 + entryBytes > SQL_REQUEST_BYTES)) {
      batches.push(batch);
      batch = [];
      bytes = schemaRequestBytes([]);
    }
    bytes += (batch.length ? 1 : 0) + entryBytes;
    batch.push(statement);
  }
  if (batch.length) batches.push(batch);
  return batches;
}
