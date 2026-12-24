import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { GridsBase, importBase, verify } from "./base";
import { anna, ben, convertField, frozenClock, invoicesSchema, sampleLines } from "./engine.test-fixture";
import { MemoryHost } from "./memory-store";
import { type BaseSchema, type Field, type ListField, stored, type Table } from "./model";
import { VIEWS_PER_TABLE } from "./own";
import { tablePage } from "./page";
import { parseSchema, TABLE_FIELDS_MAX } from "./schema";
import {
  applySchema,
  continueAuditAfter,
  planSchemaChange,
  previewSchema,
  RESTORE_HEAD_SQL,
  retire,
  schemaVersions,
  unretire,
} from "./schema-change";
import { SQL_REQUEST_BYTES, SQL_TRANSACTION_STATEMENTS, schemaBatches, schemaRequestBytes } from "./schema-sql";
import { type BaseStore, GridsDbError, type Host } from "./store";

const code = async (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof GridsDbError ? e.code : Promise.reject(e)),
  );

const customers: Table = {
  name: "customer",
  label: "Kunden",
  fields: [
    { name: "name", type: "text", required: true, maxLength: 100 },
    { name: "tier", type: "select", options: ["a", "b"] },
    { name: "email", type: "text" },
  ],
  rules: {},
};
const orders: Table = {
  name: "orders",
  label: "Aufträge",
  fields: [
    { name: "customer_id", type: "reference", table: "customer", required: true },
    { name: "note", type: "text" },
  ],
  rules: {},
};
const withTables = (version: number, ...tables: Table[]): BaseSchema => ({ version, tables });
const withFields = (t: Table, fields: Field[]): Table => ({ ...t, fields });

