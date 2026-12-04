import { describe, expect, spyOn, test } from "bun:test";
import { GridsBase } from "./base";
import { anna, ben, frozenClock, invoicesSchema, sampleLines } from "./engine.test-fixture";
import type { BaseSchema } from "./model";
import { listProducts, tablePage } from "./page";
import { GridsDbError, type Host } from "./store";

const STAMPS =
  "(SELECT now FROM grids_context), (SELECT actor FROM grids_context), (SELECT now FROM grids_context), (SELECT actor FROM grids_context)";

const code = async (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof GridsDbError ? e.code : Promise.reject(e)),
  );

/** A page of a table: filtered, ordered, grouped and summed in the base, bounded, on every host. */
export function pageSuite(host: Host) {
  describe(`table pages on ${host.kind}`, () => {
    let n = 0;
    const invoices = async () => {
      const base = await GridsBase.create(host, `pg${n++}`, invoicesSchema, frozenClock());
      const mia = await base.insert(anna, "customer", { name: "Mia" });
      const tom = await base.insert(anna, "customer", { name: "Tom" });
      const ids: number[] = [];
      for (const [customer, day] of [
        [mia, "2026-11-02"],
        [tom, "2026-11-10"],
        [mia, "2026-11-20"],
        [tom, "2026-11-28"],
      ] as const)
        ids.push(await base.insert(anna, "invoice", { customer_id: customer, issue_date: day, kind: "invoice", lines: sampleLines }));
      await base.finalise(ben, "invoice", ids[0]!, { vat_total: 4055, gross_total: 25787, pdf: "file:a", einvoice: "file:b" });
      return { base, mia, tom, ids };
    };

    test("filters, order and pages; groups count and sum over all their records, not only the page", async () => {
      const { base, mia, tom, ids } = await invoices();
      const all = await tablePage(base, "invoice", { sort: { field: "issue_date", direction: "asc" } });
      expect([all.total, all.matching, all.rows.map((r) => r.id)]).toEqual([4, 4, ids]);
      expect(all.titles.customer_id).toEqual({ [mia]: "Mia", [tom]: "Tom" });

      const mias = await tablePage(base, "invoice", { filters: [{ field: "customer_id", in: [mia] }] });
      expect([mias.matching, mias.rows.map((r) => r.id)]).toEqual([2, [ids[2], ids[0]]]);
      const late = await tablePage(base, "invoice", { filters: [{ field: "issue_date", min: "2026-11-15" }] });
      expect(late.matching).toBe(2);

      const grouped = await tablePage(base, "invoice", { group: "state", limit: 1, sort: { field: "issue_date", direction: "asc" } });
      expect(grouped.rows).toHaveLength(1);
      expect(grouped.groups.map((g) => [g.key, g.count])).toEqual([
        ["draft", 3],
        ["final", 1],
      ]);
      const net = all.rows.reduce((sum, row) => sum + Number(row.net_total), 0);
      expect(grouped.groups.reduce((sum, g) => sum + g.sums.net_total!, 0)).toBe(net);
      expect(grouped.groups[1]!.sums.gross_total).toBe(25787);
    });

    test("a page names both sides of a finalised reversal by their numbers, wherever the other side is", async () => {
      const { base, ids } = await invoices();
      const original = ids[0]!;
      const reversal = await base.reverse(ben, "invoice", original, { kind: "reversal" });
      // a reversal still a draft cancels nothing yet
      expect((await tablePage(base, "invoice", {})).reversals).toEqual({});
      await base.finalise(ben, "invoice", reversal);
      const numberOf = async (id: number) => String((await base.get("invoice", id))!.number);
      // the reversals ride in the page's one statement, beside its rows and titles
      const statements = spyOn(base.store, "query");
      const page = await tablePage(base, "invoice", {});
      expect(statements).toHaveBeenCalledTimes(1);
      statements.mockRestore();
      expect(page.reversals).toEqual({ [original]: await numberOf(reversal), [reversal]: await numberOf(original) });
      // each side alone on a page still names the other
      const only = (id: number) => tablePage(base, "invoice", { filters: [{ field: "id", in: [id] }] });
      expect((await only(reversal)).reversals).toEqual({ [reversal]: await numberOf(original) });
      expect((await only(original)).reversals).toEqual({ [original]: await numberOf(reversal) });
      expect((await only(ids[1]!)).reversals).toEqual({});
      expect((await tablePage(base, "customer", {})).reversals).toEqual({});
    });

    test("a record someone changed since a screen read it is not overwritten", async () => {
      const { base, ids } = await invoices();
      const draft = ids[1]!;
      const seen = Number((await base.get("invoice", draft))!.revision);
      await base.update(anna, "invoice", draft, { issue_date: "2026-11-11" }, { expectRevision: seen });
      expect(await code(base.update(ben, "invoice", draft, { issue_date: "2026-11-12" }, { expectRevision: seen }))).toBe("changed");
      expect((await base.get("invoice", draft))!.issue_date).toBe("2026-11-11");
    });

    test("only what the table has, within bounds: anything else is a query error", async () => {
      const { base } = await invoices();
      expect(await code(tablePage(base, "invoice", { filters: [{ field: "nope", in: [1] }] }))).toBe("query");
      expect(await code(tablePage(base, "invoice", { group: "issue_date" }))).toBe("query");
      expect(await code(tablePage(base, "invoice", { filters: [{ field: "lines", in: [1] }] }))).toBe("query");
      expect(await code(tablePage(base, "invoice", { offset: 1_000_000 }))).toBe("query");
      const many = Array.from({ length: 21 }, () => ({ field: "kind", in: ["invoice"] }));
      expect(await code(tablePage(base, "invoice", { filters: many }))).toBe("query");
      expect((await tablePage(base, "invoice", { limit: 5000 })).rows.length).toBeLessThanOrEqual(1000);
    });

    test("a product in a list takes its examples from the newest rows, in one statement", async () => {
      const { base, mia } = await invoices();
      const line = { description: "Schrauben", qty: 4000, unit_price: 1250, vat_rate: 1900 };
      await base.insert(anna, "invoice", { customer_id: mia, issue_date: "2026-11-29", kind: "invoice", lines: [line] });
      // a record without rows gives none; the next older ones fill up the examples
      await base.insert(anna, "invoice", { customer_id: mia, issue_date: "2026-11-30", kind: "invoice", lines: [] });
      const statements = spyOn(base.store, "query");
      const products = await listProducts(base, "invoice", 2);
      expect(statements).toHaveBeenCalledTimes(1);
      expect(await listProducts(base, "customer", 2)).toEqual([]);
      expect(statements).toHaveBeenCalledTimes(1);
      statements.mockRestore();
      expect(products).toEqual([
        {
          list: "lines",
          column: "net",
          factors: ["qty", "unit_price"],
          rows: [
            [4000, 1250],
            [2500, 840336],
          ],
        },
      ]);
    });

    test("products across 17 lists take their examples in one statement with one JSON argument", async () => {
      // Both hosts enforce the same generated-SQL budget. 17 lists with 62 products exceed the 64 KiB rules-trigger
      // limit before this read runs; four products per list exercise the query using a schema accepted by both hosts.
      const each = 4;
      const products = Array.from({ length: each }, (_, i) => ({
        name: `p${i}`,
        type: "decimal" as const,
        scale: 0,
        formula: { op: "mul" as const, args: [{ ref: "a" }, { ref: "b" }] },
      }));
      const lists = Array.from({ length: 17 }, (_, i) => ({
        name: `l${i}`,
        type: "list" as const,
        maxItems: 10,
        fields: [{ name: "a", type: "integer" as const }, { name: "b", type: "integer" as const }, ...products],
      }));
      const schema: BaseSchema = { version: 1, tables: [{ name: "wide", label: "Breit", fields: lists, rules: {} }] };
      const base = await GridsBase.create(host, `pg${n++}`, schema, frozenClock());
      const empty = await listProducts(base, "wide", 2);
      expect(empty).toHaveLength(17 * each);
      expect(empty.every((p) => p.rows.length === 0)).toBe(true);
      const row = (a: number) => ({ a, b: 3 });
      await base.insert(anna, "wide", Object.fromEntries(lists.map((l, i) => [l.name, [row(i + 1), row(i + 2), row(i + 3)]])));
      const statements = spyOn(base.store, "query");
      const filled = await listProducts(base, "wide", 2);
      expect(statements).toHaveBeenCalledTimes(1);
      expect(statements.mock.calls[0]?.[1]).toHaveLength(1);
      expect(JSON.parse(String(statements.mock.calls[0]?.[1]?.[0]))).toHaveLength(17 * each);
      statements.mockRestore();
      expect(filled.find((p) => p.list === "l16" && p.column === `p${each - 1}`)?.rows).toEqual([
        [17, 3],
        [18, 3],
      ]);
      expect(filled.every((p) => p.rows.length === 2)).toBe(true);
    });

    test("examples come only from the newest page of records", async () => {
      const { base, mia } = await invoices();
      const draft = { customer_id: mia, issue_date: "2026-11-30", kind: "invoice", lines: [] };
      // 100 newer records without rows hide the rows of every older one
      for (let i = 0; i < 100; i++) await base.insert(anna, "invoice", draft);
      expect((await listProducts(base, "invoice", 2))[0]?.rows).toEqual([]);
    }, 60_000);

    // Rows a Code page writes by SQL may lack a factor; the product then stays empty, and the row is no example of it.
    const partial = async () => {
      const column = (name: string) => ({ name, type: "integer" as const });
      const product = (name: string, a: string, b: string) => ({
        name,
        type: "decimal" as const,
        scale: 0,
        formula: { op: "mul" as const, args: [{ ref: a }, { ref: b }] },
      });
      const items = {
        name: "items",
        type: "list" as const,
        maxItems: 10,
        fields: [column("a"), column("b"), column("c"), product("p", "a", "b"), product("s", "b", "c")],
      };
      const schema: BaseSchema = { version: 1, tables: [{ name: "jobs", label: "Aufträge", fields: [items], rules: {} }] };
      const base = await GridsBase.create(host, `pg${n++}`, schema, frozenClock());
      const sql = `INSERT INTO jobs (items, created_at, created_by, updated_at, updated_by) VALUES (json(?), ${STAMPS})`;
      const write = (rows: object[]) => base.tx(anna, [{ sql, params: [JSON.stringify(rows)] }]);
      return { base, write };
    };

    test("rows without both factors give no example and take no example's place", async () => {
      const { base, write } = await partial();
      await write([{}, {}, { a: 2, b: 3, p: 6 }]);
      const [p, s] = await listProducts(base, "jobs", 2);
      expect(p?.rows).toEqual([[2, 3]]);
      expect(s?.rows).toEqual([]);
    });

    test("newer records without a product's factors do not hide older ones that hold them", async () => {
      const { base, write } = await partial();
      await base.insert(anna, "jobs", { items: [{ a: 5, b: 6, c: 1 }] });
      for (let i = 0; i < 3; i++) await write([{ b: 2, c: 7, s: 14 }]);
      const [p, s] = await listProducts(base, "jobs", 2);
      expect(p?.rows).toEqual([[5, 6]]);
      expect(s?.rows).toEqual([
        [2, 7],
        [2, 7],
      ]);
    });
  });
}
