import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { GridsBase, importBase } from "./base";
import { anna, frozenClock, invoicesSchema, sampleLines } from "./engine.test-fixture";
import { compileSql, conditionSql, evaluate } from "./formula";
import { MemoryHost } from "./memory-store";
import type { BaseSchema, Condition, Field, Formula } from "./model";
import { parseSchema, TableRulesSchema } from "./schema";
import { continueAuditAfter } from "./schema-change";
import { type BaseStore, GridsDbError, gridsError, type Host, type Result, type Statement } from "./store";

const code = async (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof GridsDbError ? e.code : Promise.reject(e)),
  );

test("SQLite and rsql rule errors retain identifiers after the second colon", () => {
  expect(gridsError("conflict: statement 2: constraint failed: grids:check:rule_positive2:field_amount:row_12 (1811)", 2)).toMatchObject({
    code: "check",
    statementIndex: 2,
    details: { rule: "positive2", field: "amount", row: 12 },
  });
  expect(gridsError("grids:locked")).toMatchObject({ code: "locked", details: undefined });
  expect(gridsError("constraint failed: grids:check:rule_within_cap:fields_amount:fields_cap (1811)")).toMatchObject({
    code: "check",
    details: { rule: "within_cap", fields: ["amount", "cap"] },
  });
});

test("list error positions retain every digit within the engine list limit", () => {
  for (const row of [1, 99_999, 100_000, 1_000_000])
    expect(gridsError(`grids:list_items:row_${row}:field_items`)).toMatchObject({
      code: "list_items",
      details: { field: "items", row },
    });
  for (const row of ["0", "1000001", "9007199254740993", "9".repeat(400)])
    expect(gridsError(`grids:list_items:row_${row}:field_items`).details).toEqual({ field: "items" });
});

describe("rules compile to SQL that Grids writes itself", () => {
  const fields: Field[] = [
    { name: "a", type: "money", currency: "EUR" },
    { name: "b", type: "money", currency: "EUR" },
    { name: "served", type: "date" },
    { name: "issued", type: "date" },
    { name: "kind", type: "select", options: ["invoice", "reversal"] },
    { name: "c", type: "decimal", scale: 3 },
  ];
  const q = (n: string) => `"${n}"`;

  test("text and date comparisons quote literals, number comparisons align scales", () => {
    expect(conditionSql({ op: "lte", args: [{ ref: "served" }, { ref: "issued" }] }, fields, q)).toBe('("served" <= "issued")');
    expect(conditionSql({ op: "eq", args: [{ ref: "kind" }, { text: "it's" }] }, fields, q)).toBe(`("kind" = 'it''s')`);
    expect(conditionSql({ op: "gt", args: [{ ref: "a" }, { const: "1.5" }] }, fields, q)).toBe(
      `((((("a") IS NULL OR typeof(("a")) = 'integer')) AND (((15) * 10 IS NULL OR typeof((15) * 10) = 'integer'))) AND (("a") > (15) * 10))`,
    );
  });

  test("unknown fields and comparisons SQL cannot express exactly are refused", () => {
    expect(() => conditionSql({ op: "empty", ref: "nope" }, fields, q)).toThrow("unknown field");
    expect(() => conditionSql({ op: "eq", args: [{ ref: "a" }, { op: "div", args: [{ ref: "b" }, { ref: "a" }] }] }, fields, q)).toThrow(
      "cannot be checked",
    );
  });

  // Regression: denominators were aligned on the larger one, which is wrong once a constant divisor leaves 3, 7, …
  test("a sum with a division by a constant aligns on the least common multiple", () => {
    const db = new Database(":memory:");
    const formula: Formula = { op: "add", args: [{ op: "div", args: [{ ref: "a" }, { const: "3" }] }, { ref: "c" }] };
    const exact = compileSql(formula, fields, (n) => `:${n}`)!;
    for (const [a, c] of [
      [100, 1],
      [1000, 7],
      [-250, 33],
    ] as const) {
      const sql = db.query(`SELECT (${exact.n}) AS n`).get({ ":a": a, ":c": c }) as { n: number };
      const want = evaluate(formula, { a, c }, fields);
      // n / d from SQL equals the exact rational.
      expect(BigInt(sql.n) * want.d).toBe(want.n * exact.d);
    }
  });
});

