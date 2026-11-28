import { describe, expect, test } from "bun:test";
import type { Field } from "../../../contracts";
import { fieldTablesForPage } from "./workspace-field-scope";

// Which tables' fields a page of a base sends (page audit, 27.11.: every page sent the fields of all tables).
const field = (id: string, type: string, config: Record<string, unknown> = {}): Field => ({ id, type, config }) as Field;
const fieldsByTable: Record<string, Field[]> = {
  orders: [field("title", "text"), field("customer", "relation", { targetTableId: "customers" })],
  customers: [field("name", "text"), field("country", "relation", { targetTableId: "countries" })],
  countries: [field("name", "text")],
  parts: [field("name", "text")],
  invoices: [field("number", "text"), field("order", "relation", { targetTableId: "orders" })],
  payroll: [field("salary", "number")],
};

describe("the tables whose fields a page sends", () => {
  test("a table: itself and every table its links reach, through links of links", () => {
    expect(
      fieldTablesForPage({ routeKind: "records", editing: false, activeTableId: "orders", sidebarFormTableIds: [], fieldsByTable }),
    ).toEqual(new Set(["orders", "customers", "countries"]));
  });

  test("the sidebar's forms open on every page: their tables come along, with what they link to", () => {
    expect(
      fieldTablesForPage({ routeKind: "overview", editing: false, sidebarFormTableIds: ["invoices", "parts"], fieldsByTable }),
    ).toEqual(new Set(["invoices", "orders", "customers", "countries", "parts"]));
  });

  test("edit mode and the pages that reach every table keep them all", () => {
    expect(
      fieldTablesForPage({ routeKind: "records", editing: true, activeTableId: "orders", sidebarFormTableIds: [], fieldsByTable }),
    ).toBeNull();
    for (const routeKind of ["query", "documents", "workflows", "customApp"])
      expect(fieldTablesForPage({ routeKind, editing: false, sidebarFormTableIds: [], fieldsByTable })).toBeNull();
  });

  test("an open view keeps every table: its query may join one without a link", () => {
    expect(
      fieldTablesForPage({
        routeKind: "records",
        editing: false,
        viewing: true,
        activeTableId: "orders",
        sidebarFormTableIds: [],
        fieldsByTable,
      }),
    ).toBeNull();
  });

  test("a link to a table the person cannot see adds nothing", () => {
    const scoped = fieldTablesForPage({
      routeKind: "records",
      editing: false,
      activeTableId: "orders",
      sidebarFormTableIds: [],
      fieldsByTable: { orders: [field("missing", "relation", { targetTableId: "hidden" })] },
    });
    expect(scoped).toEqual(new Set(["orders"]));
  });
});
