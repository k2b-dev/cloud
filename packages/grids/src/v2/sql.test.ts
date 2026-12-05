import { describe, expect, test } from "bun:test";
import { GridsBase } from "../engine/base";
import { anna, frozenClock, invoicesSchema, sampleLines } from "../engine/engine.test-fixture";
import { MemoryHost } from "../engine/memory-store";
import { closest, diagnose, prepareSql, problemOf } from "./sql";
import { positionOf, tokenize } from "./sql-text";

const host = new MemoryHost();
let n = 0;

/** A base of the engine's example: two customers, three invoices, payments on the first. */
const fresh = async () => {
  const base = await GridsBase.create(host, `sql${n++}`, invoicesSchema, frozenClock());
  const customer = await base.insert(anna, "customer", { name: "Campus-Café Nord" });
  await base.insert(anna, "customer", { name: "Haus Bergmann" });
  const invoices: number[] = [];
  for (let i = 0; i < 3; i++)
    invoices.push(
      await base.insert(anna, "invoice", { customer_id: customer, issue_date: "2026-11-29", kind: "invoice", lines: sampleLines }),
    );
  await base.insert(anna, "payment", { invoice_id: invoices[0]!, amount: 1500, paid_on: "2026-11-30" });
  await base.insert(anna, "payment", { invoice_id: invoices[0]!, amount: 500, paid_on: "2026-12-01" });
  return { base, invoices };
};

/**
 * The rows the console's statement returns for `text`, or the problem it is refused with. rsql keeps SQLite's message
 * back ("invalid SQL statement or parameters"), so the problem comes from `diagnose`, as in `runSql`, never from the
 * message of the store in memory.
 */
const run = async (base: GridsBase, text: string, limit = 2_000, offset = 0) => {
  const prepared = prepareSql(base.schema.tables, text);
  if (!prepared.ok) return { problem: prepared.error };
  try {
    return { rows: await base.store.query(prepared.data.statement(limit, offset)) };
  } catch (error) {
    const said = diagnose(prepared.data, base.schema.tables) ?? `invalid_request: ${(error as Error).message}`;
    return { problem: problemOf(said, text, prepared.data, base.schema.tables) };
  }
};

describe("the text of a query", () => {
  test("its tokens put together are the text again, quoted names without their quotes", () => {
    const text = `SELECT "a ""b""", [c d], \`e\`, 'it''s', x'00' -- note\nFROM t /* more */ WHERE id = ?1`;
    const tokens = tokenize(text);
    expect(tokens.map((t) => t.text).join("")).toBe(text);
    expect(tokens.filter((t) => t.kind === "ident").map((t) => t.value)).toEqual(['a "b"', "c d", "e"]);
    expect(tokens.filter((t) => t.kind === "comment").map((t) => t.text)).toEqual(["-- note", "/* more */"]);
    expect(tokens.find((t) => t.kind === "string")?.text).toBe("'it''s'");
  });

  test("a place is its line and character, both from 1", () => {
    expect(positionOf("SELECT 1\nFROM kunde", 14)).toEqual({ line: 2, column: 6 });
    expect(positionOf("ä\nü", 2)).toEqual({ line: 2, column: 1 });
  });

  test("the closest name is at most two edits away", () => {
    expect(closest("kunde", ["kunden", "rechnungen"])).toBe("kunden");
    expect(closest("ersatzteil", ["kunden", "ersatzteile"])).toBe("ersatzteile");
    expect(closest("zahlung", ["kunden"])).toBeUndefined();
  });
});

describe("what the console refuses before it runs", () => {
  test.each([
    ["SELECT * FROM grids_audit", "grids_audit", 1, 15],
    ['SELECT * FROM "grids_trash"', "grids_trash", 1, 15],
    ["SELECT *\nFROM [sqlite_master]", "sqlite_master", 2, 6],
    ["SELECT * FROM main.invoice", "main", 1, 15],
    ["SELECT * FROM invoice_search", "invoice_search", 1, 15],
    ["SELECT * FROM invoice_search_data", "invoice_search_data", 1, 15],
    ["SELECT * FROM pragma_table_info('invoice')", "pragma_table_info", 1, 15],
    ["SELECT * FROM grids_sums_invoice", "grids_sums_invoice", 1, 15],
    ["SELECT * FROM dbstat", "dbstat", 1, 15],
  ])("%s names what is no table of the base", (text, name, line, column) => {
    expect(prepareSql(invoicesSchema.tables, text)).toEqual({ ok: false, error: { code: "internal", name, line, column } });
  });

  test("a write, a second statement and nothing at all", () => {
    expect(prepareSql(invoicesSchema.tables, "DELETE FROM invoice")).toMatchObject({ ok: false, error: { code: "read_only", line: 1 } });
    expect(prepareSql(invoicesSchema.tables, "SELECT 1; SELECT 2")).toMatchObject({
      ok: false,
      error: { code: "one_statement", line: 1, column: 9 },
    });
    expect(prepareSql(invoicesSchema.tables, "  -- only a note\n")).toMatchObject({ ok: false, error: { code: "empty" } });
    expect(prepareSql(invoicesSchema.tables, `SELECT '${"x".repeat(16_400)}'`)).toMatchObject({ ok: false, error: { code: "too_long" } });
  });

  test("a name only in a string or a comment is no name", () => {
    expect(prepareSql(invoicesSchema.tables, "SELECT 'grids_audit' AS t -- grids_trash\n").ok).toBe(true);
  });
});