describe("a schema from outside cannot change generated SQL", () => {
  const good = JSON.parse(JSON.stringify(invoicesSchema)) as BaseSchema;
  test("the example schema parses", () => {
    expect(parseSchema(good).tables.map((t) => t.name)).toEqual(["customer", "invoice", "payment"]);
  });
  test("checks accept stored formulas and list sums but refuse non-stored references in conditions and expressions", () => {
    const checked = (when: Condition) => ({
      ...good,
      tables: good.tables.map((t) =>
        t.name === "invoice"
          ? {
              ...t,
              rules: { ...t.rules, checks: [{ name: "stored_only", message: "Stored values only.", when }] },
            }
          : t,
      ),
    });
    for (const name of ["net_total", "gross_total"])
      expect(() => parseSchema(checked({ op: "gte", args: [{ ref: name }, { const: "0" }] }))).not.toThrow();
    for (const name of ["paid_total", "open_total"]) {
      for (const when of [
        { op: "empty", ref: name },
        { op: "gt", args: [{ ref: name }, { const: "0" }] },
        { op: "or", args: [{ op: "draft" }, { op: "not", arg: { op: "empty", ref: name } }] },
        { op: "eq", args: [{ op: "add", args: [{ ref: "gross_total" }, { ref: name }] }, { const: "0" }] },
      ] satisfies Condition[]) {
        try {
          parseSchema(checked(when));
          throw new Error("a rule must refuse a non-stored reference");
        } catch (error) {
          expect(error).toBeInstanceOf(GridsDbError);
          expect(error).toMatchObject({ code: "schema", message: expect.stringContaining(name) });
        }
      }
    }
    // A computed formula itself is allowed when stored, unlike a formula that reads a refsum.
    const formula = checked({ op: "gt", args: [{ ref: "stored_formula" }, { const: "0" }] });
    const invoice = formula.tables.find((t) => t.name === "invoice")!;
    invoice.fields = [
      ...invoice.fields,
      {
        name: "stored_formula",
        type: "money",
        currency: "EUR",
        formula: { ref: "gross_total" },
      },
    ];
    expect(() => parseSchema(formula)).not.toThrow();
  });
  test("rule trees are bounded before recursive decoding, including malformed mixed branches", () => {
    let deep: unknown = { op: "draft" };
    for (let i = 0; i < 10_000; i++) deep = { op: "not", arg: deep };
    for (const when of [deep, { op: "and", cond: { const: "1" }, args: [deep] }, { op: "and", args: Array(65).fill({ op: "draft" }) }]) {
      const parsed = TableRulesSchema.safeParse({ checks: [{ name: "bounded", when, message: "Bounded." }] });
      expect(parsed.success).toBe(false);
      if (!parsed.success) expect(parsed.error.issues[0]!.message).toContain("64 nodes");
    }
  });
  test("draft and reversal rules require finalisation and a reversal negates at least one amount", () => {
    const table = good.tables.find((t) => t.name === "invoice")!;
    for (const rules of [
      { checks: [{ name: "draft_only", when: { op: "draft" }, message: "Draft." }] },
      { reversal: table.rules.reversal },
      { ...table.rules, reversal: { ...table.rules.reversal, negate: [] } },
    ])
      expect(() => parseSchema({ ...good, tables: good.tables.map((t) => (t === table ? { ...t, rules } : t)) })).toThrow(GridsDbError);
  });
  test("raw SQL rules, text where numbers go into DDL, and odd names are refused", () => {
    const withSql = { ...good, tables: [{ ...good.tables[2], rules: { checks: [{ name: "x", sql: "1=1", message: "x" }] } }] };
    const lengthText = {
      version: 1,
      tables: [{ name: "t", label: "T", rules: {}, fields: [{ name: "n", type: "text", maxLength: "1) OR (1" }] }],
    };
    const quoted = { version: 1, tables: [{ name: 't"x', label: "T", rules: {}, fields: [] }] };
    const internal = { version: 1, tables: [{ name: "grids_audit", label: "T", rules: {}, fields: [] }] };
    for (const bad of [withSql, lengthText, quoted, internal]) expect(() => parseSchema(bad)).toThrow(GridsDbError);
  });
  test("names that collide with system columns, generated objects or each other, and unresolved references are refused", () => {
    const table = (name: string, fields: unknown[], rules: unknown = {}) => ({ name, label: name, fields, rules });
    const schemas = {
      systemColumn: { version: 1, tables: [table("t", [{ name: "created_by", type: "text" }])] },
      revisionColumn: { version: 1, tables: [table("t", [{ name: "revision", type: "integer" }])] },
      searchTable: {
        version: 1,
        tables: [table("a", [{ name: "n", type: "text" }], { search: ["n"] }), table("a_search", [])],
      },
      duplicateField: {
        version: 1,
        tables: [
          table("t", [
            { name: "n", type: "text" },
            { name: "n", type: "integer" },
          ]),
        ],
      },
      duplicateTable: { version: 1, tables: [table("t", []), table("t", [])] },
      tableMain: { version: 1, tables: [table("main", [])] },
      tableTemp: { version: 1, tables: [table("temp", [])] },
      tableSqlite: { version: 1, tables: [table("sqlite_stat9", [])] },
      prefixedField: { version: 1, tables: [table("t", [{ name: "grids_x", type: "text" }])] },
      unknownSequence: { version: 1, tables: [table("t", [], { finalise: { sequenceField: "nr" } })] },
      sequenceNotSequence: { version: 1, tables: [table("t", [{ name: "nr", type: "text" }], { finalise: { sequenceField: "nr" } })] },
      unknownReference: { version: 1, tables: [table("t", [{ name: "r", type: "reference", table: "nope" }])] },
      unknownFormulaField: {
        version: 1,
        tables: [table("t", [{ name: "x", type: "decimal", scale: 2, formula: { ref: "nope" } }])],
      },
      unknownRuleField: {
        version: 1,
        tables: [
          table("t", [{ name: "x", type: "integer" }], { checks: [{ name: "r", when: { op: "empty", ref: "nope" }, message: "m" }] }),
        ],
      },
      decimalMinTooPrecise: { version: 1, tables: [table("t", [{ name: "x", type: "decimal", scale: 2, min: "0.001" }])] },
      decimalMinTooLarge: { version: 1, tables: [table("t", [{ name: "x", type: "decimal", scale: 4, min: "-999999999999" }])] },
      colourOutsidePalette: {
        version: 1,
        tables: [table("t", [{ name: "s", type: "select", options: ["a"], colors: { a: "#ff0000" } }])],
      },
      colourOfMissingOption: {
        version: 1,
        tables: [table("t", [{ name: "s", type: "select", options: ["a"], colors: { b: "blue" } }])],
      },
      // a list's choice column shows plain words: a colour there would be lost at the next save of the fields
      colourInListColumn: {
        version: 1,
        tables: [
          table("t", [
            { name: "l", type: "list", maxItems: 10, fields: [{ name: "s", type: "select", options: ["a"], colors: { a: "blue" } }] },
          ]),
        ],
      },
    };
    for (const [name, bad] of Object.entries(schemas)) expect(() => parseSchema(bad), name).toThrow(GridsDbError);
  });
  test("a choice field colours its options with names of the platform palette, and only options it offers", () => {
    const field: Field = { name: "s", label: "S", type: "select", options: ["a", "b"], colors: { a: "blue", b: "rose" } };
    const parsed = parseSchema({ version: 1, tables: [{ name: "t", label: "T", fields: [field], rules: {} }] });
    expect(parsed.tables[0]!.fields[0]).toEqual(field);
    // the same choice as a list's column, without colours, is a valid column (the refusal above is the colour)
    const list = { name: "l", type: "list", maxItems: 10, fields: [{ name: "s", type: "select", options: ["a"] }] };
    expect(() => parseSchema({ version: 1, tables: [{ name: "t", label: "T", fields: [list], rules: {} }] })).not.toThrow();
  });
  test("a base is created only from a valid schema", async () => {
    const bad = {
      version: 1,
      tables: [{ name: "t", label: "T", fields: [{ name: "created_by", type: "text" }], rules: {} }],
    } as BaseSchema;
    expect(await code(GridsBase.create(new MemoryHost(), "bad", bad, frozenClock()))).toBe("schema");
  });
});

