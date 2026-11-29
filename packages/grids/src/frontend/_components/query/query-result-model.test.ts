import { describe, expect, test } from "bun:test";
import { isOverdueColumn, type QueryResult, recordsBehind, shareColumn, sortOf, sourceLine, totalsOf } from "./query-result-model";

const groups = (values: Array<Record<string, unknown>>, page?: QueryResult["page"]): QueryResult => ({
  ok: true,
  mode: "groups",
  limit: 100,
  columns: [
    { key: "fitter", label: "Monteur", type: "principal", sqlType: "text" },
    { key: "orders", label: "Aufträge", type: "aggregate", sqlType: "integer", aggregate: "count" },
    { key: "late", label: "Überfällig", type: "aggregate", sqlType: "integer", aggregate: "count" },
    { key: "revenue", label: "Umsatz", type: "aggregate", sqlType: "numeric", aggregate: "sum" },
  ],
  rows: values.map((each) => ({ values: each })),
  page: page ?? { size: 100, start: 0, returned: values.length, nextCursor: null },
});

const fitters = groups([
  { fitter: ["Jonas Kern"], orders: 9, late: 2, revenue: 1486.2 },
  { fitter: null, orders: 2, late: 0, revenue: "270.00" },
]);

describe("what a query result says at a glance", () => {
  test("a whole grouped result shares its first sum and totals its sums and counts", () => {
    expect(shareColumn(fitters)).toEqual({ column: fitters.columns[3]!, total: 1756.2 });
    expect(totalsOf(fitters)).toEqual({ orders: 11, late: 2, revenue: 1756.2 });
    expect(recordsBehind(fitters)).toBe(11);
  });

  test("a page of a longer result, a single group or a negative amount has no share and no total", () => {
    const paged = groups(
      fitters.rows.map((row) => row.values),
      { size: 100, start: 0, returned: 2, nextCursor: "c" },
    );
    expect(shareColumn(paged)).toBeNull();
    expect(totalsOf(paged)).toBeNull();
    expect(shareColumn(groups([{ fitter: ["A"], orders: 1, late: 0, revenue: 10 }]))).toBeNull();
    expect(shareColumn(groups([{ revenue: 10 }, { revenue: -2 }]))).toBeNull();
  });

  test("rows are no groups: they have no share", () => {
    expect(shareColumn({ ...fitters, mode: "rows" })).toBeNull();
  });

  test("the order comes from the source's sort clause, by alias or quoted name", () => {
    expect(sortOf("from table Aufträge\nsort Umsatz desc", fitters.columns)).toEqual({ key: "revenue", direction: "descending" });
    expect(sortOf('sort "Aufträge"', fitters.columns)).toEqual({ key: "orders", direction: "ascending" });
    expect(sortOf("sort Betrag desc", fitters.columns)).toBeNull();
    expect(sortOf("from table Aufträge", fitters.columns)).toBeNull();
  });

  test("a count named overdue reads as late; the source is one line", () => {
    expect(fitters.columns.map(isOverdueColumn)).toEqual([false, false, true, false]);
    expect(sourceLine("from table A\n  where B\n\nsort C")).toBe("from table A where B sort C");
  });
});
