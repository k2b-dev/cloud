import { describe, expect, test } from "bun:test";
import { GridsBase } from "./base";
import { anna, ben, frozenClock, invoicesSchema, sampleLines } from "./engine.test-fixture";
import type { BaseSchema } from "./model";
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
      expect(
        await raw(
          base,
          "INSERT OR REPLACE INTO grids_audit (id, at, actor, table_name, row_id, op) VALUES (?, 'x', 'x', 'invoice', 1, 'insert')",
          [first!.id as number],
        ),
      ).toBe("audit_append_only");
      expect(await raw(base, "UPDATE grids_sequences SET next = 1")).toBe("sequence");
      expect(await raw(base, "DELETE FROM grids_sequences")).toBe("sequence");
    });

    test("a draft carries no number and no finalising stamps", async () => {
      const { base, invoice } = await fresh();
      expect(
        await raw(
          base,
          `UPDATE invoice SET number = 'RE-2026-00002', updated_at = (SELECT now FROM grids_context), updated_by = 'account:anna' WHERE id = ?`,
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

    test("a list number that is no number is a list error, not a crash", async () => {
      const { base, customer } = await fresh();
      const lines = [{ ...sampleLines[0]!, qty: "viel" }];
      expect(await code(base.insert(anna, "invoice", { customer_id: customer, issue_date: "2026-11-30", kind: "invoice", lines }))).toBe(
        "list_lines",
      );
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

    test("a page of records is bounded and a broken search is a search error", async () => {
      const { base, customer } = await fresh();
      for (let i = 0; i < 3; i++)
        await base.insert(anna, "invoice", { customer_id: customer, issue_date: "2026-11-30", kind: "invoice", lines: sampleLines });
      expect((await base.list(anna, "invoice", { limit: 2 })).length).toBe(2);
      expect(await code(base.list(anna, "invoice", { search: '"unclosed' }))).toBe("search");
    });
  });
}