// Constraints from the stdlib decimal review: exact rationals have no size bound of their own.
describe("exact numbers stay bounded", () => {
  const withFormula = (formula: unknown, rounding = "half-up") => ({
    version: 1,
    tables: [
      {
        name: "t",
        label: "T",
        fields: [
          { name: "a", type: "decimal", scale: 2 },
          { name: "x", type: "decimal", scale: 2, rounding, formula },
        ],
        rules: {},
      },
    ],
  });
  const nest = (depth: number): unknown => (depth === 0 ? { ref: "a" } : { op: "add", args: [nest(depth - 1), { const: "1" }] });
  const wide = (n: number) => ({ op: "add", args: Array.from({ length: n }, () => ({ op: "mul", args: [{ ref: "a" }, { ref: "a" }] })) });

  test("formulas and rules are at most 8 levels deep and 64 nodes large", () => {
    expect(() => parseSchema(withFormula(nest(7)))).not.toThrow();
    expect(() => parseSchema(withFormula(nest(8)))).toThrow(GridsDbError);
    expect(() => parseSchema(withFormula(wide(21)))).not.toThrow();
    expect(() => parseSchema(withFormula(wide(22)))).toThrow(GridsDbError);
    const deepRule = {
      version: 1,
      tables: [
        {
          name: "t",
          label: "T",
          fields: [{ name: "a", type: "integer" }],
          rules: {
            checks: [
              {
                name: "r",
                when: Array.from({ length: 9 }).reduce((c) => ({ op: "not", arg: c }), { op: "empty", ref: "a" }),
                message: "m",
              },
            ],
          },
        },
      ],
    };
    expect(() => parseSchema(deepRule)).toThrow(GridsDbError);
  });

  test("the formula surface offers no rounding stdlib lacks", () => {
    for (const rounding of ["away-from-zero", "ceiling", "floor"])
      expect(() => parseSchema(withFormula({ ref: "a" }, rounding))).toThrow(GridsDbError);
    for (const op of ["round", "ceil", "floor", "abs", "neg"])
      expect(() => parseSchema(withFormula({ op, args: [{ ref: "a" }] }))).toThrow(GridsDbError);
    const negativeScale = {
      version: 1,
      tables: [{ name: "t", label: "T", fields: [{ name: "a", type: "decimal", scale: -2 }], rules: {} }],
    };
    expect(() => parseSchema(negativeScale)).toThrow(GridsDbError);
  });

  test("sums add stored, rounded values, never unrounded results", async () => {
    const base = await GridsBase.create(new MemoryHost(), "sums", invoicesSchema, frozenClock());
    const customer = await base.insert(anna, "customer", { name: "Mia Lindqvist" });
    // 3 lines of 1 × 0.3333 €: each line rounds to 0.33 €, so the net is 0.99 €, not round(0.9999) = 1.00 €.
    const lines = Array.from({ length: 3 }, (_, i) => ({ description: `Teil ${i + 1}`, qty: 1000, unit_price: 3333, vat_rate: 1900 }));
    const id = await base.insert(anna, "invoice", { customer_id: customer, issue_date: "2026-11-30", kind: "invoice", lines });
    expect((await base.get("invoice", id))!.net_total).toBe(99);
  });

  test("numbers in cells are safe integers", async () => {
    const base = await GridsBase.create(new MemoryHost(), "cells", invoicesSchema, frozenClock());
    const customer = await base.insert(anna, "customer", { name: "Mia Lindqvist" });
    const draft = { customer_id: customer, issue_date: "2026-11-30", kind: "invoice", lines: sampleLines };
    expect(await code(base.insert(anna, "invoice", { ...draft, vat_total: 2 ** 60 }))).toBe("range");
    expect(await code(base.insert(anna, "invoice", { ...draft, vat_total: 1.5 }))).toBe("range");
    const huge = [{ ...sampleLines[0]!, qty: 2 ** 60 }];
    expect(await code(base.insert(anna, "invoice", { ...draft, lines: huge }))).toBe("list_lines");
  });
});

