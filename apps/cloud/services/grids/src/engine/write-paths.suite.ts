import { describe, expect, test } from "bun:test";
import { GridsBase } from "./base";
import { anna, ben, frozenClock, invoicesSchema, sampleLines } from "./engine.test-fixture";
import type { BaseSchema } from "./model";
import { tablePage } from "./page";
import { applySchema, retire } from "./schema-change";
import { type BaseStore, GridsDbError, type Host } from "./store";

const code = async (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof GridsDbError ? e.code : Promise.reject(e)),
  );
const issued = { vat_total: 4055, gross_total: 25787, pdf: "file:re.pdf", einvoice: "file:re.xml" };
const STAMPS =
  "(SELECT now FROM grids_context), (SELECT actor FROM grids_context), (SELECT now FROM grids_context), (SELECT actor FROM grids_context)";

/** A store whose next read lets another writer act first, then returns what it read before. */
function racingStore(inner: BaseStore, between: () => Promise<unknown>): BaseStore & { arm(): void } {
  let armed = false;
  return {
    name: inner.name,
    arm: () => {
      armed = true;
    },
    transaction: (s) => inner.transaction(s),
    query: async (sql, params) => {
      const rows = await inner.query(sql, params);
      if (armed) {
        armed = false;
        await between();
      }
      return rows;
    },
    exportFile: () => inner.exportFile(),
    duplicate: (t) => inner.duplicate(t),
  };
}

const numbers: BaseSchema = {
  version: 1,
  tables: [
    {
      name: "measure",
      label: "Messung",
      fields: [
        { name: "a", type: "integer" },
        { name: "b", type: "integer" },
      ],
      rules: {
        checks: [
          // Exactly never true; only an inexact comparison could let a row pass.
          {
            name: "never",
            when: {
              op: "eq",
              args: [
                { op: "add", args: [{ op: "mul", args: [{ ref: "a" }, { ref: "b" }] }, { const: "1" }] },
                { op: "mul", args: [{ ref: "a" }, { ref: "b" }] },
              ],
            },
            message: "nie",
          },
        ],
      },
    },
    { name: "portion", label: "Anteil", fields: [{ name: "share", type: "decimal", scale: 2, min: "0" }], rules: {} },
  ],
};

