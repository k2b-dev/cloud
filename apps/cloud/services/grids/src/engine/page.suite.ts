import { describe, expect, spyOn, test } from "bun:test";
import { GridsBase } from "./base";
import { anna, ben, frozenClock, invoicesSchema, sampleLines } from "./engine.test-fixture";
import type { BaseSchema } from "./model";
import { cursorOf, listProducts, type PageQuery, tablePage } from "./page";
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
    // parts with equal counts, without a count and without a kind, so every tie and empty value has to keep its place
    const partsSchema: BaseSchema = {
      version: 1,
      tables: [
        {
          name: "part",
          label: "Teile",
          fields: [
            { name: "name", type: "text" },
            { name: "qty", type: "integer" },
            { name: "kind", type: "select", options: ["a", "b"] },
          ],
          rules: {},
        },
      ],
    };
    const parts = async () => {
      const base = await GridsBase.create(host, `pc${n++}`, partsSchema, frozenClock());
      for (const [qty, kind] of [
        [3, "a"],
        [null, "b"],
        [1, null],
        [3, "b"],
        [null, null],
        [2, "a"],
        [3, "a"],
        [1, "b"],
        [null, "a"],
      ] as const)
        await base.insert(anna, "part", { name: `p${qty}${kind}`, qty, kind });
      return base;
    };
    /** Every page after the one before, by its last record, until none is left. */
    const walk = async (base: GridsBase, query: PageQuery) => {
      const ids: unknown[] = [];
      let page = await tablePage(base, "part", { ...query, limit: 2 });
      for (let pages = 0; page.rows.length && pages < 20; pages++) {
        ids.push(...page.rows.map((row) => row.id));
        page = await tablePage(base, "part", { ...query, limit: 2, after: cursorOf(query, page.rows.at(-1)!) });
      }
      return ids;
    };

    test("a page continues after the record the page before ended with, also over ties, empty values and groups", async () => {
      const base = await parts();
      for (const query of [
        { sort: { field: "qty", direction: "asc" } },
        { sort: { field: "qty", direction: "desc" } },
        { sort: { field: "qty", direction: "asc" }, group: "kind" },
        { sort: { field: "qty", direction: "desc" }, group: "kind" },
        { sort: { field: "name", direction: "asc" } },
        {},
      ] satisfies PageQuery[]) {
        const whole = await tablePage(base, "part", { ...query, limit: 100 });
        expect(await walk(base, query)).toEqual(whole.rows.map((row) => row.id));
      }
      // empty values stand last in either direction, in the groups as in the order
      const down = await tablePage(base, "part", { sort: { field: "qty", direction: "desc" }, limit: 100 });
      const up = await tablePage(base, "part", { sort: { field: "qty", direction: "asc" }, group: "kind", limit: 100 });
      expect(down.rows.slice(-3).map((row) => row.qty)).toEqual([null, null, null]);
      expect(up.rows.at(-1)?.kind).toBeNull();
      expect(up.groups.at(-1)?.key).toBeNull();
    });

    test("a page continues exactly where a sum over a reference is larger than JavaScript holds exactly", async () => {
      // sums one apart near 2^54, where a JavaScript number holds only every second one, and a formula on them near 2^55
      const schema: BaseSchema = {
        version: 1,
        tables: [
          {
            name: "account",
            label: "Accounts",
            fields: [
              { name: "total", type: "refsum", table: "booking", ref: "account_id", of: "amount" },
              { name: "twice", type: "decimal", scale: 0, formula: { op: "add", args: [{ ref: "total" }, { ref: "total" }] } },
            ],
            rules: {},
          },
          {
            name: "booking",
            label: "Bookings",
            fields: [
              { name: "account_id", type: "reference", table: "account" },
              { name: "amount", type: "integer" },
            ],
            rules: {},
          },
        ],
      };
      const base = await GridsBase.create(host, `pl${n++}`, schema, frozenClock());
      for (const last of [4, 1, 6, 3, 2, 5]) {
        const account = await base.insert(anna, "account", {});
        for (const amount of [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, last])
          await base.insert(anna, "booking", { account_id: account, amount });
      }
      const up = [2, 5, 4, 1, 6, 3];
      for (const field of ["total", "twice"])
        for (const direction of ["asc", "desc"] as const) {
          const query: PageQuery = { sort: { field, direction }, limit: 1 };
          const viewed: unknown[] = [];
          const read: unknown[] = [];
          for (let after: PageQuery["after"]; ; ) {
            const page = await tablePage(base, "account", { ...query, after });
            viewed.push(...page.rows.map((row) => row.id));
            if (!page.more || viewed.length > 6) break;
            after = cursorOf(query, page.rows[0]!);
          }
          for (let after: PageQuery["after"]; ; ) {
            const page = await tablePage(base, "account", { ...query, after, reading: {} });
            read.push(...page.rows.map((row) => row.id));
            if (!page.more || read.length > 6) break;
            after = { field, direction, ...page.reading!.places[0]! };
          }
          const order = direction === "asc" ? up : up.toReversed();
          expect({ field, direction, viewed, read }).toEqual({ field, direction, viewed: order, read: order });
        }
    });

    test("a record written between two pages moves nothing: no record twice, none left out", async () => {
      const base = await parts();
      const query: PageQuery = { sort: { field: "qty", direction: "desc" } };
      const first = await tablePage(base, "part", { ...query, limit: 3 });
      await base.insert(anna, "part", { name: "new", qty: 9, kind: "a" });
      const next = await tablePage(base, "part", { ...query, limit: 100, after: cursorOf(query, first.rows.at(-1)!) });
      const seen = [...first.rows, ...next.rows].map((row) => row.id);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toHaveLength(9);
    });

    test("a cursor continues only the order it came from, names its group exactly when grouped, and never comes with an offset", async () => {
      const base = await parts();
      const sort = { field: "qty", direction: "asc" } as const;
      const cursor = { field: "qty", direction: "asc", sort: 1, id: 1 } as const;
      expect(await code(tablePage(base, "part", { sort, after: cursor }))).toBe("ok");
      expect(await code(tablePage(base, "part", { sort, offset: 2, after: cursor }))).toBe("query");
      // a cursor of another order would skip records silently: another field, direction or grouping is refused
      expect(await code(tablePage(base, "part", { sort: { field: "name", direction: "asc" }, after: cursor }))).toBe("query");
      expect(await code(tablePage(base, "part", { sort: { field: "qty", direction: "desc" }, after: cursor }))).toBe("query");
      expect(await code(tablePage(base, "part", { sort, group: "kind", after: cursor }))).toBe("query");
      expect(await code(tablePage(base, "part", { sort, after: { ...cursor, groupField: "kind", group: "a" } }))).toBe("query");
      expect(await code(tablePage(base, "part", { sort, after: { ...cursor, id: 0 } }))).toBe("query");
    });

    test("a page of groups reads the first records of every group, with every group's count and sums", async () => {
      const base = await parts();
      const query: PageQuery = { sort: { field: "qty", direction: "asc" }, group: "kind" };
      const whole = await tablePage(base, "part", { ...query, limit: 100 });
      // a board's page is one statement: every column's first records, counts and sums together
      const statements = spyOn(base.store, "query");
      const board = await tablePage(base, "part", { ...query, perGroup: 2, limit: 100 });
      expect(statements).toHaveBeenCalledTimes(1);
      statements.mockRestore();
      // each group's first two in the order, the groups in the order of their values, the empty group last
      const firstTwo = (key: unknown) => whole.rows.filter((row) => row.kind === key).slice(0, 2);
      expect(board.rows.map((row) => row.id)).toEqual([...firstTwo("a"), ...firstTwo("b"), ...firstTwo(null)].map((row) => row.id));
      // counts and sums cover every record of a group, not only those read
      expect(board.groups.map((g) => [g.key, g.count, g.sums.qty])).toEqual([
        ["a", 4, 8],
        ["b", 3, 4],
        [null, 2, 1],
      ]);
      expect(board.matching).toBe(9);
    });

    test("a page of groups after a record continues that record's group only, until it ends", async () => {
      const base = await parts();
      const query: PageQuery = { sort: { field: "qty", direction: "desc" }, group: "kind" };
      const whole = await tablePage(base, "part", { ...query, limit: 100 });
      for (const key of ["a", "b", null]) {
        const column = whole.rows.filter((row) => row.kind === key).map((row) => row.id);
        const seen: unknown[] = [];
        let page = await tablePage(base, "part", { ...query, perGroup: 1, limit: 100 });
        let last = page.rows.find((row) => row.kind === key);
        while (last) {
          seen.push(last.id);
          page = await tablePage(base, "part", { ...query, perGroup: 1, after: cursorOf(query, last) });
          expect(page.rows.every((row) => row.kind === key)).toBe(true);
          last = page.rows[0];
        }
        expect(seen).toEqual(column);
      }
    });

    test("records per group need a grouping, a bound and no offset", async () => {
      const base = await parts();
      const group = { group: "kind" } as const;
      expect(await code(tablePage(base, "part", { ...group, perGroup: 100 }))).toBe("ok");
      expect(await code(tablePage(base, "part", { perGroup: 2 }))).toBe("query");
      for (const perGroup of [0, 101, 1.5]) expect(await code(tablePage(base, "part", { ...group, perGroup }))).toBe("query");
      expect(await code(tablePage(base, "part", { ...group, perGroup: 2, offset: 2 }))).toBe("query");
    });

    test("one group is the page's own bound beside the filters: it reads that group, the empty one too, with 20 filters", async () => {
      const base = await parts();
      const twenty = Array.from({ length: 20 }, () => ({ field: "name", contains: "p" }));
      const query: PageQuery = { group: "kind", sort: { field: "id", direction: "asc" }, perGroup: 2, limit: 2 };
      const first = await tablePage(base, "part", { ...query, filters: twenty, inGroup: { key: "b" } });
      expect(first.rows.map((row) => row.kind)).toEqual(["b", "b"]);
      const last = first.rows[1]!;
      const rest = await tablePage(base, "part", { ...query, filters: twenty, inGroup: { key: "b" }, after: cursorOf(query, last) });
      expect(rest.rows.map((row) => row.kind)).toEqual(["b"]);
      expect((await tablePage(base, "part", { ...query, inGroup: { key: null } })).rows.map((row) => row.kind)).toEqual([null, null]);
      // it needs a grouping, a cursor continues only its group, and it never makes room for a 21st filter
      expect(await code(tablePage(base, "part", { inGroup: { key: "b" } }))).toBe("query");
      expect(await code(tablePage(base, "part", { ...query, inGroup: { key: "a" }, after: cursorOf(query, last) }))).toBe("query");
      expect(await code(tablePage(base, "part", { ...query, filters: [...twenty, twenty[0]!], inGroup: { key: "b" } }))).toBe("query");
    });

    test("a window bounds a date field beside the filters, from inclusive until exclusive", async () => {
      const base = await GridsBase.create(
        host,
        `pw${n++}`,
        {
          version: 1,
          tables: [{ name: "slot", label: "Termine", fields: [{ name: "at", type: "date", time: true }], rules: {} }],
        },
        frozenClock(),
      );
      for (const at of ["2026-11-29T22:59:59Z", "2026-11-29T23:00:00Z", "2026-12-06T22:59:59Z", "2026-12-06T23:00:00Z"])
        await base.insert(anna, "slot", { at });
      const twenty = Array.from({ length: 20 }, () => ({ field: "at", min: "2000-01-01T00:00:00Z" }));
      const week = await tablePage(base, "slot", {
        filters: twenty,
        window: { field: "at", from: "2026-11-29T23:00:00Z", until: "2026-12-06T23:00:00Z" },
        sort: { field: "at", direction: "asc" },
      });
      expect(week.rows.map((row) => row.at)).toEqual(["2026-11-29T23:00:00Z", "2026-12-06T22:59:59Z"]);
      expect(await code(tablePage(base, "slot", { window: { field: "id", from: "1", until: "2" } }))).toBe("query");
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
