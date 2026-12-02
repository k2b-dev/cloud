import { INVOICES, type Invoice } from "../_fixtures/rechnungen";
import { filterInvoices, type InvoiceListState, stateKey } from "./query";

/** One group of the table as its head row shows it: its rows in the whole list, not only on this page. */
export type InvoiceGroup = {
  key: string;
  count: number;
  /** Cents over the whole group. */
  net: number;
  gross: number;
  open: number;
  /** The group's state when grouped by state; its customer when grouped by customer. */
  state?: "entwurf" | "final" | "storno";
  customer?: Invoice["customer"];
};

export type InvoicePage = { rows: Invoice[]; total: number; matching: number; groups: InvoiceGroup[] };

/** How many rows a page of the table holds; "N weitere" loads the next. */
export const PAGE_SIZE = 100;

const groupKey = (row: Invoice, group: InvoiceListState["group"]) =>
  group === "zustand" ? stateKey(row.state) : group === "kunde" ? row.customer.id : "";

const GROUP_ORDER = ["entwurf", "final", "storno"];

/**
 * A page of the table for a list state, from the fixtures: filtered and ordered as the state says, grouped rows
 * together in the group's order, with each group's count and sums over all its rows. Slice 6b answers the same shape
 * from the engine with one rsql request.
 */
export const invoicePage = (state: InvoiceListState, offset = 0, limit = PAGE_SIZE): InvoicePage => {
  const filtered = filterInvoices(INVOICES, state);
  // reversals stand with the finalised ones: the mockup's group "Finalisiert" holds them
  const keyOf = (row: Invoice) => (state.group === "zustand" && stateKey(row.state) === "storno" ? "final" : groupKey(row, state.group));
  const groups = new Map<string, InvoiceGroup>();
  for (const row of filtered) {
    const key = keyOf(row);
    const group = groups.get(key) ?? {
      key,
      count: 0,
      net: 0,
      gross: 0,
      open: 0,
      ...(state.group === "zustand" ? { state: key === "entwurf" ? "entwurf" : "final" } : {}),
      ...(state.group === "kunde" ? { customer: row.customer } : {}),
    };
    group.count += 1;
    group.net += row.net;
    group.gross += row.gross ?? 0;
    group.open += row.open ?? 0;
    groups.set(key, group);
  }
  const ordered = state.group
    ? [...groups.keys()].toSorted((left, right) =>
        state.group === "zustand" ? GROUP_ORDER.indexOf(left) - GROUP_ORDER.indexOf(right) : left.localeCompare(right),
      )
    : [""];
  const rows = state.group ? ordered.flatMap((key) => filtered.filter((row) => keyOf(row) === key)) : filtered;
  return {
    rows: rows.slice(offset, offset + limit),
    total: INVOICES.length,
    matching: filtered.length,
    groups: state.group ? ordered.map((key) => groups.get(key)).filter((group) => group !== undefined) : [],
  };
};
