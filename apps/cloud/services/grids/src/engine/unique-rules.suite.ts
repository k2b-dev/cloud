import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { GridsBase, importBase } from "./base";
import { anna, frozenClock } from "./engine.test-fixture";
import type { BaseSchema, TableRules } from "./model";
import { parseSchema, TABLE_FIELDS_MAX } from "./schema";
import { applySchema, previewSchema } from "./schema-change";
import { checkSchemaStatements, SQL_STATEMENT_BYTES } from "./schema-sql";
import type { Host } from "./store";
import { uniqueRuleConflict, uniqueRuleTriggers } from "./unique-rules";

const compound: TableRules = {
  unique: [{ name: "supplier_number", fields: ["supplier", "number"], message: "A supplier's number must be unique." }],
};
const conditional: TableRules = {
  unique: [{ name: "open_loan", fields: ["supplier"], when: { op: "empty", ref: "returned" }, message: "Only one open loan per item." }],
};
const schema = (rules: TableRules): BaseSchema => ({
  version: 1,
  tables: [
    {
      name: "entries",
      label: "Entries",
      fields: [
        { name: "supplier", type: "text" },
        { name: "number", type: "text" },
        { name: "returned", type: "date" },
      ],
      rules,
    },
  ],
});

export function uniqueRulesSuite(host: Host) {
  describe(`compound and conditional uniqueness on ${host.kind}`, () => {
    let n = 0;
    const fresh = (rules: TableRules = compound) => GridsBase.create(host, `unique_rules${n++}`, schema(rules), frozenClock());

    test("compound keys enforce the tuple on inserts, updates and restore; NULL is distinct", async () => {
      const base = await fresh();
      const first = await base.insert(anna, "entries", { supplier: "A", number: "1" });
      const other = await base.insert(anna, "entries", { supplier: "B", number: "1" });
      await base.insert(anna, "entries", { supplier: "A", number: "2" });
      const [explained] = await base.store.transaction([
        {
          sql: `EXPLAIN QUERY PLAN SELECT r.id FROM entries r WHERE ${uniqueRuleConflict(base.table("entries"), compound.unique![0]!, "r", "r.id")}`,
          mode: "query",
        },
      ]);
      expect(explained!.data!.map((row) => row.detail).join(" ")).toMatch(
        /SEARCH o(?: EXISTS)? USING COVERING INDEX grids_unique_index_entries_supplier_number \(supplier=\? AND number=\?\)/,
      );
      for (let i = 0; i < 2; i++) await base.insert(anna, "entries", { supplier: "A" });
      await expect(base.insert(anna, "entries", { supplier: "A", number: "1" })).rejects.toMatchObject({
        code: "unique",
        details: { rule: "supplier_number", fields: ["supplier", "number"] },
      });
      await expect(base.update(anna, "entries", other, { supplier: "A" })).rejects.toMatchObject({ code: "unique" });
      await base.update(anna, "entries", first, { returned: "2026-12-01" }); // the record never conflicts with itself
      await base.delete(anna, "entries", first);
      await base.insert(anna, "entries", { supplier: "A", number: "1" });
      const saved = await base.getTrashed("entries", first);
      expect(saved).not.toBeNull();
      await expect(base.restore(anna, "entries", first, { expectRevision: Number(saved!.record.revision) })).rejects.toMatchObject({
        code: "unique",
      });
      expect(await base.getTrashed("entries", first)).not.toBeNull();
    });

    test("conditional uniqueness only includes matching rows and atomically releases and reclaims the key", async () => {
      const base = await fresh(conditional);
      const first = await base.insert(anna, "entries", { supplier: "A" });
      const closed = await base.insert(anna, "entries", { supplier: "A", returned: "2026-12-01" });
      await base.insert(anna, "entries", { supplier: "A", returned: "2026-12-02" });
      await expect(base.insert(anna, "entries", { supplier: "A" })).rejects.toMatchObject({
        code: "unique",
        details: { rule: "open_loan", fields: ["supplier"] },
      });
      await expect(base.update(anna, "entries", closed, { returned: null })).rejects.toMatchObject({ code: "unique" });
      await base.update(anna, "entries", first, { returned: "2026-12-03" });
      await base.update(anna, "entries", closed, { returned: null });
      const [explained] = await base.store.transaction([
        {
          sql: `EXPLAIN QUERY PLAN SELECT r.id FROM entries r WHERE ${uniqueRuleConflict(base.table("entries"), conditional.unique![0]!, "r", "r.id")}`,
          mode: "query",
        },
      ]);
      const plan = explained!.data!;
      const details = plan.map((row) => row.detail).join(" ");
      expect(details).toMatch(/SEARCH o(?: EXISTS)? USING INDEX grids_unique_index_entries_open_loan \(supplier=\?\)/);
      expect(details).not.toContain("USE TEMP B-TREE");
    });

    test("direct SQL cannot replace a conflicting record or bypass the partial predicate", async () => {
      const base = await fresh(conditional);
      const first = await base.insert(anna, "entries", { supplier: "A" });
      const closed = await base.insert(anna, "entries", { supplier: "A", returned: "2026-12-01" });
      const history = await base.audit("entries", first);
      await expect(
        base.tx(anna, [
          {
            sql: `UPDATE OR REPLACE entries SET returned=NULL, revision=revision+1, updated_by='account:anna', updated_at=(SELECT now FROM grids_context) WHERE id=?`,
            params: [closed],
          },
        ]),
      ).rejects.toMatchObject({ code: "unique" });
      await expect(
        base.tx(anna, [
          {
            sql: `INSERT OR REPLACE INTO entries (supplier,created_at,created_by,updated_at,updated_by) VALUES ('A',(SELECT now FROM grids_context),'account:anna',(SELECT now FROM grids_context),'account:anna')`,
          },
        ]),
      ).rejects.toMatchObject({ code: "unique" });
      expect(await base.get("entries", first)).not.toBeNull();
      expect(await base.audit("entries", first)).toEqual(history);
    });

    test("unrelated updates do not compile uniqueness probes, but condition and key updates do", async () => {
      const base = await fresh(conditional);
      await base.insert(anna, "entries", { supplier: "A" });
      // Inspect the installed physical schema without committing an EXPLAIN writer statement in Bun's transaction wrapper.
      const file = Database.deserialize(await base.store.exportFile());
      try {
        for (const [field, guarded] of [
          ["number", false],
          ["supplier", true],
          ["returned", true],
        ] as const) {
          const statement = file.query<{ p4: string | null }, []>(`EXPLAIN UPDATE entries SET ${field}=NULL WHERE id=1`);
          try {
            expect(statement.all().some((row) => row.p4?.includes("grids_unique_trigger_entries_update"))).toBe(guarded);
          } finally {
            statement.finalize();
          }
        }
      } finally {
        file.close();
      }
    });

    test("preview counts excess tuples; save refuses and a late conflict rolls back the schema transaction", async () => {
      const base = await fresh({});
      await base.insert(anna, "entries", { supplier: "A", number: "1" });
      const second = await base.insert(anna, "entries", { supplier: "A", number: "1" });
      const next = schema(compound);
      expect((await previewSchema(base, next)).duplicates).toEqual([
        { table: "entries", fields: ["supplier", "number"], rule: "supplier_number", values: 1 },
      ]);
      await expect(applySchema(base, anna, next, { expectVersion: 1, backupName: "unique-backup" })).rejects.toMatchObject({
        code: "unique",
      });
      await base.delete(anna, "entries", second);
      const preview = await previewSchema(base, next);
      await base.insert(anna, "entries", { supplier: "A", number: "1" });
      await expect(applySchema(base, anna, next, { expectVersion: 1, backupName: "unique-backup", preview })).rejects.toMatchObject({
        code: "unique",
      });
      expect((await GridsBase.open(base.store, frozenClock())).schema.version).toBe(1);
    });

    test("export/import keeps predicates and uniqueness and writes need no extra storage calls", async () => {
      const base = await fresh(conditional);
      const transaction = spyOn(base.store, "transaction");
      const query = spyOn(base.store, "query");
      try {
        await base.insert(anna, "entries", { supplier: "A" });
        expect(transaction).toHaveBeenCalledTimes(1);
        expect(query).toHaveBeenCalledTimes(0);
      } finally {
        transaction.mockRestore();
        query.mockRestore();
      }
      const txUpdate = spyOn(base.store, "transaction");
      const readUpdate = spyOn(base.store, "query");
      try {
        await base.update(anna, "entries", 1, { returned: "2026-12-01" });
        expect(txUpdate).toHaveBeenCalledTimes(1);
        expect(readUpdate).toHaveBeenCalledTimes(1);
      } finally {
        txUpdate.mockRestore();
        readUpdate.mockRestore();
      }
      const imported = await importBase(host, `unique_import${n++}`, await base.store.exportFile(), frozenClock(), {
        bytes: 8 * 1024 * 1024,
      });
      await imported.insert(anna, "entries", { supplier: "A" });
      await expect(imported.insert(anna, "entries", { supplier: "A" })).rejects.toMatchObject({ code: "unique" });
      await imported.insert(anna, "entries", { supplier: "A", returned: "2026-12-01" });
    });

    test("a compound key at the supported table width fits rsql's expression depth", async () => {
      const fields = Array.from({ length: TABLE_FIELDS_MAX }, (_, i) => ({ name: `f${i}`, type: "text" as const }));
      const base = await GridsBase.create(
        host,
        `unique_wide${n++}`,
        {
          version: 1,
          tables: [
            {
              name: "wide",
              label: "Wide",
              fields,
              rules: { unique: [{ name: "tuple", fields: fields.map((f) => f.name), message: "Duplicate tuple." }] },
            },
          ],
        },
        frozenClock(),
      );
      const row = Object.fromEntries(fields.map((f) => [f.name, "x"]));
      await base.insert(anna, "wide", row);
      await expect(base.insert(anna, "wide", row)).rejects.toMatchObject({ code: "unique" });
    });

    test("100 unique rules keep one trigger pair and allow adding a field; unchanged rules are not previewed again", async () => {
      const base = await fresh({
        unique: Array.from({ length: 100 }, (_, i) => ({ ...compound.unique![0]!, name: `key_${i}` })),
        // The extra predicates force the generated recheck/trigger expressions past rsql's depth limit
        // with a linear OR chain. The rules' flat SELECT bodies still fit in a single trigger statement.
        checks: Array.from({ length: 100 }, (_, i) => ({
          name: `check_${i}`,
          when: { op: "empty", ref: "returned" },
          message: "Keep the entry open.",
        })),
      });
      await base.insert(anna, "entries", { supplier: "A", number: "1" });
      const next = {
        ...base.schema,
        tables: base.schema.tables.map((t) => ({ ...t, fields: [...t.fields, { name: "note", type: "text" as const }] })),
      };
      const tx = spyOn(base.store, "transaction");
      try {
        await applySchema(base, anna, next, { expectVersion: 1, backupName: "many_rules" });
        const sql = tx.mock.calls.flatMap(([statements]) => statements.map((statement) => statement.sql));
        expect(sql.filter((sql) => sql.startsWith("CREATE TRIGGER") && sql.includes("grids_unique_trigger_"))).toHaveLength(2);
        expect(Math.max(...sql.map((sql) => Buffer.byteLength(sql)))).toBeLessThanOrEqual(SQL_STATEMENT_BYTES);
        expect(sql.filter((sql) => sql.includes("GROUP BY"))).toHaveLength(0);
      } finally {
        tx.mockRestore();
      }
      await expect(base.insert(anna, "entries", { supplier: "A", number: "1" })).rejects.toMatchObject({ code: "unique" });
    });

    test("100 conditional unique rules pin the 64 KiB preflight boundary and refuse oversized SQL before storage", async () => {
      const withPadding = (size: number): BaseSchema =>
        schema({
          unique: Array.from({ length: 100 }, (_, i) => ({
            ...compound.unique![0]!,
            name: `key_${i}`,
            when: { op: "eq", args: [{ ref: "supplier" }, { text: "x".repeat(size) }] },
          })),
        });
      const triggerBytes = (size: number) =>
        Math.max(...uniqueRuleTriggers(withPadding(size).tables[0]!).map(({ sql }) => Buffer.byteLength(sql)));
      const fixed = triggerBytes(0);
      const perCharacter = triggerBytes(1) - fixed;
      const padding = Math.floor((SQL_STATEMENT_BYTES - fixed) / perCharacter);
      expect(padding).toBeGreaterThan(0);
      expect(padding + 1).toBeLessThanOrEqual(500); // the condition text contract, not an unrestricted SQL fixture
      expect(triggerBytes(padding)).toBeLessThanOrEqual(SQL_STATEMENT_BYTES);
      expect(triggerBytes(padding + 1)).toBeGreaterThan(SQL_STATEMENT_BYTES);
      expect(() => checkSchemaStatements(uniqueRuleTriggers(withPadding(padding).tables[0]!))).not.toThrow();
      expect(() => checkSchemaStatements(uniqueRuleTriggers(withPadding(padding + 1).tables[0]!))).toThrow(
        expect.objectContaining({ code: "schema" }),
      );
      // The text ceiling is one preflight budget, not a promise that every schema below it fits
      // SQLite's other resource limits. Exercise the live path with the same 100 short predicates.
      const base = await GridsBase.create(host, `unique_limit${n++}`, withPadding(1), frozenClock());
      const row = { supplier: "x", number: "1" };
      await base.insert(anna, "entries", row);
      await expect(base.insert(anna, "entries", row)).rejects.toMatchObject({ code: "unique" });
      const create = spyOn(host, "create");
      const transaction = spyOn(base.store, "transaction");
      const duplicate = spyOn(base.store, "duplicate");
      try {
        const oversized = withPadding(padding + 1);
        await expect(GridsBase.create(host, `unique_over${n++}`, oversized, frozenClock())).rejects.toMatchObject({ code: "schema" });
        expect(create).not.toHaveBeenCalled();
        await expect(applySchema(base, anna, oversized, { expectVersion: 1, backupName: "unique_over" })).rejects.toMatchObject({
          code: "schema",
        });
        expect(transaction).not.toHaveBeenCalled();
        expect(duplicate).not.toHaveBeenCalled();
      } finally {
        create.mockRestore();
        transaction.mockRestore();
        duplicate.mockRestore();
      }
    });

    test("import refuses existing duplicate tuples even when the file never had their index", async () => {
      const base = await fresh({});
      await base.insert(anna, "entries", { supplier: "A", number: "1" });
      await base.insert(anna, "entries", { supplier: "A", number: "1" });
      const file = Database.deserialize(await base.store.exportFile());
      let bytes: Uint8Array;
      try {
        for (const trigger of file.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type='trigger'").all())
          file.run(`DROP TRIGGER "${trigger.name}"`);
        file.run("UPDATE grids_meta SET value=? WHERE key='schema'", [JSON.stringify(schema(compound))]);
        bytes = new Uint8Array(file.serialize());
      } finally {
        file.close();
      }
      await expect(importBase(host, `unique_bad${n++}`, bytes, frozenClock(), { bytes: 8 * 1024 * 1024 })).rejects.toMatchObject({
        code: "import",
      });
    });

    test("rule index names do not collide with field indexes and condition text is not a field dependency", async () => {
      const source = schema({
        unique: [
          {
            name: "slot_unique",
            fields: ["supplier"],
            when: { op: "eq", args: [{ ref: "number" }, { text: 'a "ref":"returned" literal' }] },
            message: "Distinct.",
          },
        ],
      });
      source.tables[0]!.fields.push({ name: "unique_slot", type: "text", unique: true });
      const base = await GridsBase.create(host, `unique_names${n++}`, source, frozenClock());
      const text = schema({
        unique: [
          {
            name: "literal",
            fields: ["supplier"],
            when: { op: "eq", args: [{ ref: "supplier" }, { text: 'a "ref":"number" literal' }] },
            message: "Distinct.",
          },
        ],
      });
      const other = await GridsBase.create(host, `unique_text${n++}`, text, frozenClock());
      await applySchema(
        other,
        anna,
        {
          ...text,
          tables: text.tables.map((t) => ({
            ...t,
            fields: t.fields.map((field) => (field.name === "number" ? { name: "number", type: "integer" as const } : field)),
          })),
        },
        { expectVersion: 1, backupName: "literal" },
      );
      expect(base.schema.tables[0]!.rules.unique).toHaveLength(1);
    });

    test("invalid rule names, fields, predicates and duplicate names are refused at the schema boundary", () => {
      for (const unique of [
        [{ name: "bad", fields: [], message: "Bad" }],
        [{ name: "bad", fields: ["missing"], message: "Bad" }],
        [{ name: "bad", fields: ["supplier", "supplier"], message: "Bad" }],
        [{ name: "bad", fields: ["supplier"], when: { op: "empty", ref: "missing" }, message: "Bad" }],
        [{ name: "bad", fields: ["supplier"], when: { op: "draft" }, message: "Bad" }],
        [
          { name: "bad", fields: ["supplier"], message: "Bad" },
          { name: "bad", fields: ["number"], message: "Bad" },
        ],
      ])
        expect(() => parseSchema({ ...schema({}), tables: [{ ...schema({}).tables[0], rules: { unique } }] })).toThrow();
    });
  });
}
