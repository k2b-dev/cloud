import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { GridsBase, importBase } from "./base";
import { anna, frozenClock } from "./engine.test-fixture";
import { FILE_COLLECTION_FIELDS_MAX, FILE_REFERENCE_GROUP, fileCollectionPlan } from "./files";
import { MemoryHost } from "./memory-store";
import type { BaseSchema, Table } from "./model";
import { checkSchemaGrowth, STORED_TABLE_FIELDS_MAX, TABLE_FIELDS_MAX } from "./schema";
import { planSchemaChange } from "./schema-change";
import { checkSchemaStatements, SQL_TRANSACTION_STATEMENTS, WRITE_CONTEXT_STATEMENTS } from "./schema-sql";

const table = (width: number, name = "document"): Table => ({
  name,
  label: name,
  rules: {},
  fields: Array.from({ length: width }, (_, i) => ({ name: `scan_${i}`, type: "file" })),
});
const input = { after: "", limit: 1000, cutoff: "2026-12-01T00:00:00.000Z", maxBytes: 64 * 1024 * 1024 };

/** Conservative source counts, not SQLite's expanded CTE nesting metric. Ignore literals and identifiers. */
const queries = (sql: string) => {
  const source = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g, " ");
  return {
    selects: [...source.matchAll(/\bSELECT\b/gi)].length,
    compounds: [...source.matchAll(/\b(?:UNION|INTERSECT|EXCEPT)\b/gi)].length,
  };
};

test("file collection bounds each statement's subqueries and compounds at maximum stored width", () => {
  for (const width of [0, TABLE_FIELDS_MAX, STORED_TABLE_FIELDS_MAX]) {
    const plan = fileCollectionPlan([table(width)], input);
    expect(plan).toHaveLength(5 + Math.ceil(width / FILE_REFERENCE_GROUP));
    expect(() => checkSchemaStatements(plan)).not.toThrow();
    for (const statement of plan) {
      expect(queries(statement.sql).selects).toBeLessThanOrEqual(FILE_REFERENCE_GROUP + 1);
      expect(queries(statement.sql).compounds).toBe(0);
    }
    expect(plan.length + WRITE_CONTEXT_STATEMENTS).toBeLessThanOrEqual(SQL_TRANSACTION_STATEMENTS);
  }
});

const schemaWithFiles = (count: number, longNames = false): BaseSchema => ({
  version: 1,
  tables: Array.from({ length: Math.ceil(count / TABLE_FIELDS_MAX) }, (_, i) => ({
    ...table(Math.min(TABLE_FIELDS_MAX, count - i * TABLE_FIELDS_MAX), `t${i}`),
    fields: Array.from({ length: Math.min(TABLE_FIELDS_MAX, count - i * TABLE_FIELDS_MAX) }, (_, j) => ({
      name: longNames ? `f${j}`.padEnd(63, "x") : `f${j}`,
      type: "file" as const,
    })),
  })),
});

test("schema file-field capacity comes from collection's actual fixed plan, envelope and groups", async () => {
  const maximum = schemaWithFiles(FILE_COLLECTION_FIELDS_MAX);
  expect(fileCollectionPlan(maximum.tables, input).length + WRITE_CONTEXT_STATEMENTS).toBe(SQL_TRANSACTION_STATEMENTS);
  expect(() => checkSchemaGrowth(maximum)).not.toThrow();
  const extra = schemaWithFiles(FILE_COLLECTION_FIELDS_MAX + 1);
  const refusal = { code: "schema", message: expect.stringContaining(`at most ${FILE_COLLECTION_FIELDS_MAX} file fields`) };
  const host = new MemoryHost();
  const create = spyOn(host, "create");
  try {
    await expect(GridsBase.create(host, "too_many_files", extra, frozenClock())).rejects.toMatchObject(refusal);
    expect(create).not.toHaveBeenCalled();
    const text: BaseSchema = {
      ...extra,
      tables: extra.tables.map((t, i) =>
        i === extra.tables.length - 1
          ? {
              ...t,
              fields: t.fields.map((f, j) => (j === t.fields.length - 1 ? { name: f.name, type: "text" } : f)),
            }
          : t,
      ),
    };
    expect(() => planSchemaChange(text, extra)).toThrow(expect.objectContaining(refusal));
    // Schema validation runs before any imported destination is created, even if the remaining file is malformed.
    const image = new Database(":memory:");
    let file: Uint8Array;
    try {
      image.exec("CREATE TABLE grids_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      image.run("INSERT INTO grids_meta VALUES ('format', '1'), ('schema', ?)", [JSON.stringify(extra)]);
      file = new Uint8Array(image.serialize());
    } finally {
      image.close();
    }
    await expect(importBase(host, "too_many_imported_files", file, frozenClock(), { bytes: 64 * 1024 * 1024 })).rejects.toMatchObject(
      refusal,
    );
    expect(create).not.toHaveBeenCalled();
    expect(() => checkSchemaGrowth(extra, extra)).not.toThrow(); // stored legacy counts can remain or shrink
    expect(() => checkSchemaGrowth(maximum, extra)).not.toThrow();
  } finally {
    create.mockRestore();
  }
});

test("file-field schema growth also preflights encoded SQL bytes with long names", () => {
  const oversized = schemaWithFiles(FILE_COLLECTION_FIELDS_MAX, true);
  expect(() => checkSchemaGrowth(oversized)).toThrow(
    expect.objectContaining({ code: "schema", message: expect.stringContaining("atomic cleanup") }),
  );
  const smaller = schemaWithFiles(TABLE_FIELDS_MAX, true);
  expect(() => checkSchemaGrowth(smaller)).not.toThrow();
  expect(() => checkSchemaGrowth(smaller, oversized)).not.toThrow();
});

test("file collection reserves the complete write envelope and refuses before any storage mutation", async () => {
  // The domain allows many tables. A whole-base plan that exceeds the existing transaction budget is refused atomically.
  const tables = Array.from({ length: 12 }, (_, i) => table(TABLE_FIELDS_MAX, `table_${i}`));
  expect(fileCollectionPlan(tables, input).length + WRITE_CONTEXT_STATEMENTS).toBeGreaterThan(SQL_TRANSACTION_STATEMENTS);
  const store = await new MemoryHost().create("collection_budget");
  const write = spyOn(store, "transaction");
  try {
    const base = new GridsBase(store, { version: 1, tables }, frozenClock());
    await expect(base.collectUnusedFiles(anna, { olderThan: input.cutoff, maxBytes: input.maxBytes })).rejects.toMatchObject({
      code: "file_collection_budget",
      message: "file cleanup for this base exceeds the storage request budget; remove file fields or shorten their names",
    });
    expect(write).not.toHaveBeenCalled();
  } finally {
    write.mockRestore();
  }
});

test("maximum-width collection uses one atomic 17-statement request including its four fences", async () => {
  const store = await new MemoryHost().create("collection_count");
  const write = spyOn(store, "transaction").mockResolvedValue([]);
  try {
    const base = new GridsBase(store, { version: 1, tables: [table(TABLE_FIELDS_MAX)] }, frozenClock());
    await base.collectUnusedFiles(anna, { olderThan: input.cutoff, maxBytes: input.maxBytes });
    expect(write).toHaveBeenCalledTimes(1);
    const statements = write.mock.calls[0]![0];
    expect(statements).toHaveLength(17);
    expect(statements[0]!.params).toEqual(["1"]);
    expect(statements[1]!.params?.[0]).toBe(anna.id);
    expect(statements.at(-1)!.sql).toBe("DELETE FROM grids_meta WHERE key = 'expect'");
  } finally {
    write.mockRestore();
  }
});