/** Schema changes from the configuration: every step on a base with records, on every host. */
export function schemaChangeSuite(host: Host) {
  describe(`schema changes on ${host.kind}`, () => {
    let n = 0;
    const empty = () => GridsBase.create(host, `sc${n++}`, { version: 1, tables: [] }, frozenClock());
    const apply = (base: GridsBase, next: BaseSchema) =>
      applySchema(base, anna, next, { expectVersion: base.schema.version, backupName: `pre_v${base.schema.version + 1}` });
    test("schema SQL budgets: 120 table rechecks stay shallow without DDL", async () => {
      const tables: Table[] = Array.from({ length: 120 }, (_, i) => ({
        name: `dates_${i}`,
        label: "Dates",
        fields: [{ name: "date", type: "date", required: true }],
        rules: {},
      }));
      // Fixture setup is not the measured path: import an engine-built file instead of installing 120 tables over HTTP.
      const fixture = await GridsBase.create(new MemoryHost(), "many_tables", withTables(1, ...tables), frozenClock());
      const id = await fixture.insert(anna, "dates_119", { date: "2026-12-04" });
      const base = await GridsBase.open(await host.importFile(`sc${n++}`, await fixture.store.exportFile()), frozenClock());
      const next = withTables(
        1,
        ...tables.map((table) => ({ ...table, fields: table.fields.map((field) => ({ ...field, label: "Date" })) })),
      );
      expect((await previewSchema(base, next)).violations).toEqual([]);
      await apply(base, next);
      expect((await base.get("dates_119", id))?.date).toBe("2026-12-04");
    }, 60_000);
    test("schema SQL budgets: 120 read-time removals keep finalised recount shallow", async () => {
      const formulas: Field[] = Array.from({ length: 120 }, (_, i) => ({
        name: `copy_${i}`,
        type: "decimal",
        scale: 0,
        formula: { ref: "total" },
      }));
      const table: Table = {
        name: "parent",
        label: "Parent",
        fields: [
          { name: "number", type: "sequence", prefix: "N-", width: 4 },
          { name: "total", type: "refsum", table: "child", ref: "parent_id", of: "amount" },
          ...formulas,
        ],
        rules: { finalise: { sequenceField: "number" } },
      };
      const child: Table = {
        name: "child",
        label: "Child",
        fields: [
          { name: "parent_id", type: "reference", table: "parent" },
          { name: "amount", type: "integer" },
        ],
        rules: {},
      };
      const base = await GridsBase.create(host, `sc${n++}`, withTables(1, table, child), frozenClock());
      const id = await base.insert(anna, "parent", {});
      await base.insert(anna, "child", { parent_id: id, amount: 7 });
      const next = withTables(1, { ...table, fields: table.fields.slice(0, 2) }, child);
      const result = await apply(base, next);
      expect(result.backup).not.toBeNull();
      expect((await base.get("parent", id))?.total).toBe(7);
    }, 60_000);
    test("schema SQL budgets: 120 sum predicates create and enforce their final field", async () => {
      const sums: Field[] = Array.from({ length: 120 }, (_, i) => ({ name: `sum_${i}`, type: "sum", list: "items", of: "amount" }));
      const table: Table = {
        name: "sums",
        label: "Sums",
        fields: [{ name: "items", type: "list", maxItems: 10, fields: [{ name: "amount", type: "integer" }] }, ...sums],
        rules: {},
      };
      const base = await GridsBase.create(host, `sc${n++}`, withTables(1, table), frozenClock());
      const id = await base.insert(anna, "sums", { items: [{ amount: 7 }] });
      expect((await base.get("sums", id))?.sum_119).toBe(7);
      await expect(
        base.tx(anna, [{ sql: "UPDATE sums SET sum_119 = 8, revision = revision + 1 WHERE id = ?", params: [id] }]),
      ).rejects.toMatchObject({ code: "sum" });
    });
    test("schema SQL budgets: 120 row-rule predicates remain usable in preview and atomic recheck", async () => {
      const fields: Field[] = Array.from({ length: 60 }, (_, i) => ({ name: `date_${i}`, type: "date", required: true }));
      const table: Table = { name: "dates", label: "Dates", fields, rules: {} };
      const base = await GridsBase.create(host, `sc${n++}`, withTables(1, table), frozenClock());
      const id = await base.insert(anna, "dates", Object.fromEntries(fields.map((f) => [f.name, "2026-12-04"])));
      const next = withTables(1, { ...table, fields: fields.map((f) => ({ ...f, label: "Date" })) });
      expect((await previewSchema(base, next)).violations).toEqual([]);
      await apply(base, next);
      expect((await base.get("dates", id))?.date_59).toBe("2026-12-04");
    });
    test("schema SQL budgets: 120 unique predicates create and still refuse the final unique field", async () => {
      const table: Table = {
        name: "uniques",
        label: "Unique",
        fields: Array.from({ length: 120 }, (_, i) => ({ name: `key_${i}`, type: "text", unique: true })),
        rules: {},
      };
      const base = await GridsBase.create(host, `sc${n++}`, withTables(1, table), frozenClock());
      await base.insert(anna, "uniques", { key_119: "same" });
      await expect(base.insert(ben, "uniques", { key_119: "same" })).rejects.toMatchObject({ code: "unique" });
    });
    test("schema SQL budgets: 120 finalisation and reversal predicates work in writes, recheck and import verification", async () => {
      const numbers: Field[] = Array.from({ length: 120 }, (_, i) => ({ name: `amount_${i}`, type: "integer" }));
      const names = numbers.map((f) => f.name);
      const table: Table = {
        name: "ledger",
        label: "Ledger",
        fields: [
          { name: "number", type: "sequence", prefix: "N-", width: 4 },
          { name: "reverses_id", type: "reference", table: "ledger" },
          { name: "items", type: "list", maxItems: 10, fields: [{ name: "units", type: "integer" }] },
          ...numbers,
        ],
        rules: {
          finalise: { sequenceField: "number", requires: names },
          reversal: { negate: names, invert: { list: "items", column: "units" } },
        },
      };
      const base = await GridsBase.create(host, `sc${n++}`, withTables(1, table), frozenClock());
      const id = await base.insert(anna, "ledger", { ...Object.fromEntries(names.map((name) => [name, 7])), items: [{ units: 1 }] });
      await base.finalise(anna, "ledger", id, {});
      const reversal = await base.reverse(anna, "ledger", id);
      expect((await base.get("ledger", reversal))?.amount_119).toBe(-7);
      const next = withTables(1, { ...table, fields: table.fields.map((f) => ({ ...f, label: "Field" })) });
      expect((await previewSchema(base, next)).violations).toEqual([]);
      await apply(base, next);
      await verify(base);
    });
    for (const [lists, scale] of [
      [1, 0],
      [1, 6],
      [17, 6],
    ] as const) {
      test(`schema SQL budgets: ${lists} lists with 62 formula products at scale ${scale}`, async () => {
        const fields: ListField[] = [
          { name: "quantity", type: "decimal", scale: 0 },
          { name: "price", type: "money", currency: "EUR", scale },
          ...Array.from(
            { length: 62 },
            (_, i): ListField => ({
              name: `product_${i}`,
              type: "money",
              currency: "EUR",
              scale: 0,
              formula: { op: "mul", args: [{ ref: "quantity" }, { ref: "price" }] },
            }),
          ),
        ];
        const table: Table = {
          name: "wide",
          label: "Wide",
          rules: {},
          fields: Array.from({ length: lists }, (_, i) => ({ name: `lines_${i}`, type: "list", fields, maxItems: 100 })),
        };
        const schema = withTables(1, table);
        // Stored-schema parsing stays independent of SQL execution limits.
        expect(parseSchema(schema)).toEqual(schema);
        if (scale === 0) {
          const base = await GridsBase.create(host, `sc${n++}`, schema, frozenClock());
          const id = await base.insert(anna, "wide", { lines_0: [{ quantity: 1, price: 100 }] });
          const row = await base.get("wide", id);
          expect(row?.lines_0).toEqual([{ quantity: 1, price: 100, ...Object.fromEntries(fields.slice(2).map((f) => [f.name, 100])) }]);
          // A caller bypassing computation must still hit every list-column rule, including the last one.
          const bad = JSON.stringify([
            { quantity: 1, price: 100, ...Object.fromEntries(fields.slice(2).map((f) => [f.name, 100])), product_61: 99 },
          ]);
          await expect(
            base.store.transaction([
              { sql: "UPDATE grids_context SET actor = ?, now = ? WHERE id = 1", params: [ben.id, "2026-12-04T10:00:00.000Z"] },
              {
                sql: "UPDATE wide SET lines_0 = ?, revision = revision + 1, updated_by = (SELECT actor FROM grids_context), updated_at = (SELECT now FROM grids_context) WHERE id = ?",
                params: [bad, id],
              },
              { sql: "UPDATE grids_context SET actor = NULL, now = NULL WHERE id = 1" },
            ]),
          ).rejects.toMatchObject({ code: "list_lines_0", details: { field: "lines_0", row: 1 } });
          const changed = await empty();
          await apply(changed, schema);
          expect(await changed.insert(anna, "wide", { lines_0: [{ quantity: 1, price: 100 }] })).toBeGreaterThan(0);
        } else {
          let allocated = 0;
          const target: Host = {
            kind: host.kind,
            create: (name) => {
              allocated++;
              return host.create(name);
            },
            importFile: (name, file) => {
              allocated++;
              return host.importFile(name, file);
            },
          };
          const refusal = { code: "schema", message: expect.stringContaining("grids_wide_rules_ins") };
          await expect(GridsBase.create(target, `sc${n++}`, schema, frozenClock())).rejects.toMatchObject(refusal);
          expect(allocated).toBe(0);
          const base = await empty();
          const current = base.schema;
          await expect(apply(base, schema)).rejects.toMatchObject(refusal);
          expect(base.schema).toEqual(current);
          const file = Database.deserialize(await base.store.exportFile());
          try {
            // Model a supplied file: its writer can also remove the catalog's metadata guard.
            file.run("DROP TRIGGER grids_table_lifetimes_schema");
            file.run("UPDATE grids_meta SET value = ? WHERE key = 'schema'", [JSON.stringify(schema)]);
            await expect(
              importBase(target, `sc${n++}`, new Uint8Array(file.serialize()), frozenClock(), { bytes: 64 * 1024 * 1024 }),
            ).rejects.toMatchObject(refusal);
            expect(allocated).toBe(0);
          } finally {
            file.close();
          }
        }
      });
    }

    test("schema SQL budgets: private batches respect server JSON escaping as well as statement count", async () => {
      const base = await empty();
      const statements = Array.from({ length: 18 }, (_, i) => ({
        sql: "INSERT INTO grids_meta (key, value) VALUES (?, ?)",
        params: [`budget_${i}`, "&".repeat(12_000)],
      }));
      expect(schemaRequestBytes(statements)).toBeGreaterThan(SQL_REQUEST_BYTES);
      const batches = schemaBatches(statements);
      expect(batches).toHaveLength(2);
      for (const batch of batches) {
        expect(batch.length).toBeLessThanOrEqual(100);
        expect(schemaRequestBytes(batch)).toBeLessThanOrEqual(SQL_REQUEST_BYTES);
        await base.store.transaction(batch);
      }
      expect(await base.store.query("SELECT count(*) AS n FROM grids_meta WHERE key GLOB 'budget_*'")).toEqual([{ n: 18 }]);
    });

    test("schema SQL budgets: oversized schema metadata is refused before creation or atomic publication", async () => {
      const schema: BaseSchema = withTables(
        1,
        ...Array.from(
          { length: 5 },
          (_, i): Table => ({
            name: `wide_${i}`,
            label: "Wide",
            rules: {},
            fields: Array.from({ length: TABLE_FIELDS_MAX }, (_, j) => ({ name: `field_${j}`, label: "&".repeat(200), type: "text" })),
          }),
        ),
      );
      const refusal = { code: "schema", message: expect.stringContaining("storage request") };
      await expect(GridsBase.create(host, `sc${n++}`, schema, frozenClock())).rejects.toMatchObject(refusal);
      const base = await empty();
      const current = base.schema;
      await expect(apply(base, schema)).rejects.toMatchObject(refusal);
      expect(base.schema).toEqual(current);
      expect(await base.store.query("SELECT name FROM sqlite_master WHERE name LIKE 'wide_%'")).toEqual([]);
    });
    test("schema SQL budgets: an oversized atomic request refuses before allocating a destructive backup", async () => {
      const base = await GridsBase.create(host, `sc${n++}`, withTables(1, customers), frozenClock());
      let copies = 0;
      const original = base.store;
      const watched = new GridsBase(
        {
          name: original.name,
          query: (sql, params) => original.query(sql, params),
          transaction: (statements) => original.transaction(statements),
          exportFile: () => original.exportFile(),
          duplicate: (name) => {
            copies++;
            return original.duplicate(name);
          },
        },
        base.schema,
        frozenClock(),
      );
      // Each actor parameter fits a request; both occurrences together exceed the encoded transaction budget.
      const actor = { id: "&".repeat(Math.ceil(SQL_REQUEST_BYTES / 10)) };
      const next = withTables(1, { ...customers, fields: customers.fields.filter((f) => f.name !== "email") });
      await expect(applySchema(watched, actor, next, { expectVersion: 1, backupName: "too-large" })).rejects.toMatchObject({
        code: "schema",
        message: expect.stringContaining("storage request"),
      });
      expect(copies).toBe(0);
      expect(watched.schema).toEqual(base.schema);
    });
    for (const retarget of [false, true]) {
      test(`schema statement budget includes every fixed write${retarget ? " and the retarget trash guard" : ""} at the rsql cap`, async () => {
        const source: Table = {
          name: "items",
          label: "Items",
          fields: [
            { name: "name", type: "text" },
            { name: "obsolete", type: "text" },
            ...(retarget ? [{ name: "link", type: "reference" as const, table: "target_a" }] : []),
          ],
          rules: {},
        };
        const targets: Table[] = retarget ? ["target_a", "target_b"].map((name) => ({ name, label: name, fields: [], rules: {} })) : [];
        const initial = withTables(1, ...targets, source);
        const base = await GridsBase.create(host, `sc${n++}`, initial, frozenClock());
        const requested = (extra: number) =>
          withTables(
            1,
            withFields(source, [
              { name: "name", type: "text" },
              ...(retarget ? [{ name: "link", type: "reference" as const, table: "target_b" }] : []),
              ...Array.from({ length: extra }, (_, i): Field => ({ name: `extra_${i}`, type: "text" })),
            ]),
            ...targets,
          );
        const generated = planSchemaChange(base.schema, requested(1)).statements.length - 1;
        // Context open/close, migration insert/recheck and schema write use five entries.
        // A retarget adds the temporary trash-check trigger and its drop in the same transaction.
        const planned = SQL_TRANSACTION_STATEMENTS - 5 - (retarget ? 2 : 0);
        const atCap = requested(planned - generated);
        expect(planSchemaChange(base.schema, atCap).statements).toHaveLength(planned);
        expect(planSchemaChange(base.schema, atCap).destructive).toBe(true);
        expect((await previewSchema(base, atCap)).version).toBe(base.schema.version + 1);
        const transaction = base.store.transaction.bind(base.store);
        const sizes: number[] = [];
        const meter = spyOn(base.store, "transaction").mockImplementation((statements) => {
          sizes.push(statements.length);
          return transaction(statements);
        });
        try {
          await apply(base, atCap);
          expect(Math.max(...sizes)).toBe(SQL_TRANSACTION_STATEMENTS);
          expect(base.schema.tables.find((table) => table.name === source.name)!.fields).toEqual(
            atCap.tables.find((table) => table.name === source.name)!.fields,
          );
        } finally {
          meter.mockRestore();
        }

        const refused = await GridsBase.create(host, `sc${n++}`, initial, frozenClock());
        const tooLarge = requested(planned - generated + 1);
        const copy = spyOn(refused.store, "duplicate");
        try {
          expect(await code(previewSchema(refused, tooLarge))).toBe("schema");
          expect(await code(apply(refused, tooLarge))).toBe("schema");
          expect(refused.schema.version).toBe(1);
          expect(
            (await GridsBase.open(refused.store, frozenClock())).schema.tables.find((table) => table.name === source.name)!.fields,
          ).toEqual(source.fields);
          expect(copy).not.toHaveBeenCalled();
          expect(await schemaVersions(refused)).toEqual([]);
        } finally {
          copy.mockRestore();
        }
      });
    }
    /** A base with customers and orders pointing to them, the case that rules out rebuilding tables. */
    const seeded = async () => {
      const base = await empty();
      await apply(base, withTables(1, customers, orders));
      const mia = await base.insert(anna, "customer", { name: "Mia", tier: "a" });
      const tom = await base.insert(anna, "customer", { name: "Tom", tier: "b", email: "tom@example.org" });
      await base.insert(anna, "orders", { customer_id: mia, note: "12" });
      return { base, mia, tom };
    };

    test("reference retargeting replaces the foreign key and keeps valid existing values atomically", async () => {
      const { base, mia } = await seeded();
      const suppliers: Table = { ...customers, name: "supplier", label: "Suppliers" };
      const shipments: Table = {
        name: "shipment",
        label: "Shipments",
        fields: [{ name: "order_id", type: "reference", table: "orders" }],
        rules: {},
      };
      await apply(base, withTables(1, customers, suppliers, orders, shipments));
      const shipment = await base.insert(anna, "shipment", { order_id: 1 });
      const shared = await base.insert(anna, "supplier", { name: "Shared ID" });
      expect(shared).toBe(mia);
      await base.insert(anna, "supplier", { name: "Second supplier" });
      const onlyNew = await base.insert(anna, "supplier", { name: "Only new target" });
      const nextOrders = withFields(orders, [
        { name: "customer_id", type: "reference", table: "supplier", required: true },
        orders.fields[1]!,
      ]);
      const [indexBefore] = await base.store.query("SELECT rowid FROM sqlite_schema WHERE name = ?", ["grids_orders_updated_at"]);
      expect(indexBefore).toBeDefined();
      const result = await apply(base, withTables(1, customers, suppliers, nextOrders, shipments));
      const [indexAfter] = await base.store.query("SELECT rowid FROM sqlite_schema WHERE name = ?", ["grids_orders_updated_at"]);
      expect(indexAfter).toEqual(indexBefore);
      expect(result.preview.destructive).toBe(true);
      expect(result.backup).not.toBeNull();
      const [ddl] = await base.store.query("SELECT sql FROM sqlite_schema WHERE name = 'orders'");
      expect(ddl?.sql).toContain('REFERENCES "supplier"');
      expect(ddl?.sql).not.toContain('REFERENCES "customer"');
      expect((await base.get("orders", 1))?.customer_id).toBe(shared);
      expect((await base.get("shipment", shipment))?.order_id).toBe(1);
      expect(await base.insert(anna, "orders", { customer_id: onlyNew })).toBeGreaterThan(1);
      await base.delete(anna, "customer", mia);
      expect(await code(base.delete(anna, "supplier", shared))).toBe("reference");
      await verify(base);
    });

    test("reference retargeting refuses an existing value absent from the new table without a partial schema change", async () => {
      const { base } = await seeded();
      const suppliers: Table = { ...customers, name: "supplier", label: "Suppliers" };
      await apply(base, withTables(1, customers, suppliers, orders));
      const before = await base.get("orders", 1);
      const schema = base.schema;
      const nextOrders = withFields(orders, [
        { name: "customer_id", type: "reference", table: "supplier", required: true },
        orders.fields[1]!,
      ]);
      expect(await code(apply(base, withTables(1, customers, suppliers, nextOrders)))).toBe("reference");
      expect(
        await code(
          applySchema(base, anna, withTables(1, customers, suppliers, nextOrders), {
            expectVersion: schema.version,
            backupName: "without_clearing_references",
            clearFailing: true,
          }),
        ),
      ).toBe("reference");
      expect(base.schema).toEqual(schema);
      expect(await GridsBase.open(base.store, frozenClock()).then((opened) => opened.schema)).toEqual(schema);
      expect(await base.get("orders", 1)).toEqual(before);
      const [ddl] = await base.store.query("SELECT sql FROM sqlite_schema WHERE name = 'orders'");
      expect(ddl?.sql).toContain('REFERENCES "customer"');
      expect(ddl?.sql).not.toContain('REFERENCES "supplier"');
      expect(await schemaVersions(base)).toHaveLength(2);
    });

    for (const self of [false, true]) {
      test(`reference retargeting ${self ? "from" : "to"} a self reference preserves nulls and regenerates its index`, async () => {
        const supplier: Table = { ...customers, name: "supplier" };
        const source = withFields(orders, [{ name: "parent", type: "reference", table: self ? "orders" : "supplier" }]);
        const base = await GridsBase.create(host, `sc${n++}`, withTables(1, supplier, source), frozenClock());
        await base.insert(anna, "supplier", { name: "Shared ID" });
        const row = await base.insert(anna, "orders", { parent: null });
        await base.update(anna, "orders", row, { parent: row });
        const empty = await base.insert(anna, "orders", { parent: null });
        const next = withFields(source, [{ name: "parent", type: "reference", table: self ? "supplier" : "orders" }]);
        await apply(base, withTables(1, supplier, next));
        expect((await base.get("orders", row))?.parent).toBe(row);
        expect((await base.get("orders", empty))?.parent).toBeNull();
        expect(
          (await base.store.query("SELECT name FROM sqlite_schema WHERE type = 'index' AND name LIKE 'grids_orders_parent_%'")).map(
            (r) => r.name,
          ),
        ).toEqual([self ? "grids_orders_parent_ref" : "grids_orders_parent_unique"]);
        await verify(base);
      });
    }

    test("reference retarget preview reports missing IDs and self-reference duplicates", async () => {
      const { base } = await seeded();
      const supplier: Table = { ...customers, name: "supplier" };
      await apply(base, withTables(1, customers, supplier, orders));
      const external = withFields(orders, [{ name: "customer_id", type: "reference", table: "supplier" }, orders.fields[1]!]);
      expect((await previewSchema(base, withTables(1, customers, supplier, external))).references).toEqual([
        { table: "orders", field: "customer_id", target: "supplier", missing: 1 },
      ]);
      await base.insert(anna, "orders", { customer_id: 1 });
      const self = withFields(orders, [{ name: "customer_id", type: "reference", table: "orders" }, orders.fields[1]!]);
      expect((await previewSchema(base, withTables(1, customers, supplier, self))).duplicates).toEqual([
        { table: "orders", field: "customer_id", values: 1 },
      ]);
      const copy = spyOn(base.store, "duplicate");
      try {
        expect(await code(apply(base, withTables(1, customers, supplier, self)))).toBe("unique");
        expect(copy).not.toHaveBeenCalled();
      } finally {
        copy.mockRestore();
      }
    });

    for (const late of [false, true])
      test(`reference retargeting refuses a value in trash${late ? " written after preview" : ""}`, async () => {
        const { base } = await seeded();
        const supplier: Table = { ...customers, name: "supplier" };
        await apply(base, withTables(1, customers, supplier, orders));
        await base.insert(anna, "supplier", { name: "Same ID, different record" });
        const nextOrders = withFields(orders, [
          { name: "customer_id", type: "reference", table: "supplier", required: true },
          orders.fields[1]!,
        ]);
        const next = withTables(1, customers, supplier, nextOrders);
        const schema = base.schema;
        if (!late) await base.delete(anna, "orders", 1);
        const preview = await previewSchema(base, next);
        expect(preview.trashReferences).toEqual(late ? [] : [{ table: "orders", field: "customer_id", records: 1 }]);
        if (late) await base.delete(ben, "orders", 1);
        expect(await code(applySchema(base, anna, next, { expectVersion: schema.version, backupName: "retarget_trash", preview }))).toBe(
          "trash_schema",
        );
        expect(base.schema).toEqual(schema);
        expect((await base.getTrashed("orders", 1))?.record.customer_id).toBe(1);
        const [ddl] = await base.store.query("SELECT sql FROM sqlite_schema WHERE name = ?", ["orders"]);
        expect(ddl?.sql).toContain('REFERENCES "customer"');
        const row = (await base.getTrashed("orders", 1))!;
        await base.restore(anna, "orders", 1, { expectRevision: Number(row.record.revision) });
        expect((await base.get("orders", 1))?.customer_id).toBe(1);
      });

    test("reference retargeting cannot change the meaning of a finalised reference", async () => {
      const supplier: Table = { ...customers, name: "supplier" };
      const numbered = {
        ...orders,
        fields: [...orders.fields, { name: "number", type: "sequence" as const, prefix: "N-", width: 4 }],
        rules: { finalise: { sequenceField: "number" } },
      };
      const base = await GridsBase.create(host, `sc${n++}`, withTables(1, customers, supplier, numbered), frozenClock());
      const target = await base.insert(anna, "customer", { name: "Original" });
      await base.insert(anna, "supplier", { name: "Different meaning" });
      const record = await base.insert(anna, "orders", { customer_id: target });
      await base.finalise(anna, "orders", record, {});
      const next = withFields(
        numbered,
        numbered.fields.map((f) => (f.type === "reference" ? { ...f, table: "supplier" } : f)),
      );
      expect(await code(apply(base, withTables(1, customers, supplier, next)))).toBe("blocked");
      expect(base.schema.version).toBe(1);
      expect(await schemaVersions(base)).toEqual([]);
    });

    test("reference retargeting rechecks values written after its preview in the schema transaction", async () => {
      const { base } = await seeded();
      const supplier: Table = { ...customers, name: "supplier" };
      await apply(base, withTables(1, customers, supplier, orders));
      await base.insert(anna, "supplier", { name: "Shared ID" });
      const duplicate = base.store.duplicate.bind(base.store);
      const duringBackup = spyOn(base.store, "duplicate").mockImplementation(async (name) => {
        const copy = await duplicate(name);
        await base.insert(ben, "orders", { customer_id: 2 });
        return copy;
      });
      try {
        const next = withFields(orders, [{ name: "customer_id", type: "reference", table: "supplier", required: true }, orders.fields[1]!]);
        expect(await code(apply(base, withTables(1, customers, supplier, next)))).toBe("reference");
        expect(base.schema.version).toBe(3);
        expect((await base.get("orders", 2))?.customer_id).toBe(2);
        expect(await schemaVersions(base)).toHaveLength(2);
      } finally {
        duringBackup.mockRestore();
      }
    });

    for (const existingSum of [false, true]) {
      test(`refsum fills wait for a new child table with an ${existingSum ? "existing" : "absent"} side table`, async () => {
        const prior: Table = {
          name: "prior",
          label: "Prior",
          fields: [
            { name: "customer_id", type: "reference", table: "customer" },
            { name: "amount", type: "integer" },
          ],
          rules: {},
        };
        const parent: Table = {
          ...customers,
          fields: [
            ...customers.fields,
            ...(existingSum
              ? [
                  {
                    name: "prior_total",
                    type: "refsum" as const,
                    table: "prior",
                    ref: "customer_id",
                    of: "amount",
                  },
                ]
              : []),
          ],
        };
        const base = await GridsBase.create(host, `sc${n++}`, withTables(1, parent, prior), frozenClock());
        const mia = await base.insert(anna, "customer", { name: "Mia" });
        const tom = await base.insert(anna, "customer", { name: "Tom" });
        await base.insert(anna, "prior", { customer_id: mia, amount: 5 });
        const before = await base.get("customer", mia);
        const history = await base.audit("customer", mia);
        const child: Table = { ...prior, name: "payments", label: "Payments" };
        const nextParent: Table = {
          ...parent,
          fields: [
            ...parent.fields,
            {
              name: "paid_total",
              type: "refsum",
              table: child.name,
              ref: "customer_id",
              of: "amount",
            },
          ],
        };
        // Keep the existing parent first: its fill depends on a table created later in this same change.
        const next = withTables(base.schema.version, nextParent, prior, child);
        expect((await previewSchema(base, next)).violations).toEqual([]);
        await apply(base, next);
        expect(await base.get("customer", mia)).toMatchObject({ ...before, paid_total: 0 });
        expect((await base.get("customer", tom))?.paid_total).toBe(0);
        expect(await base.audit("customer", mia)).toEqual(history);
        const payment = await base.insert(anna, "payments", { customer_id: mia, amount: 7 });
        expect((await base.get("customer", mia))?.paid_total).toBe(7);
        await base.update(ben, "payments", payment, { amount: 11 });
        expect((await base.get("customer", mia))?.paid_total).toBe(11);
        await base.delete(anna, "payments", payment);
        expect((await base.get("customer", mia))?.paid_total).toBe(0);
        if (existingSum) expect((await base.get("customer", mia))?.prior_total).toBe(5);
        await verify(base);
      });
    }

    test("a formula listed before its new refsum reads the filled side column in the same change", async () => {
      const child: Table = {
        name: "payments",
        label: "Payments",
        fields: [
          { name: "customer_id", type: "reference", table: "customer" },
          { name: "amount", type: "money", currency: "EUR" },
        ],
        rules: {},
      };
      const base = await GridsBase.create(host, `sc${n++}`, withTables(1, customers, child), frozenClock());
      const mia = await base.insert(anna, "customer", { name: "Mia" });
      const payment = await base.insert(anna, "payments", { customer_id: mia, amount: 10000 });
      const before = await base.get("customer", mia);
      const history = await base.audit("customer", mia);
      const gross: Field = {
        name: "gross",
        type: "money",
        currency: "EUR",
        formula: { op: "mul", args: [{ ref: "total" }, { const: "1.19" }] },
      };
      const parent: Table = {
        ...customers,
        fields: [
          ...customers.fields,
          gross,
          { name: "total", type: "refsum", table: "payments", ref: "customer_id", of: "amount", currency: "EUR" },
        ],
      };
      const next = withTables(base.schema.version, parent, child);
      expect((await previewSchema(base, next)).violations).toEqual([]);
      await apply(base, next);
      // Formulas over refsums are read-time fields, never stored formulas or backfills.
      expect(stored(parent, gross)).toBe(false);
      const [physical] = await base.store.query("SELECT * FROM customer WHERE id = ?", [mia]);
      expect(physical).not.toHaveProperty("gross");
      expect(physical).not.toHaveProperty("total");
      expect(await base.get("customer", mia)).toMatchObject({ ...before, total: 10000, gross: 11900 });
      expect((await tablePage(base, "customer", {})).rows[0]).toMatchObject({ id: mia, total: 10000, gross: 11900 });
      expect(await base.audit("customer", mia)).toEqual(history);
      await base.update(ben, "payments", payment, { amount: 20000 });
      expect(await base.get("customer", mia)).toMatchObject({ total: 20000, gross: 23800 });
      expect((await tablePage(base, "customer", {})).rows[0]).toMatchObject({ total: 20000, gross: 23800 });
      await verify(base);
    });

    for (const field of ["paid_total", "open_total"]) {
      test(`checks refuse the non-stored field ${field} before preview or schema publication`, async () => {
        const base = await GridsBase.create(host, `sc${n++}`, invoicesSchema, frozenClock());
        const current = base.schema;
        const requested: BaseSchema = {
          ...current,
          tables: current.tables.map((t) =>
            t.name === "invoice"
              ? {
                  ...t,
                  rules: {
                    ...t.rules,
                    checks: [
                      ...(t.rules.checks ?? []),
                      {
                        name: "positive_computed",
                        message: "Total must be positive.",
                        when: { op: "gt", args: [{ op: "add", args: [{ ref: field }, { const: "0" }] }, { const: "0" }] },
                      },
                    ],
                  },
                }
              : t,
          ),
        };
        const refusal = { code: "schema", message: expect.stringContaining(field) };
        await expect(GridsBase.create(host, `sc${n++}`, requested, frozenClock())).rejects.toMatchObject(refusal);
        await expect(apply(base, requested)).rejects.toMatchObject(refusal);
        await expect(previewSchema(base, requested)).rejects.toMatchObject(refusal);
        expect(base.schema).toEqual(current);
        expect(await base.store.query("SELECT value FROM grids_meta WHERE key = 'schema'")).toEqual([{ value: JSON.stringify(current) }]);
        expect(await base.store.query("SELECT version FROM grids_migrations")).toEqual([]);
        const customer = await base.insert(anna, "customer", { name: "Mia" });
        await expect(
          base.insert(anna, "invoice", {
            customer_id: customer,
            issue_date: "2026-11-30",
            kind: "invoice",
            lines: sampleLines,
          }),
        ).resolves.toBeGreaterThan(0);
      });
    }

    test("own metadata writes use one guarded actor turn without record audit", async () => {
      const base = await empty();
      await apply(base, withTables(1, customers));
      let writes = 0;
      const store: BaseStore = {
        name: base.store.name,
        query: (sql, params) => base.store.query(sql, params),
        transaction: (statements) => {
          writes++;
          return base.store.transaction(statements);
        },
        exportFile: () => base.store.exportFile(),
        duplicate: (target) => base.store.duplicate(target),
      };
      const own = new GridsBase(store, base.schema, frozenClock());
      const result = await own.writeOwn(ben, [
        { kind: "view.create", table: "customer", name: "All", viewKind: "table", config: { visible: true } },
        { kind: "display.set", table: "customer", value: {} },
      ]);
      expect(writes).toBe(1);
      expect(result).toHaveLength(2);
      expect(result[0]!.data![0]!.id).toBe(1);
      expect(JSON.parse(String(result[0]!.data![0]!.config))).toEqual({ visible: true });
      expect(await store.query("SELECT actor, now FROM grids_context")).toEqual([{ actor: null, now: null }]);
      expect(await store.query("SELECT count(*) AS n FROM grids_meta WHERE key = 'expect'")).toEqual([{ n: 0 }]);
      expect(await store.query("SELECT count(*) AS n FROM grids_audit")).toEqual([{ n: 0 }]);
      await expect(
        own.writeOwn(anna, [
          { kind: "view.update", table: "customer", id: 1, name: "Changed", config: {} },
          { kind: "display.set", table: "missing", value: {} },
        ]),
      ).rejects.toMatchObject({ code: "not_found", message: "unknown table missing" });
      expect(await store.query("SELECT name FROM grids_views")).toEqual([{ name: "All" }]);
    });

    test("own metadata writes refuse stale schemas and retired generations before touching settings", async () => {
      const base = await empty();
      await apply(base, withTables(1, customers));
      const stale = await GridsBase.open(base.store, frozenClock());
      await apply(base, withTables(base.schema.version, { ...customers, label: "People" }));
      const write: import("./own").OwnOperation[] = [{ kind: "display.set", table: "customer", value: {} }];
      expect(await code(stale.writeOwn(anna, write))).toBe("schema_changed");
      await retire(base.store, "settings-restore");
      expect(await code(base.writeOwn(anna, write))).toBe("restoring");
      expect(await base.store.query("SELECT key FROM grids_meta WHERE key IN ('display:customer', 'expect')")).toEqual([]);
      expect(await base.store.query("SELECT actor, now FROM grids_context")).toEqual([{ actor: null, now: null }]);
    });

    test("removing a table clears its display and views without changing another table's settings", async () => {
      const { base } = await seeded();
      await base.writeOwn(anna, [
        { kind: "display.set", table: "customer", value: {} },
        { kind: "display.set", table: "orders", value: {} },
        { kind: "view.create", table: "customer", name: "Customers", viewKind: "table", config: {} },
        { kind: "view.create", table: "orders", name: "Orders", viewKind: "table", config: {} },
      ]);
      await base.store.transaction([{ sql: "INSERT INTO grids_meta (key, value) VALUES ('display:orders_archive', '{}')" }]);
      await apply(base, withTables(base.schema.version, customers));
      expect(await base.store.query("SELECT key FROM grids_meta WHERE key LIKE 'display:%' ORDER BY key")).toEqual([
        { key: "display:customer" },
        { key: "display:orders_archive" },
      ]);
      expect(await base.store.query("SELECT table_name FROM grids_views")).toEqual([{ table_name: "customer" }]);
      await apply(base, withTables(base.schema.version, customers, orders));
      expect(await base.store.query("SELECT value FROM grids_meta WHERE key = 'display:orders'")).toEqual([]);
      expect(await base.store.query("SELECT id FROM grids_views WHERE table_name = 'orders'")).toEqual([]);
    });

    test("a table keeps its bound of views in the insert itself, also for views made at the same moment", async () => {
      const { base } = await seeded();
      const view = (name: string) => ({ kind: "view.create" as const, table: "customer", name, viewKind: "table" as const, config: {} });
      const made = (result: Awaited<ReturnType<GridsBase["writeOwn"]>>) => (result[0]?.data ?? []).length;
      for (let n = 1; n < VIEWS_PER_TABLE; n++) await base.writeOwn(anna, [view(`View ${n}`)]);
      // two requests for the last place at once: one gets it, the other is told the table is full (no row)
      const both = await Promise.all([base.writeOwn(anna, [view("Eins")]), base.writeOwn(ben, [view("Zwei")])]);
      expect(both.map(made).toSorted()).toEqual([0, 1]);
      expect(made(await base.writeOwn(anna, [view("Noch eine")]))).toBe(0);
      expect(await base.store.query("SELECT count(*) AS n FROM grids_views WHERE table_name = 'customer'")).toEqual([
        { n: VIEWS_PER_TABLE },
      ]);
      // another table keeps its own bound
      expect(made(await base.writeOwn(anna, [{ ...view("Bestellungen"), table: "orders" }]))).toBe(1);
    });

    test("a destructive change reuses its locked preview with one conversion scan and one sample query", async () => {
      const { base } = await seeded();
      const statements: string[] = [];
      const store: BaseStore = {
        name: base.store.name,
        query: (sql, params) => base.store.query(sql, params),
        transaction: (batch) => {
          statements.push(...batch.map((statement) => statement.sql));
          return base.store.transaction(batch);
        },
        exportFile: () => base.store.exportFile(),
        duplicate: (target) => base.store.duplicate(target),
      };
      const watched = new GridsBase(store, base.schema, frozenClock());
      const next = withTables(base.schema.version, customers, withFields(orders, [orders.fields[0]!, { name: "note", type: "integer" }]));
      const preview = await previewSchema(watched, next);
      expect(preview.destructive).toBe(true);
      await applySchema(watched, anna, next, { expectVersion: base.schema.version, backupName: "once", preview });
      expect(statements.filter((sql) => sql.startsWith("SELECT count(*) AS rows"))).toHaveLength(1);
      expect(statements.filter((sql) => sql.startsWith('SELECT id, "note" AS value'))).toHaveLength(1);
      expect((await watched.get("orders", 1))?.note).toBe(12);
      expect(await code(applySchema(watched, anna, next, { expectVersion: watched.schema.version, backupName: "stale", preview }))).toBe(
        "changed",
      );
    });

    test("schema rechecks read changed tables only in preview and commit", async () => {
      const { base } = await seeded();
      const statements: string[] = [];
      const store: BaseStore = {
        name: base.store.name,
        query: (sql, params) => {
          statements.push(sql);
          return base.store.query(sql, params);
        },
        transaction: (batch) => {
          statements.push(...batch.map((statement) => statement.sql));
          return base.store.transaction(batch);
        },
        exportFile: () => base.store.exportFile(),
        duplicate: (target) => base.store.duplicate(target),
      };
      const watched = new GridsBase(store, base.schema, frozenClock());
      const changed = withFields(
        customers,
        customers.fields.map((field) => (field.name === "name" ? { ...field, maxLength: 99 } : field)),
      );
      const next = withTables(base.schema.version, changed, orders);
      expect((await previewSchema(watched, next)).violations).toEqual([]);
      expect(statements.some((sql) => sql.includes('FROM "customer" r WHERE'))).toBe(true);
      expect(statements.some((sql) => sql.includes('FROM "orders" r WHERE'))).toBe(false);
      statements.length = 0;
      await apply(watched, next);
      expect(statements.some((sql) => sql.includes('FROM "customer" r WHERE'))).toBe(true);
      expect(statements.some((sql) => sql.includes('FROM "orders" r WHERE'))).toBe(false);
    });

    test("tables come into an empty base and enforce their rules at once", async () => {
      const base = await empty();
      const result = await apply(base, withTables(1, customers));
      expect(result.version).toBe(2);
      expect(await code(base.insert(anna, "customer", { tier: "a" }))).toBe("required");
      expect(await code(base.insert(anna, "customer", { name: "x", tier: "z" }))).toBe("check");
      expect(await code(base.insert(anna, "customer", { name: "Mia", tier: "a" }))).toBe("ok");
      const versions = await schemaVersions(base);
      expect(versions[0]!.version).toBe(2);
    });

    const ledger: Table = {
      name: "entry",
      label: "Entry",
      rules: {},
      fields: [
        { name: "number", type: "sequence", prefix: "N-", width: 4 },
        { name: "alternate", type: "sequence", prefix: "A-", width: 4 },
        { name: "amount", type: "integer" },
        { name: "document", type: "file" },
        { name: "items", type: "list", maxItems: 10, fields: [{ name: "units", type: "integer" }] },
        { name: "reverses_id", type: "reference", table: "entry" },
      ],
    };
    test("enabling finalisation previews existing records as drafts before the state column exists", async () => {
      const base = await empty();
      await apply(base, withTables(base.schema.version, ledger));
      const id = await base.insert(anna, "entry", { amount: 0 });
      const finalisable: Table = {
        ...ledger,
        rules: {
          finalise: { sequenceField: "number" },
          checks: [
            {
              name: "positive",
              message: "A final amount is positive.",
              when: { op: "or", args: [{ op: "draft" }, { op: "gt", args: [{ ref: "amount" }, { const: "0" }] }] },
            },
          ],
        },
      };
      const next = withTables(base.schema.version, finalisable);
      expect((await previewSchema(base, next)).violations).toEqual([]);
      await apply(base, next);
      expect((await base.get("entry", id))!.state).toBe("draft");
      expect(await code(base.finalise(anna, "entry", id, {}))).toBe("check");
      await base.finalise(anna, "entry", id, { amount: 1 });
      expect((await base.get("entry", id))!.number).toBe("N-0001");
    });

    test("enabling finalisation reports existing number values with the same IDs the commit refuses", async () => {
      const base = await empty();
      await apply(base, withTables(base.schema.version, ledger));
      const id = await base.insert(anna, "entry", { number: "N-0042" });
      await base.insert(anna, "entry", { amount: 1 });
      const before = await base.get("entry", id);
      const next = withTables(base.schema.version, { ...ledger, rules: { finalise: { sequenceField: "number" } } });
      expect((await previewSchema(base, next)).violations).toEqual([{ table: "entry", rows: 1, ids: [id] }]);
      expect(await code(apply(base, next))).toBe("schema_rows");
      expect(await base.get("entry", id)).toEqual(before);
      expect(base.schema.version).toBe(2);
    });

    test("new finalisation requirements reject existing final records and number-field changes preserve the sequence", async () => {
      const base = await empty();
      const finalisable: Table = { ...ledger, rules: { finalise: { sequenceField: "number" } } };
      await apply(base, withTables(base.schema.version, finalisable));
      const id = await base.insert(anna, "entry", { amount: 1 });
      await base.finalise(anna, "entry", id, {});
      const before = await base.get("entry", id);
      const required: Table = { ...finalisable, rules: { finalise: { sequenceField: "number", requires: ["document"] } } };
      const next = withTables(base.schema.version, required);
      expect((await previewSchema(base, next)).violations).toEqual([{ table: "entry", rows: 1, ids: [id] }]);
      expect(await code(apply(base, next))).toBe("schema_rows");
      const switched: Table = { ...finalisable, rules: { finalise: { sequenceField: "alternate" } } };
      expect(await code(apply(base, withTables(base.schema.version, switched)))).toBe("schema");
      expect(await base.get("entry", id)).toEqual(before);
      expect(await base.nextNumber("entry")).toBe("N-0002");
    });

    test("a new reversal rule checks links and amounts already stored before installing triggers", async () => {
      const base = await empty();
      const finalisable: Table = { ...ledger, rules: { finalise: { sequenceField: "number" } } };
      await apply(base, withTables(base.schema.version, finalisable));
      const original = await base.insert(anna, "entry", { amount: 1 });
      await base.finalise(anna, "entry", original, {});
      const draft = await base.insert(anna, "entry", { amount: 2, reverses_id: original });
      const rules = { ...finalisable.rules, reversal: { negate: ["amount"], invert: { list: "items", column: "units" } } };
      const next = withTables(base.schema.version, { ...finalisable, rules });
      expect((await previewSchema(base, next)).violations).toEqual([{ table: "entry", rows: 1, ids: [draft] }]);
      expect(await code(apply(base, next))).toBe("schema_rows");
      expect((await base.get("entry", draft))!.amount).toBe(2);
    });

    test("a record finalised after a rule preview is checked again inside the schema transaction", async () => {
      const base = await empty();
      const finalisable: Table = { ...ledger, rules: { finalise: { sequenceField: "number" } } };
      await apply(base, withTables(base.schema.version, finalisable));
      const id = await base.insert(anna, "entry", { amount: 1 });
      let raced = false;
      const store: BaseStore = {
        name: base.store.name,
        query: (sql, params) => base.store.query(sql, params),
        exportFile: () => base.store.exportFile(),
        duplicate: (target) => base.store.duplicate(target),
        transaction: async (statements) => {
          if (!raced && statements.some((st) => st.sql.startsWith("INSERT INTO grids_migrations"))) {
            raced = true;
            await base.finalise(ben, "entry", id, {});
          }
          return base.store.transaction(statements);
        },
      };
      const racing = new GridsBase(store, base.schema, frozenClock());
      const next = withTables(base.schema.version, {
        ...finalisable,
        rules: {
          finalise: { sequenceField: "number", requires: ["document"] },
        },
      });
      expect((await previewSchema(racing, next)).violations).toEqual([]);
      expect(await code(apply(racing, next))).toBe("schema_rows");
      expect(raced).toBe(true);
      expect((await GridsBase.open(base.store, frozenClock())).schema).toEqual(base.schema);
      expect((await base.get("entry", id))!.state).toBe("final");
    });

    for (const recreate of [false, true])
      test(`record IDs retain their history after ${recreate ? "recreating a table" : "deleting its highest record"}`, async () => {
        const base = await empty();
        await apply(base, withTables(base.schema.version, customers));
        const first = await base.insert(anna, "customer", { name: "Mia" });
        if (recreate) {
          await apply(base, withTables(base.schema.version));
          await apply(base, withTables(base.schema.version, customers));
        } else await base.delete(anna, "customer", first);
        const history = await base.audit("customer", first);
        const second = await base.insert(ben, "customer", { name: "Tom" });
        expect(second).toBeGreaterThan(first);
        expect(await base.audit("customer", first)).toEqual(history);
        expect(await base.audit("customer", second)).toHaveLength(1);
        expect(JSON.parse(String((await base.audit("customer", second))[0]!.after))).toMatchObject({ name: "Tom" });
      });

    test("rules of a table others point to change without rebuilding it", async () => {
      const { base, mia } = await seeded();
      const more = withFields(customers, [
        { name: "name", type: "text", required: true, maxLength: 3 },
        { name: "tier", type: "select", options: ["a", "b", "c"] },
        { name: "email", type: "text" },
      ]);
      await apply(base, withTables(base.schema.version, more, orders));
      expect(await code(base.insert(anna, "customer", { name: "Ida", tier: "c" }))).toBe("ok");
      expect(await code(base.insert(anna, "customer", { name: "Ida Lang", tier: "c" }))).toBe("check");
      // Orders still point to their customers.
      expect((await base.get("orders", 1))!.customer_id).toBe(mia);
    });

    test("a change the stored records would break is shown first and refused", async () => {
      const { base } = await seeded();
      const fewer = withFields(customers, [
        { name: "name", type: "text", required: true, maxLength: 100 },
        { name: "tier", type: "select", options: ["a"] },
        { name: "email", type: "text" },
      ]);
      const preview = await previewSchema(base, withTables(base.schema.version, fewer, orders));
      expect(preview.violations).toEqual([{ table: "customer", rows: 1, ids: [2] }]);
      expect(await code(apply(base, withTables(base.schema.version, fewer, orders)))).toBe("schema_rows");
      const required = withFields(customers, [...customers.fields, { name: "phone", type: "text", required: true }]);
      expect((await previewSchema(base, withTables(base.schema.version, required, orders))).violations[0]!.rows).toBe(2);
      expect(await code(apply(base, withTables(base.schema.version, required, orders)))).toBe("schema_rows");
      const unique = withFields(customers, [customers.fields[0]!, customers.fields[1]!, { name: "email", type: "text", unique: true }]);
      await base.update(anna, "customer", 1, { email: "tom@example.org" });
      expect((await previewSchema(base, withTables(base.schema.version, unique, orders))).duplicates).toEqual([
        { table: "customer", field: "email", values: 1 },
      ]);
      expect(await code(apply(base, withTables(base.schema.version, unique, orders)))).toBe("unique");
    });

    test("fields come and go; removing one takes a backup first", async () => {
      const { base } = await seeded();
      const added = withFields(customers, [...customers.fields, { name: "phone", type: "text" }]);
      await apply(base, withTables(base.schema.version, added, orders));
      await base.update(ben, "customer", 1, { phone: "0711" });
      expect((await base.get("customer", 1))!.phone).toBe("0711");
      const removed = await apply(base, withTables(base.schema.version, customers, orders));
      expect(removed.backup).not.toBeNull();
      expect((await base.get("customer", 1))!.phone).toBeUndefined();
      expect(removed.preview.destructive).toBe(true);
    });

    test("a text field becomes a number through the preview's conversion", async () => {
      const { base } = await seeded();
      const retyped = withFields(orders, [orders.fields[0]!, { name: "note", type: "decimal", scale: 2 }]);
      const preview = await previewSchema(base, withTables(base.schema.version, customers, retyped));
      expect(preview.conversions[0]).toMatchObject({ field: "note", convertible: 1, failingCount: 0 });
      await apply(base, withTables(base.schema.version, customers, retyped));
      expect((await base.get("orders", 1))!.note).toBe(1200);
    });

    test("values that do not convert refuse the change, or become empty when the person says so", async () => {
      const { base, mia } = await seeded();
      const id = await base.insert(anna, "orders", { customer_id: mia, note: "zwölf" });
      const retyped = withFields(orders, [orders.fields[0]!, { name: "note", type: "decimal", scale: 2 }]);
      const next = withTables(base.schema.version, customers, retyped);
      expect((await previewSchema(base, next)).conversions[0]).toMatchObject({ convertible: 1, failingCount: 1 });
      expect(await code(apply(base, next))).toBe("conversion");
      await applySchema(base, anna, next, { expectVersion: base.schema.version, backupName: "pre", clearFailing: true });
      expect((await base.get("orders", 1))!.note).toBe(1200);
      expect((await base.get("orders", id))!.note).toBeNull();
    });

    test("computed fields added to stored records get their values; on finalised records they are refused", async () => {
      const base = await GridsBase.create(host, `sc${n++}`, invoicesSchema, frozenClock());
      const customer = await base.insert(anna, "customer", { name: "Mia" });
      const id = await base.insert(anna, "invoice", {
        customer_id: customer,
        issue_date: "2026-11-30",
        kind: "invoice",
        lines: sampleLines,
      });
      const invoice = base.schema.tables.find((t) => t.name === "invoice")!;
      const withCount: Table = {
        ...invoice,
        fields: [
          ...invoice.fields,
          { name: "net_twice", type: "money", currency: "EUR", formula: { op: "mul", args: [{ ref: "net_total" }, { const: "2" }] } },
        ],
      };
      const next = { ...base.schema, tables: base.schema.tables.map((t) => (t.name === "invoice" ? withCount : t)) };
      await applySchema(base, anna, next, { expectVersion: base.schema.version, backupName: "pre" });
      expect((await base.get("invoice", id))!.net_twice).toBe(43464);
      await base.finalise(ben, "invoice", id, { vat_total: 4055, gross_total: 25787, pdf: "file:a", einvoice: "file:b" });
      const again: Table = {
        ...withCount,
        fields: [
          ...withCount.fields,
          { name: "net_half", type: "money", currency: "EUR", formula: { op: "div", args: [{ ref: "net_total" }, { const: "2" }] } },
        ],
      };
      const later = { ...base.schema, tables: base.schema.tables.map((t) => (t.name === "invoice" ? again : t)) };
      expect((await previewSchema(base, later)).blocked[0]).toMatchObject({ table: "invoice", field: "net_half", finalised: 1 });
      expect(await code(applySchema(base, anna, later, { expectVersion: base.schema.version, backupName: "pre2" }))).toBe("blocked");
    });

    test("Langtext, Ja/Nein, a moment in time and an app object store what they promise", async () => {
      const base = await empty();
      const note: Table = {
        name: "visit",
        label: "Besuche",
        record: "Besuch",
        fields: [
          { name: "report", type: "longtext" },
          { name: "done", type: "boolean" },
          { name: "at", type: "date", time: true },
          { name: "mail", type: "app", app: "mail" },
        ],
        rules: {},
      };
      await apply(base, withTables(1, note));
      const id = await base.insert(anna, "visit", { report: "x".repeat(5000), done: true, at: "2026-11-30T09:15:00Z", mail: "mail:42" });
      expect(await base.get("visit", id)).toMatchObject({ done: true, at: "2026-11-30T09:15:00Z", mail: "mail:42" });
      // Grids refuses a number for Ja/Nein itself; the base refuses it from SQL that does not come from Grids.
      expect(await code(base.insert(anna, "visit", { done: 2 }))).toBe("value");
      expect(await code(base.tx(anna, [{ sql: "INSERT INTO visit (done) VALUES (2)" }]))).toBe("check");
      expect(await code(base.insert(anna, "visit", { at: "2026-11-30" }))).toBe("check");
      expect(await code(base.insert(anna, "visit", { at: "2026-11-30T09:15:00+01:00" }))).toBe("check");
      expect((await base.get("visit", await base.insert(anna, "visit", { done: false })))!.done).toBe(false);
    });

    test("audit changes continue above a restore floor, including a multi-row type conversion", async () => {
      const base = await empty();
      const table: Table = { name: "meter", label: "Meter", fields: [{ name: "value", type: "text" }], rules: {} };
      await apply(base, withTables(base.schema.version, table));
      await base.insert(anna, "meter", { value: "12" });
      await base.insert(anna, "meter", { value: "34" });
      await continueAuditAfter(base.store, 50, 0);
      await base.insert(anna, "meter", { value: "56" });
      await continueAuditAfter(base.store, 100, 0);
      await apply(base, withTables(base.schema.version, withFields(table, [{ name: "value", type: "integer" }])));
      expect((await base.store.query("SELECT id FROM grids_audit ORDER BY id")).map((row) => row.id)).toEqual([1, 2, 51, 101, 102, 103]);
    });

    test("the restore head seeks audit table prefixes and record maxima through their index", async () => {
      const { base } = await seeded();
      await base.store.transaction([
        {
          sql: "INSERT INTO grids_audit (id, at, actor, table_name, row_id, op) VALUES (10, ?, ?, 'removed_a', 900, 'delete'), (11, ?, ?, 'removed_b', 700, 'delete')",
          params: [frozenClock()(), anna.id, frozenClock()(), anna.id],
        },
      ]);
      expect(await base.store.query(RESTORE_HEAD_SQL)).toEqual([{ id: 11, record_id: 900 }]);
      // rsql's SELECT-only read route refuses EXPLAIN; its transaction query mode returns the plan.
      const [explained] = await base.store.transaction([{ sql: `EXPLAIN QUERY PLAN ${RESTORE_HEAD_SQL}`, mode: "query" }]);
      const plan = explained!.data!.map((row) => String(row.detail)).join("\n");
      expect(plan).not.toMatch(/SCAN grids_audit\b/);
      expect(plan).toContain("USING COVERING INDEX grids_audit_row (table_name>?)");
      expect(plan).toContain("USING COVERING INDEX grids_audit_row (table_name=?)");
    });

    test("a restore carries the current record floor into a file without audit or a floor", async () => {
      const current = await GridsBase.create(host, `sc${n++}`, withTables(1, customers), frozenClock());
      const next = await GridsBase.create(host, `sc${n++}`, withTables(1, customers), frozenClock());
      await continueAuditAfter(current.store, 50, 100);
      expect(await next.store.query("SELECT id FROM grids_audit")).toEqual([]);
      expect(await next.store.query("SELECT value FROM grids_meta WHERE key = 'record_floor'")).toEqual([]);
      const [head] = await current.store.query(RESTORE_HEAD_SQL);
      expect(head).toEqual({ id: 50, record_id: 100 });
      await continueAuditAfter(next.store, Number(head!.id), Number(head!.record_id));
      const stamps =
        "(SELECT now FROM grids_context), (SELECT actor FROM grids_context), (SELECT now FROM grids_context), (SELECT actor FROM grids_context)";
      const explicit = {
        sql: `INSERT INTO customer (id, name, created_at, created_by, updated_at, updated_by) VALUES (?, 'From Tx', ${stamps})`,
        params: [100],
      };
      const automatic = {
        sql: `INSERT INTO customer (name, created_at, created_by, updated_at, updated_by) VALUES ('From Tx', ${stamps})`,
      };
      const snapshot = () =>
        Promise.all([
          next.store.query("SELECT id, name FROM customer ORDER BY id"),
          next.store.query("SELECT id, row_id, actor, op, before, after FROM grids_audit ORDER BY id"),
          next.store.query("SELECT key, value FROM grids_meta ORDER BY key"),
          next.store.query("SELECT actor, now FROM grids_context"),
        ]);
      const before = await snapshot();
      for (const statement of [explicit, automatic]) {
        expect(await code(next.tx(ben, [statement]))).toBe("record_id");
        expect(await snapshot()).toEqual(before);
      }
      // The refusal also rolls back preceding writes and their audit, not only the refused row.
      expect(await code(next.tx(ben, [{ ...explicit, params: [101] }, explicit]))).toBe("record_id");
      expect(await snapshot()).toEqual(before);
      await continueAuditAfter(next.store, Number(head!.id), 0);
      expect(await snapshot()).toEqual(before);
      expect(await code(next.tx(ben, [explicit]))).toBe("record_id");
      expect(await snapshot()).toEqual(before);

      await next.tx(ben, [{ ...explicit, params: [101] }]);
      expect(await next.insert(anna, "customer", { name: "After restore" })).toBe(102);
      await next.tx(ben, [automatic]);
      expect(await next.get("customer", 101)).toMatchObject({ name: "From Tx", created_by: ben.id });
      expect(await next.get("customer", 103)).toMatchObject({ name: "From Tx", created_by: ben.id });
      expect(await next.store.query("SELECT id, row_id, actor FROM grids_audit ORDER BY id")).toEqual([
        { id: 51, row_id: 101, actor: ben.id },
        { id: 52, row_id: 102, actor: anna.id },
        { id: 53, row_id: 103, actor: ben.id },
      ]);
      expect(await next.store.query("SELECT actor, now FROM grids_context")).toEqual([{ actor: null, now: null }]);
    });

    test("record reservations survive lower restore floors, import and copy, including caller transactions", async () => {
      const base = await empty();
      await apply(base, withTables(base.schema.version, customers));
      await continueAuditAfter(base.store, 50, 100);
      await continueAuditAfter(base.store, 50, 0);
      const imported = await importBase(host, `sc${n++}`, await base.store.exportFile(), frozenClock(), { bytes: 64 * 1024 * 1024 });
      const copied = await GridsBase.open(await base.store.duplicate(`reserved${n++}`), frozenClock());
      const stamps =
        "(SELECT now FROM grids_context), (SELECT actor FROM grids_context), (SELECT now FROM grids_context), (SELECT actor FROM grids_context)";
      for (const next of [imported, copied]) {
        const explicit = {
          sql: `INSERT INTO customer (id, name, created_at, created_by, updated_at, updated_by) VALUES (?, 'From Tx', ${stamps})`,
          params: [100],
        };
        const automatic = {
          sql: `INSERT INTO customer (name, created_at, created_by, updated_at, updated_by) VALUES ('From Tx', ${stamps})`,
        };
        expect(await code(next.tx(ben, [explicit]))).toBe("record_id");
        expect(await code(next.tx(ben, [automatic]))).toBe("record_id");
        expect(await next.store.query("SELECT id FROM grids_audit")).toEqual([]);
        expect(await next.store.query("SELECT actor, now FROM grids_context")).toEqual([{ actor: null, now: null }]);
        expect(await next.insert(anna, "customer", { name: "New identity" })).toBe(101);
        const concurrent = await Promise.all([
          next.insert(anna, "customer", { name: "Concurrent A" }),
          next.insert(ben, "customer", { name: "Concurrent B" }),
        ]);
        expect(concurrent.toSorted()).toEqual([102, 103]);
        await next.tx(ben, [{ ...explicit, params: [104] }]);
        expect(await next.get("customer", 104)).toMatchObject({ name: "From Tx", created_by: ben.id });
        expect(await next.audit("customer", 1)).toEqual([]);
        expect(await next.audit("customer", 100)).toEqual([]);
        expect(await code(next.tx(ben, [explicit]))).toBe("record_id");
        expect(await code(next.tx(ben, [{ ...explicit, params: [104] }]))).toBe("unique");
      }
    });

    test("audit changes continue above a restore floor when a schema conversion writes first", async () => {
      const base = await empty();
      await apply(
        base,
        withTables(base.schema.version, { name: "meter", label: "Meter", fields: [{ name: "value", type: "text" }], rules: {} }),
      );
      await base.insert(anna, "meter", { value: "12" });
      await base.insert(anna, "meter", { value: "34" });
      await continueAuditAfter(base.store, 50, 0);
      await convertField(
        base,
        anna,
        { op: "change_type", table: "meter", field: "value", to: { name: "value", type: "integer" } },
        {
          backupName: "pre_floor",
        },
      );
      expect((await base.store.query("SELECT id FROM grids_audit ORDER BY id")).map((row) => row.id)).toEqual([1, 2, 51, 52]);
    });

    test("a retired generation refuses every write and does not open; only its own restore or the lock holder lets it go", async () => {
      const { base, mia } = await seeded();
      expect(await retire(base.store, "r1")).toBe(true);
      expect(await retire(base.store, "r2")).toBe(false);
      expect(await code(base.insert(anna, "customer", { name: "Ida" }))).toBe("restoring");
      expect(await code(base.update(anna, "customer", mia, { tier: "b" }))).toBe("restoring");
      expect(
        await code(
          apply(base, withTables(base.schema.version, withFields(customers, [...customers.fields, { name: "x", type: "text" }]), orders)),
        ),
      ).toBe("restoring");
      expect((await base.get("customer", mia))!.tier).toBe("a");
      expect(await code(GridsBase.open(base.store, frozenClock()))).toBe("moved");
      // Another restore's token lets nothing go; the own one, or no token (the lock holder's recovery), does.
      await unretire(base.store, "r2");
      expect(await code(base.insert(anna, "customer", { name: "Ida" }))).toBe("restoring");
      await unretire(base.store, "r1");
      expect(await code(base.insert(anna, "customer", { name: "Ida" }))).toBe("ok");
      await retire(base.store, "r3");
      await unretire(base.store);
      expect(await code(base.insert(anna, "customer", { name: "Ole" }))).toBe("ok");
    });

    test("a number keeps its places: changing them would read every stored value wrongly, so it is refused", async () => {
      const prices: Table = {
        name: "price",
        label: "Preise",
        fields: [
          { name: "amount", type: "decimal", scale: 2 },
          { name: "lines", type: "list", maxItems: 10, fields: [{ name: "qty", type: "decimal", scale: 3 }] },
        ],
        rules: {},
      };
      const base = await empty();
      await apply(base, withTables(1, prices));
      await base.insert(anna, "price", { amount: 1234, lines: [{ qty: 1500 }] });
      const wider = withFields(prices, [{ name: "amount", type: "decimal", scale: 3 }, prices.fields[1]!]);
      expect(await code(apply(base, withTables(base.schema.version, wider)))).toBe("schema");
      const column = withFields(prices, [
        prices.fields[0]!,
        { name: "lines", type: "list", maxItems: 10, fields: [{ name: "qty", type: "decimal", scale: 2 }] },
      ]);
      expect(await code(apply(base, withTables(base.schema.version, column)))).toBe("schema");
      // A label is no number: it changes freely.
      const relabelled = withFields(prices, [{ name: "amount", label: "Betrag", type: "decimal", scale: 2 }, prices.fields[1]!]);
      expect(await code(apply(base, withTables(base.schema.version, relabelled)))).toBe("ok");
      expect((await base.get("price", 1))!.amount).toBe(1234);
    });

    test("money keeps its currency, also in a list column; a removed list column takes a backup and respects finalised lists", async () => {
      const base = await GridsBase.create(host, `sc${n++}`, invoicesSchema, frozenClock());
      const customer = await base.insert(anna, "customer", { name: "Mia" });
      const id = await base.insert(anna, "invoice", {
        customer_id: customer,
        issue_date: "2026-11-30",
        kind: "invoice",
        lines: sampleLines,
      });
      const invoice = base.schema.tables.find((t) => t.name === "invoice")!;
      const swap = (fields: Field[]) => ({
        ...base.schema,
        tables: base.schema.tables.map((t) => (t.name === "invoice" ? { ...invoice, fields } : t)),
      });
      const money = invoice.fields.find((f) => f.type === "money" && !("formula" in f && f.formula))!;
      const inUsd = invoice.fields.map((f) => (f === money ? { ...money, currency: "USD" } : f));
      expect(await code(applySchema(base, anna, swap(inUsd), { expectVersion: base.schema.version, backupName: "usd" }))).toBe("schema");
      const lines = invoice.fields.find((f) => f.type === "list")!;
      if (lines.type !== "list") throw new Error("invoice lines");
      const moneyColumn = lines.fields.find((x) => x.type === "money")!;
      const columnInUsd = invoice.fields.map((f) =>
        f === lines ? { ...lines, fields: lines.fields.map((x) => (x === moneyColumn ? { ...moneyColumn, currency: "USD" } : x)) } : f,
      );
      expect(await code(applySchema(base, anna, swap(columnInUsd), { expectVersion: base.schema.version, backupName: "usd2" }))).toBe(
        "schema",
      );
      // A column nothing computes from goes with a backup; once a list is finalised, it is blocked.
      const spare = lines.fields.find((x) => x.name === "vat_rate")!;
      const without = invoice.fields.map((f) => (f === lines ? { ...lines, fields: lines.fields.filter((x) => x !== spare) } : f));
      const preview = await previewSchema(base, swap(without));
      expect(preview.destructive).toBe(true);
      await base.finalise(ben, "invoice", id, { vat_total: 4055, gross_total: 25787, pdf: "file:a", einvoice: "file:b" });
      expect((await previewSchema(base, swap(without))).blocked[0]).toMatchObject({ table: "invoice", field: lines.name });
    });

    test("the values of a removed list column leave every stored row, and a later column of its name starts empty", async () => {
      const base = await empty();
      const list = (...fields: ListField[]): Table => ({
        ...customers,
        fields: [...customers.fields, { name: "lines", type: "list", maxItems: 10, search: ["label"], fields }],
      });
      const label: ListField = { name: "label", type: "text" };
      const rate: ListField = { name: "rate", type: "integer" };
      const place: ListField = { name: "place", type: "text" };
      await apply(base, withTables(1, list(label, rate, place)));
      const lines = Array.from({ length: 10 }, (_, at) => ({ label: `L${at}`, rate: at, ...(at % 2 ? { place: "Halle" } : {}) }));
      const filled = await base.insert(anna, "customer", { name: "Mia", lines });
      const blank = await base.insert(anna, "customer", { name: "Ben" });
      await apply(base, withTables(2, list(label)));
      const kept = lines.map((line) => ({ label: line.label }));
      expect((await base.get("customer", filled))?.lines).toEqual(kept);
      expect((await base.get("customer", blank))?.lines).toEqual([]);
      await apply(base, withTables(3, list(label, rate, place)));
      expect((await base.get("customer", filled))?.lines).toEqual(kept);
      // the rules are back: the record takes a value of the new column, and only one of its kind
      await base.update(anna, "customer", filled, { lines: [{ label: "L0", rate: 7 }] });
      expect(await code(base.update(anna, "customer", filled, { lines: [{ label: "L0", rate: "viel" }] }))).not.toBe("ok");
      await verify(base);
    });

    test("the values of a removed field or list column leave the trash too, so a restored record brings none into a later field", async () => {
      const base = await empty();
      const bytes = new Uint8Array([1, 2]);
      const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      await base.stageFileChunk(anna, { sha256, n: 0, bytes, maxBytes: 2 });
      const { uploadId } = (await base.readFileUpload(sha256))!;
      await base.publishFile(anna, { uploadId, sha256, type: "application/pdf", size: 2, chunks: 1 });
      const place: Field = { name: "place", type: "text" };
      const plan: Field = { name: "plan", type: "file" };
      const label: ListField = { name: "label", type: "text" };
      const rate: ListField = { name: "rate", type: "integer" };
      const table = (fields: Field[], ...columns: ListField[]): Table => ({
        ...customers,
        fields: [...customers.fields, ...fields, { name: "lines", type: "list", maxItems: 10, fields: columns }],
      });
      await apply(base, withTables(1, table([place, plan], label, rate), orders));
      const lines = Array.from({ length: 10 }, (_, at) => ({ label: `L${at}`, ...(at % 2 ? { rate: at } : {}) }));
      const filled = await base.insert(anna, "customer", { name: "Mia", place: "Halle", plan: `file:${sha256}:plan.pdf`, lines });
      const blank = await base.insert(anna, "customer", { name: "Ben" });
      for (const id of [filled, blank]) await base.delete(anna, "customer", id);
      const before = (await base.getTrashed("customer", filled))!;
      const refs = () => base.store.query("SELECT sha256 FROM grids_file_trash_refs");
      expect(await refs()).toEqual([{ sha256 }]);

      await apply(base, withTables(base.schema.version, table([], label), orders));
      const kept = lines.map((line) => ({ label: line.label }));
      const { place: _place, plan: _plan, ...rest } = before.record;
      // everything else of the trashed record stays: its other values, its revision and who deleted it when
      expect(await base.getTrashed("customer", filled)).toEqual({ ...before, record: { ...rest, lines: kept } });
      expect((await base.getTrashed("customer", blank))!.record.lines).toEqual([]);
      expect(await refs()).toEqual([]);
      // the guard is back: nobody edits a trashed record
      await expect(base.store.transaction([{ sql: "UPDATE grids_trash SET record = record" }])).rejects.toMatchObject({ code: "trash" });

      await apply(base, withTables(base.schema.version, table([place, plan], label, rate), orders));
      for (const id of [filled, blank]) await base.restore(anna, "customer", id, { expectRevision: before.record.revision as number });
      expect(await base.get("customer", filled)).toMatchObject({ name: "Mia", place: null, plan: null, lines: kept });
      expect(await base.get("customer", blank)).toMatchObject({ name: "Ben", place: null, lines: [] });
      await verify(base);
    });

    test("an empty table that finalises can be removed; its running number goes with it", async () => {
      const receipts: Table = {
        name: "receipt",
        label: "Belege",
        fields: [
          { name: "no", type: "sequence", prefix: "B-", width: 4 },
          { name: "title", type: "text" },
        ],
        rules: { finalise: { sequenceField: "no" } },
      };
      const base = await empty();
      await apply(base, withTables(1, receipts));
      expect(await code(apply(base, withTables(base.schema.version)))).toBe("ok");
      expect(base.schema.tables).toEqual([]);
      // The guard against deleting running numbers is back for every other write.
      expect(await base.store.query("SELECT count(*) AS n FROM sqlite_master WHERE name = 'grids_sequences_keep'")).toEqual([{ n: 1 }]);
    });

    test("a write built from an older schema is refused by the base, also from another process", async () => {
      const { base } = await seeded();
      const stale = await GridsBase.open(base.store, frozenClock());
      await apply(
        base,
        withTables(base.schema.version, withFields(customers, [...customers.fields, { name: "phone", type: "text" }]), orders),
      );
      expect(await code(stale.insert(anna, "customer", { name: "Ida" }))).toBe("schema_changed");
      expect(await code(base.insert(anna, "customer", { name: "Ida", phone: "0711" }))).toBe("ok");
      // The marker a write leaves is gone afterwards: a schema change and the next write run as before.
      expect(await base.store.query("SELECT count(*) AS n FROM grids_meta WHERE key = 'expect'")).toEqual([{ n: 0 }]);
    });

    test("a base made before the schema guard gets it when it is opened, before its first write", async () => {
      const { base } = await seeded();
      await base.store.transaction([{ sql: "DROP TRIGGER grids_context_schema" }]);
      const stale = await GridsBase.open(base.store, frozenClock());
      expect(await base.store.query("SELECT count(*) AS n FROM sqlite_master WHERE name = 'grids_context_schema'")).toEqual([{ n: 1 }]);
      await apply(
        base,
        withTables(base.schema.version, withFields(customers, [...customers.fields, { name: "phone", type: "text" }]), orders),
      );
      expect(await code(stale.insert(anna, "customer", { name: "Ida" }))).toBe("schema_changed");
      // Opening a base that has it changes nothing.
      await GridsBase.open(base.store, frozenClock());
      expect(await base.store.query("SELECT count(*) AS n FROM sqlite_master WHERE name = 'grids_context_schema'")).toEqual([{ n: 1 }]);
    });

    test("a change based on an older schema is refused", async () => {
      const { base } = await seeded();
      const stale = base.schema.version;
      await apply(base, withTables(stale, withFields(customers, [...customers.fields, { name: "a", type: "text" }]), orders));
      expect(await code(applySchema(base, anna, withTables(stale, customers, orders), { expectVersion: stale, backupName: "x" }))).toBe(
        "changed",
      );
    });
  });
}
