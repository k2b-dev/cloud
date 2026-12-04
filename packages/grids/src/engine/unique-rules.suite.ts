import { describe, expect, spyOn, test } from "bun:test";
import { GridsBase, importBase } from "./base";
import { anna, frozenClock } from "./engine.test-fixture";
import type { BaseSchema, TableRules } from "./model";
import { parseSchema, TABLE_FIELDS_MAX } from "./schema";
import { applySchema, previewSchema } from "./schema-change";
import type { Host } from "./store";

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
        { sql: `EXPLAIN QUERY PLAN SELECT 1 FROM entries o WHERE o.returned IS NULL AND o.supplier = ?`, params: ["A"], mode: "query" },
      ]);
      const plan = explained!.data!;
      expect(plan.map((row) => row.detail).join(" ")).toContain("grids_entries_unique_open_loan");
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

    test("preview counts excess tuples; save refuses and a late conflict rolls back the schema transaction", async () => {
      const base = await fresh({});
      await base.insert(anna, "entries", { supplier: "A", number: "1" });
      const second = await base.insert(anna, "entries", { supplier: "A", number: "1" });
      const next = schema(compound);
      expect((await previewSchema(base, next)).duplicates).toEqual([
        { table: "entries", field: "supplier", fields: ["supplier", "number"], rule: "supplier_number", values: 1 },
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