describe("the read views", () => {
  test("every field under its name, the sum over a reference and the formula over it worked out", async () => {
    const { base, invoices } = await fresh();
    const { rows } = await run(base, "SELECT id, number, net_total, paid_total, open_total, state FROM invoice ORDER BY id");
    const stored = await base.get("invoice", invoices[0]!);
    expect(rows?.[0]).toEqual({
      id: invoices[0],
      number: stored?.number,
      net_total: stored?.net_total,
      paid_total: 2000,
      open_total: stored?.open_total,
      state: "draft",
    });
    expect(rows?.[1]?.paid_total).toBe(0);
  });

  test("a view lists the id, the fields in the table's order, the finalise columns and the stamps", async () => {
    const { base } = await fresh();
    const { rows } = await run(base, "SELECT * FROM invoice LIMIT 1");
    const invoice = invoicesSchema.tables.find((t) => t.name === "invoice")!;
    expect(Object.keys(rows?.[0] ?? {})).toEqual([
      "id",
      ...invoice.fields.map((f) => f.name),
      "state",
      "finalised_at",
      "finalised_by",
      "created_at",
      "created_by",
      "updated_at",
      "updated_by",
      "revision",
    ]);
  });

  test("comments, a closing semicolon, joins and list rows read as written", async () => {
    const { base } = await fresh();
    const { rows } = await run(
      base,
      `-- Positionen mit ihrer Rechnung\nSELECT i.number, c.name AS kunde, l.value ->> 'description' AS text\nFROM invoice AS i\nJOIN customer c ON c.id = i.customer_id, json_each(i.lines) AS l\nORDER BY i.id, l.key;`,
    );
    expect(rows?.length).toBe(3 * sampleLines.length);
    expect(rows?.[0]).toEqual({ number: null, kunde: "Campus-Café Nord", text: sampleLines[0]!.description });
  });

  test("the query's own WITH comes after the views, and a table of its own keeps the name", async () => {
    const { base } = await fresh();
    expect((await run(base, "WITH paid AS (SELECT invoice_id FROM payment) SELECT count(*) AS n FROM paid")).rows).toEqual([{ n: 2 }]);
    expect((await run(base, "WITH RECURSIVE invoice(id) AS (SELECT 7) SELECT * FROM invoice")).rows).toEqual([{ id: 7 }]);
  });

  test("pages follow the query's own order", async () => {
    const { base, invoices } = await fresh();
    const text = "SELECT id FROM invoice ORDER BY id DESC";
    const first = await run(base, text, 2, 0);
    const second = await run(base, text, 2, 2);
    expect([...(first.rows ?? []), ...(second.rows ?? [])].map((r) => r.id)).toEqual([...invoices].reverse());
  });
});

describe("SQLite's errors with their place", () => {
  test("an unknown table names the table meant", async () => {
    const { base } = await fresh();
    expect((await run(base, "SELECT k.name\nFROM invoice AS r JOIN customers AS k ON k.id = r.customer_id")).problem).toEqual({
      code: "unknown_table",
      name: "customers",
      line: 2,
      column: 24,
      suggestion: "customer",
    });
  });

  test("an unknown column, a typo near a word and an open end", async () => {
    const { base } = await fresh();
    expect((await run(base, "SELECT r.numbr FROM invoice r")).problem).toMatchObject({
      code: "unknown_column",
      name: "numbr",
      line: 1,
      column: 10,
      suggestion: "number",
    });
    expect((await run(base, "SELECT id FORM invoice")).problem).toMatchObject({ code: "syntax", line: 1 });
    expect((await run(base, "SELECT id FROM invoice WHERE")).problem).toEqual({ code: "syntax", line: 1, column: 29 });
  });
});