describe("import reads only real tables", () => {
  test("a file whose audit table is a view is refused", async () => {
    const host = new MemoryHost();
    const base = await GridsBase.create(host, "src", invoicesSchema, frozenClock());
    const file = await base.store.exportFile();
    const hostile = Database.deserialize(file);
    hostile.run("DROP TABLE grids_audit");
    hostile.run(
      "CREATE VIEW grids_audit AS SELECT 1 AS id, '' AS at, '' AS actor, '' AS table_name, 1 AS row_id, '' AS op, '' AS before, '' AS after",
    );
    expect(await code(importBase(host, "dst", new Uint8Array(hostile.serialize()), frozenClock(), { bytes: 64 * 1024 * 1024 }))).toBe(
      "import",
    );
  });
});

/** Counts round trips, the unit rsql bills per request. */
class CountingHost implements Host {
  readonly kind = "counting";
  calls = { transaction: 0, query: 0 };
  private readonly inner = new MemoryHost();
  private wrap(store: BaseStore): BaseStore {
    const calls = this.calls;
    return {
      name: store.name,
      transaction: (s: Statement[]): Promise<Result[]> => (calls.transaction++, store.transaction(s)),
      query: (sql: string, params?: Statement["params"]) => (calls.query++, store.query(sql, params)),
      exportFile: () => store.exportFile(),
      duplicate: (t: string) => store.duplicate(t),
    };
  }
  async create(name: string) {
    return this.wrap(await this.inner.create(name));
  }
  async importFile(name: string, file: Uint8Array) {
    return this.wrap(await this.inner.importFile(name, file));
  }
}

