import { defineListQuery, field, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { CUSTOMERS, type Invoice, type InvoiceState } from "../_fixtures/rechnungen";
import { TABLE_CONFIGS } from "../_fixtures/werkstatt";
import { v2Messages } from "../messages";

/**
 * The filters, orders and groups of the table "Rechnungen", declared once for the server and the island. The engine
 * (slice 6b) builds this from the table's fields; until then it is written out for the fixtures.
 */
export const invoiceQuery = (locale: string) => {
  const { t } = v2Messages.resolve([locale]);
  // the columns are the table's fields, named by their data
  const name = (id: string) => TABLE_CONFIGS.rechnungen?.fields.find((entry) => entry.id === id)?.name ?? id;
  return defineListQuery({
    key: "grids.v2.rechnungen",
    fields: {
      kunde: field.choice({
        label: name("kunde"),
        common: true,
        options: CUSTOMERS.map((entry) => ({ value: entry.id, label: entry.name })),
      }),
      zustand: field.choice({
        label: t.state,
        common: true,
        options: [
          { value: "entwurf", label: t.stateDraft },
          { value: "final", label: t.stateFinal },
          { value: "storno", label: t.stateReversal },
        ],
      }),
      datum: field.dateRange({ label: name("datum"), common: true }),
      offen: field.numberRange({ label: name("offen"), unit: "€", presets: [{ min: 0.01 }] }),
    },
    sort: {
      options: {
        datum: { label: name("datum"), directions: ["desc", "asc"] },
        nr: { label: name("nr"), directions: ["desc", "asc"] },
        kunde: { label: name("kunde"), directions: ["asc", "desc"] },
        brutto: { label: name("brutto"), directions: ["desc", "asc"] },
      },
      default: { field: "datum", direction: "desc" },
    },
    group: { zustand: { label: t.state }, kunde: { label: name("kunde") } },
    // the kind of the view ("art=kacheln"), which the tiles and calendar screens of slice 8 read
    pageParams: ["art"],
  });
};

export type InvoiceQuery = ReturnType<typeof invoiceQuery>;
export type InvoiceListState = ListQueryStateOf<InvoiceQuery>;

/** The state of an invoice as the filter "Zustand" names it. */
export const stateKey = (state: InvoiceState) => (state === "draft" ? "entwurf" : state === "final" ? "final" : "storno");

/** The day of an ISO date as a plain number, for comparing (20261130). */
const dayNumber = (iso: string) => Number(iso.replaceAll("-", ""));

/** The invoices the state lets through, in its order. The engine does this in SQL in slice 6b. */
export const filterInvoices = (rows: readonly Invoice[], state: InvoiceListState): Invoice[] => {
  const { kunde, zustand, datum, offen } = state.filters;
  const kept = rows.filter((row) => {
    if (kunde?.length && !kunde.includes(row.customer.id)) return false;
    if (zustand?.length && !zustand.includes(stateKey(row.state))) return false;
    if (offen) {
      const open = (row.open ?? 0) / 100;
      if (offen.min !== undefined && open < offen.min) return false;
      if (offen.max !== undefined && open > offen.max) return false;
    }
    if (datum?.kind === "range") {
      if (datum.from && dayNumber(row.date) < dayNumber(datum.from)) return false;
      if (datum.to && dayNumber(row.date) > dayNumber(datum.to)) return false;
    }
    return true;
  });
  const direction = state.sort.direction === "asc" ? 1 : -1;
  const by: Record<string, (row: Invoice) => string | number> = {
    datum: (row) => dayNumber(row.date),
    nr: (row) => row.number ?? "",
    kunde: (row) => row.customer.name,
    brutto: (row) => row.gross ?? row.net,
  };
  const key = by[state.sort.field] ?? by.datum!;
  return kept.toSorted((left, right) => {
    const a = key(left);
    const b = key(right);
    return (a < b ? -1 : a > b ? 1 : 0) * direction;
  });
};