/** Every write path, including SQL that does not come from Grids, keeps the base's rules. */
export function writePathsSuite(host: Host) {
  describe(`write paths keep the rules on ${host.kind}`, () => {
    let n = 0;
    const fresh = async () => {
      const base = await GridsBase.create(host, `wp${n++}`, invoicesSchema, frozenClock());
      const customer = await base.insert(anna, "customer", { name: "Mia Lindqvist" });
      const invoice = await base.insert(anna, "invoice", {
        customer_id: customer,
        issue_date: "2026-11-30",
        kind: "invoice",
        lines: sampleLines,
      });
      return { base, customer, invoice };
    };
    const raw = (base: GridsBase, sql: string, params: (string | number | null)[] = []) => code(base.tx(anna, [{ sql, params }]));

    test("an unchanged update preserves revision, stamps and history, including computed and list values", async () => {
      const { base, invoice } = await fresh();
      const before = await base.get("invoice", invoice);
      const history = await base.audit("invoice", invoice);
      await base.update(ben, "invoice", invoice, { kind: "invoice", lines: structuredClone(sampleLines) }, { expectRevision: 0 });
      await base.update(ben, "invoice", invoice, {});
      expect(await base.get("invoice", invoice)).toEqual(before);
      expect(await base.audit("invoice", invoice)).toEqual(history);
      await base.finalise(anna, "invoice", invoice, issued);
      expect(await code(base.update(ben, "invoice", invoice, {}))).toBe("locked");
    });

    test("an unchanged update still refuses an intervening write or deletion", async () => {
      const { base, invoice } = await fresh();
      const other = new GridsBase(base.store, invoicesSchema, frozenClock());
      const changing = racingStore(base.store, () => other.update(ben, "invoice", invoice, { order_ref: "PO-9" }));
      const view = new GridsBase(changing, invoicesSchema, frozenClock());
      changing.arm();
      expect(await code(view.update(anna, "invoice", invoice, { kind: "invoice" }))).toBe("changed");
      const deleting = racingStore(base.store, () => other.delete(ben, "invoice", invoice));
      const gone = new GridsBase(deleting, invoicesSchema, frozenClock());
      deleting.arm();
      expect(await code(gone.update(anna, "invoice", invoice, {}))).toBe("not_found");
    });

    test("an unchanged JSON update ignores object key order but preserves list order and changed values", async () => {
      const { base, invoice } = await fresh();
      const before = await base.get("invoice", invoice);
      const history = await base.audit("invoice", invoice);
      const reordered = sampleLines.map((line) => Object.fromEntries(Object.entries(line).reverse()));
      await base.update(ben, "invoice", invoice, { lines: reordered });
      expect(await base.get("invoice", invoice)).toEqual(before);
      expect(await base.audit("invoice", invoice)).toEqual(history);
      await base.update(ben, "invoice", invoice, { lines: reordered.toReversed() });
      expect((await base.get("invoice", invoice))?.revision).toBe(1);
      await base.update(ben, "invoice", invoice, { lines: sampleLines.map((line) => ({ ...line, description: "Changed" })) });
      expect((await base.get("invoice", invoice))?.revision).toBe(2);
    });

    test("an unchanged update still refuses an obsolete schema or retired generation", async () => {
      const { base, invoice } = await fresh();
      const old = new GridsBase(base.store, base.schema, frozenClock());
      await applySchema(
        base,
        anna,
        { ...base.schema, tables: base.schema.tables.map((t) => ({ ...t, label: `${t.label} renamed` })) },
        { expectVersion: base.schema.version, backupName: `wp${n++}` },
      );
      expect(await code(old.update(anna, "invoice", invoice, {}))).toBe("schema_changed");
      await retire(base.store, "unchanged_update_retired");
      expect(await code(base.update(anna, "invoice", invoice, {}))).toBe("restoring");
    });

    test("SQL inserts cannot reuse an identity after deletion or table recreation", async () => {
      const base = await GridsBase.create(host, `wp${n++}`, numbers, frozenClock());
      const first = await base.insert(anna, "portion", { share: 1 });
      const last = await base.insert(anna, "portion", { share: 2 });
      await base.delete(anna, "portion", last);
      let history = await base.audit("portion", last);
      const insert = `INSERT INTO portion (id, share, created_at, created_by, updated_at, updated_by) VALUES (?, 3, ${STAMPS})`;
      expect(await raw(base, insert, [last])).toBe("record_id");
      expect(await raw(base, `INSERT INTO portion (share, created_at, created_by, updated_at, updated_by) VALUES (3, ${STAMPS})`)).toBe(
        "record_id",
      );
      expect(await base.audit("portion", last)).toEqual(history);
      expect(await base.get("portion", first)).toMatchObject({ share: 1 });
      expect(await base.insert(anna, "portion", { share: 4 })).toBeGreaterThan(last);
      expect(await raw(base, `INSERT INTO portion (share, created_at, created_by, updated_at, updated_by) VALUES (5, ${STAMPS})`)).toBe(
        "ok",
      );

      // A table with trash must explicitly purge it first. Audit still reserves its identities.
      await base.purge(anna, "portion", last, { expectRevision: 1 });
      history = await base.audit("portion", last);
      // The guard is regenerated with the table; its historical identities remain reserved.
      for (const tables of [numbers.tables.filter((table) => table.name !== "portion"), numbers.tables]) {
        const next = { ...base.schema, tables };
        await applySchema(base, anna, next, { expectVersion: base.schema.version, backupName: `wp${n++}` });
      }
      expect(await raw(base, insert, [last])).toBe("record_id");
      expect(await base.audit("portion", last)).toEqual(history);
    });

    test("duplicate live identities stay unique errors after the record guard is reinstalled", async () => {
      const base = await GridsBase.create(host, `wp${n++}`, numbers, frozenClock());
      const id = await base.insert(anna, "portion", { share: 1 });
      const insert = `INSERT INTO portion (id, share, created_at, created_by, updated_at, updated_by) VALUES (?, 3, ${STAMPS})`;
      const history = await base.audit("portion", id);
      expect(await raw(base, insert, [id])).toBe("unique");
      await base.store.transaction([{ sql: "DROP TRIGGER grids_portion_record_id" }]);
      const reopened = await GridsBase.open(base.store, frozenClock());
      expect(await raw(reopened, insert, [id])).toBe("unique");
      expect(await reopened.get("portion", id)).toMatchObject({ share: 1 });
      expect(await reopened.audit("portion", id)).toEqual(history);
    });

    test("opening an older preview file installs its record identity guard", async () => {
      const base = await GridsBase.create(host, `wp${n++}`, numbers, frozenClock());
      const old = await base.insert(anna, "portion", { share: 1 });
      await base.delete(anna, "portion", old);
      await base.store.transaction([{ sql: "DROP TRIGGER grids_portion_record_id" }]);
      const opened = await GridsBase.open(base.store, frozenClock());
      expect(
        await raw(opened, `INSERT INTO portion (id, created_at, created_by, updated_at, updated_by) VALUES (?, ${STAMPS})`, [old]),
      ).toBe("record_id");
      expect(await opened.audit("portion", old)).toHaveLength(2);
    });

    test("database rule errors identify the field and the first failing list row", async () => {
      const base = await GridsBase.create(
        host,
        `wp${n++}`,
        {
          version: 1,
          tables: [
            {
              name: "entry",
              label: "Entry",
              rules: {},
              fields: [
                { name: "title", type: "text", required: true },
                { name: "items", type: "list", maxItems: 3, fields: [{ name: "name", type: "text", required: true }] },
              ],
            },
          ],
        },
        frozenClock(),
      );
      await expect(base.insert(anna, "entry", {})).rejects.toMatchObject({ code: "required", details: { field: "title" } });
      const id = await base.insert(anna, "entry", { title: "Kept" });
      for (const [items, row] of [
        ['[{"name":"First"},{}]', 2],
        ['[{"name":"First"},"not an object"]', 2],
        ["not JSON", undefined],
        [JSON.stringify(Array.from({ length: 4 }, () => ({}))), undefined],
      ] as const) {
        await expect(
          base.tx(anna, [
            {
              sql: "UPDATE entry SET items = ?, revision = revision + 1, updated_at = (SELECT now FROM grids_context), updated_by = (SELECT actor FROM grids_context) WHERE id = ?",
              params: [items, id],
            },
          ]),
        ).rejects.toMatchObject({ code: "list_items", details: { field: "items", ...(row ? { row } : {}) } });
      }
      expect((await base.get("entry", id))!.items).toEqual([]);
      expect(await base.audit("entry", id)).toHaveLength(1);
    });

    test("named checks carry their referenced fields on helper and SQL writes", async () => {
      const base = await GridsBase.create(
        host,
        `wp${n++}`,
        {
          version: 1,
          tables: [
            {
              name: "entry",
              label: "Entry",
              fields: [
                { name: "title", type: "text", required: true, maxLength: 3 },
                { name: "amount", type: "integer", min: 0 },
                { name: "cap", type: "integer" },
              ],
              rules: {
                checks: [
                  {
                    name: "within_cap",
                    message: "Amount must fit the cap.",
                    when: {
                      op: "and",
                      args: [
                        { op: "lte", args: [{ ref: "amount" }, { ref: "cap" }] },
                        { op: "not", arg: { op: "empty", ref: "title" } },
                        { op: "gte", args: [{ ref: "amount" }, { const: "0" }] },
                      ],
                    },
                  },
                ],
              },
            },
            {
              name: "constant",
              label: "Constant",
              fields: [{ name: "title", type: "text" }],
              rules: { checks: [{ name: "never", message: "Closed.", when: { op: "gt", args: [{ const: "0" }, { const: "1" }] } }] },
            },
          ],
        },
        frozenClock(),
      );
      await expect(base.insert(anna, "entry", { amount: 1, cap: 3 })).rejects.toMatchObject({
        code: "required",
        details: { field: "title" },
      });
      await expect(base.insert(anna, "entry", { title: "Long", amount: 1, cap: 3 })).rejects.toMatchObject({
        code: "check",
        details: { field: "title" },
      });
      const refusal = { code: "check", details: { rule: "within_cap", fields: ["amount", "cap", "title"] } };
      await expect(base.insert(anna, "entry", { title: "One", amount: 5, cap: 3 })).rejects.toMatchObject(refusal);
      const id = await base.insert(anna, "entry", { title: "One", amount: 1, cap: 3 });
      await expect(base.update(anna, "entry", id, { amount: 5 })).rejects.toMatchObject(refusal);
      await expect(
        base.tx(anna, [
          {
            sql: "UPDATE entry SET amount = 5, revision = revision + 1, updated_at = (SELECT now FROM grids_context), updated_by = (SELECT actor FROM grids_context) WHERE id = ?",
            params: [id],
          },
        ]),
      ).rejects.toMatchObject(refusal);
      expect((await base.get("entry", id))!.amount).toBe(1);
      expect(await base.audit("entry", id)).toHaveLength(1);
      await expect(base.insert(anna, "constant", {})).rejects.toMatchObject({ code: "check", details: { rule: "never" } });
    });

    test("a reversal keeps negating its original when its lines change", async () => {
      const { base, invoice } = await fresh();
      await base.finalise(ben, "invoice", invoice, issued);
      const reversal = await base.reverse(anna, "invoice", invoice, { kind: "reversal" });
      const lines = ((await base.get("invoice", reversal))!.lines as { qty: number }[]).map((l, i) =>
        i === 0 ? { ...l, qty: l.qty + 1000 } : l,
      );
      expect(await code(base.update(anna, "invoice", reversal, { lines }))).toBe("reversal");
    });

    test("INSERT OR REPLACE cannot remove a finalised record, an audit row or rewind numbering", async () => {
      const { base, invoice } = await fresh();
      await base.finalise(ben, "invoice", invoice, issued);
      expect(
        await raw(
          base,
          `INSERT OR REPLACE INTO invoice (id, customer_id, issue_date, kind, lines, net_total, created_at, created_by, updated_at, updated_by) VALUES (?, 1, '2026-11-30', 'invoice', '[]', 0, ${STAMPS})`,
          [invoice],
        ),
      ).toBe("unique");
      expect((await base.get("invoice", invoice))!.state).toBe("final");
      const [first] = await base.audit("invoice", invoice);
      // Below the caller seam (which refuses grids_ tables, see "callers run DML on their tables only"), the base itself holds.
      const store = (sql: string, params: (string | number)[] = []) => code(base.store.transaction([{ sql, params }]));
      expect(
        await store(
          "INSERT OR REPLACE INTO grids_audit (id, at, actor, table_name, row_id, op) VALUES (?, 'x', 'x', 'invoice', 1, 'insert')",
          [first!.id as number],
        ),
      ).toBe("audit_append_only");
      expect(await store("UPDATE grids_sequences SET next = 1")).toBe("sequence");
      expect(await store("DELETE FROM grids_sequences")).toBe("sequence");
    });

    test("a draft carries no number and no finalising stamps", async () => {
      const { base, invoice } = await fresh();
      expect(
        await raw(
          base,
          `UPDATE invoice SET number = 'RE-2026-00002', revision = revision + 1, updated_at = (SELECT now FROM grids_context), updated_by = 'account:anna' WHERE id = ?`,
          [invoice],
        ),
      ).toBe("check");
    });

    test("person entries are plain ids, each once", async () => {
      const { base, invoice } = await fresh();
      for (const assignees of [["root"], ["account:a b"], ["account:anna", "account:anna"]])
        expect(await code(base.update(anna, "invoice", invoice, { assignees }))).toBe("person_assignees");
      expect(await code(base.update(anna, "invoice", invoice, { assignees: ["account:anna", "group:buero-1"] }))).toBe("ok");
    });

    test("a record may name no field, and a value of the wrong kind is refused before the base sees it", async () => {
      const plain = await GridsBase.create(host, `wp${n++}`, numbers, frozenClock());
      const id = await plain.insert(anna, "portion", {});
      expect(await plain.get("portion", id)).toMatchObject({ share: null });
      expect(await code(plain.insert(anna, "measure", { a: "1" }))).toBe("value");
      expect(await code(plain.insert(anna, "measure", { a: 1.5 }))).toBe("range");
      const { base, invoice } = await fresh();
      for (const name of [{ first: "Mia" }, ["Mia"], 7, true]) expect(await code(base.insert(anna, "customer", { name }))).toBe("value");
      expect(await code(base.update(anna, "invoice", invoice, { assignees: "account:anna" }))).toBe("value");
      expect(await code(base.update(anna, "invoice", invoice, { assignees: [7] }))).toBe("value");
      // Checked before a formula reads the value: a wrong kind is refused as such, never a formula error.
      const sales = await GridsBase.create(
        host,
        `wp${n++}`,
        {
          version: 1,
          tables: [
            {
              name: "sale",
              label: "Verkauf",
              fields: [
                { name: "amount", type: "money", currency: "EUR" },
                { name: "total", type: "money", currency: "EUR", formula: { op: "add", args: [{ ref: "amount" }, { const: "0" }] } },
              ],
              rules: {},
            },
          ],
        },
        frozenClock(),
      );
      expect(await code(sales.insert(anna, "sale", { amount: { a: 1 } }))).toBe("value");
      const sale = await sales.insert(anna, "sale", { amount: 100 });
      expect(await code(sales.update(anna, "sale", sale, { amount: "100" }))).toBe("value");
      expect(await code(sales.update(anna, "sale", sale, { amount: 2 ** 60 }))).toBe("range");
    });

    test("a list number that is no number is a list error, not a crash", async () => {
      const { base, customer } = await fresh();
      const lines = [{ ...sampleLines[0]!, qty: "viel" }];
      expect(await code(base.insert(anna, "invoice", { customer_id: customer, issue_date: "2026-11-30", kind: "invoice", lines }))).toBe(
        "list_lines",
      );
    });

    test("an empty cell of a list is no value: an optional column is left out, a required one is missing", async () => {
      const schema: BaseSchema = {
        version: 1,
        tables: [
          {
            name: "job",
            label: "Auftrag",
            fields: [
              {
                name: "parts",
                type: "list",
                maxItems: 10,
                fields: [
                  { name: "label", type: "text", required: true },
                  { name: "note", type: "text" },
                  { name: "units", type: "integer" },
                  { name: "kind", type: "select", options: ["Ware", "Zeit"] },
                ],
              },
            ],
            rules: {},
          },
        ],
      };
      const base = await GridsBase.create(host, `wp${n++}`, schema, frozenClock());
      const id = await base.insert(anna, "job", { parts: [{ label: "Kette", note: "11-fach", units: 1, kind: "Ware" }] });
      await base.update(anna, "job", id, { parts: [{ label: "Kette", note: null, units: null, kind: null }] });
      expect((await base.get("job", id))?.parts).toEqual([{ label: "Kette" }]);
      expect(await code(base.update(anna, "job", id, { parts: [{ label: null, units: 1 }] }))).toBe("list_parts");
    });

    test("a write based on an older read is refused, a vanished record is not found", async () => {
      const { base, invoice } = await fresh();
      const other = new GridsBase(base.store, invoicesSchema, frozenClock());
      const changing = racingStore(base.store, () => other.update(ben, "invoice", invoice, { order_ref: "PO-9" }));
      const view = new GridsBase(changing, invoicesSchema, frozenClock());
      changing.arm();
      expect(await code(view.update(anna, "invoice", invoice, { lines: sampleLines.slice(0, 1) }))).toBe("changed");
      expect((await base.get("invoice", invoice))!.order_ref).toBe("PO-9");
      const deleting = racingStore(base.store, () => other.delete(ben, "invoice", invoice));
      const gone = new GridsBase(deleting, invoicesSchema, frozenClock());
      deleting.arm();
      expect(await code(gone.update(anna, "invoice", invoice, { order_ref: "PO-10" }))).toBe("not_found");
    });

    test("decimal minimum and overflowing rule comparisons are refused", async () => {
      const base = await GridsBase.create(host, `wp${n++}`, numbers, frozenClock());
      expect(await code(base.insert(anna, "portion", { share: -1 }))).toBe("check");
      expect(await code(base.insert(anna, "measure", { a: 4_000_000_000, b: 4_000_000_000 }))).toBe("check");
    });

    test("a page of records is bounded and an unclosed quote is searched as text", async () => {
      const { base, customer } = await fresh();
      for (let i = 0; i < 3; i++)
        await base.insert(anna, "invoice", { customer_id: customer, issue_date: "2026-11-30", kind: "invoice", lines: sampleLines });
      expect((await tablePage(base, "invoice", { limit: 2 })).rows.length).toBe(2);
      expect((await tablePage(base, "invoice", { search: '"unclosed' })).rows).toEqual([]);
    });

    test("callers run DML on their tables only: no PRAGMA, no DDL, no Grids tables", async () => {
      const { base, invoice } = await fresh();
      for (const sql of [
        "PRAGMA ignore_check_constraints = ON",
        "DROP TRIGGER grids_invoice_lock_upd",
        "CREATE TABLE x (id INTEGER)",
        "ALTER TABLE invoice ADD COLUMN x INTEGER",
        "UPDATE grids_meta SET value = '{}' WHERE key = 'schema'",
        "INSERT INTO grids_migrations (version, at, actor, steps, report) VALUES (9, 'x', 'x', '[]', '{}')",
        "UPDATE grids_context SET actor = 'account:mallory'",
        "DELETE FROM grids_audit",
        "WITH x AS (SELECT 1) DELETE FROM invoice",
        "ATTACH DATABASE ':memory:' AS other",
        "SELECT 1; DELETE FROM invoice",
        // Schema-qualified targets name Grids tables behind an allowed-looking first word.
        "UPDATE main.grids_meta SET value = '{}' WHERE key = 'schema'",
        'UPDATE "main"."grids_context" SET actor = \'account:mallory\'',
        "INSERT INTO main.grids_audit (at, actor, table_name, row_id, op) VALUES ('x', 'x', 'invoice', 1, 'insert')",
        "UPDATE main.invoice SET order_ref = 'x'",
        "UPDATE main . invoice SET order_ref = 'x'",
        // A quote inside a quoted identifier must not hide a second statement or a CTE.
        "SELECT \"x'\", (WITH RECURSIVE r(n) AS (SELECT 1) SELECT n FROM r) --'",
        "SELECT 1 /* ; */",
        "SELECT `id` FROM invoice",
        "SELECT [id] FROM invoice",
        // Callers read their tables only: no Grids tables, no pragma functions, no catalog.
        "SELECT * FROM grids_audit",
        "SELECT * FROM pragma_table_list",
        "SELECT sql FROM sqlite_schema",
      ])
        expect(await raw(base, sql), sql).toBe("statement");
      expect((await base.get("invoice", invoice))!.id).toBe(invoice);
    });

    test("a record id is positive, so an id of -1 cannot block later inserts", async () => {
      const { base, customer } = await fresh();
      expect(
        await raw(
          base,
          `INSERT INTO invoice (id, customer_id, issue_date, kind, lines, net_total, created_at, created_by, updated_at, updated_by) VALUES (-1, ?, '2026-11-30', 'invoice', '[]', 0, ${STAMPS})`,
          [customer],
        ),
      ).toBe("check");
      expect(
        await code(base.insert(anna, "invoice", { customer_id: customer, issue_date: "2026-11-30", kind: "invoice", lines: sampleLines })),
      ).toBe("ok");
    });

    test("every update counts its revision", async () => {
      const { base, invoice } = await fresh();
      expect(
        await raw(
          base,
          "UPDATE invoice SET order_ref = 'x', updated_at = (SELECT now FROM grids_context), updated_by = 'account:anna' WHERE id = ?",
          [invoice],
        ),
      ).toBe("stamp");
      expect(
        await raw(
          base,
          "UPDATE invoice SET order_ref = 'x', revision = revision + 5, updated_at = (SELECT now FROM grids_context), updated_by = 'account:anna' WHERE id = ?",
          [invoice],
        ),
      ).toBe("stamp");
    });

    test("a negated rule still refuses an overflowing comparison", async () => {
      const negated: BaseSchema = {
        version: 1,
        tables: [
          {
            name: "measure",
            label: "Messung",
            fields: [
              { name: "a", type: "integer" },
              { name: "b", type: "integer" },
            ],
            rules: {
              checks: [
                {
                  name: "small",
                  when: { op: "not", arg: { op: "gt", args: [{ op: "mul", args: [{ ref: "a" }, { ref: "b" }] }, { const: "10" }] } },
                  message: "klein",
                },
              ],
            },
          },
        ],
      };
      const base = await GridsBase.create(host, `wp${n++}`, negated, frozenClock());
      expect(await code(base.insert(anna, "measure", { a: 2, b: 3 }))).toBe("ok");
      expect(await code(base.insert(anna, "measure", { a: 4_000_000_000, b: 4_000_000_000 }))).toBe("check");
    });
  });
}