describe("hot paths have a fixed number of round trips", () => {
  test("insert above a restored reservation stays at one round trip", async () => {
    const host = new CountingHost();
    const base = await GridsBase.create(host, "restored_count", invoicesSchema, frozenClock());
    await continueAuditAfter(base.store, 50, 100);
    host.calls.transaction = 0;
    host.calls.query = 0;
    expect(await base.insert(anna, "customer", { name: "After restore" })).toBe(101);
    expect(host.calls).toEqual({ transaction: 1, query: 0 });
  });

  test("insert 1, read 1, update and unchanged update 2, finalise 2", async () => {
    const host = new CountingHost();
    const base = await GridsBase.create(host, "count", invoicesSchema, frozenClock());
    const customer = await base.insert(anna, "customer", { name: "Mia Lindqvist" });
    const measure = async (fn: () => Promise<unknown>) => {
      host.calls.transaction = 0;
      host.calls.query = 0;
      await fn();
      return host.calls.transaction + host.calls.query;
    };
    let id = 0;
    expect(
      await measure(async () => {
        id = await base.insert(anna, "invoice", { customer_id: customer, issue_date: "2026-11-30", kind: "invoice", lines: sampleLines });
      }),
    ).toBe(1);
    expect(await measure(() => base.get("invoice", id))).toBe(1);
    expect(await measure(() => base.update(anna, "invoice", id, { order_ref: "PO-1" }))).toBe(2);
    expect(await measure(() => base.update(anna, "invoice", id, { order_ref: "PO-1" }))).toBe(2);
    expect(
      await measure(() =>
        base.update(anna, "invoice", id, { vat_total: 4055, gross_total: 25787, pdf: "file:a", einvoice: "file:b" }, { finalize: true }),
      ),
    ).toBe(2);
  });
});
