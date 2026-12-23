// Recipe: a searchable table. Only overdue rows offer a reminder.
// Each row opens its invoice; on the phone the table becomes two-line rows that open the invoice.
// Empty, loading and failed stand where the rows would stand, and nothing above them moves (see `states` at the end).
// `paying`: a payment taken for an invoice, its one amount large (`Input amount`).
import { Button, Chip, Dialog, Failed, Field, FilterBar, Illustration, Input, Pane, Table, Workspace } from "@k2b/ui/v2";
import { defineListQuery, field } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal } from "solid-js";
import { createLocalSearch } from "./address";

const query = defineListQuery({
  key: "invoices",
  fields: {
    status: field.choice({
      label: "Status",
      options: [
        { value: "open", label: "Open" },
        { value: "late", label: "Overdue" },
      ],
    }),
  },
  search: { label: "Search invoices" },
  sort: { fixed: { field: "due", direction: "asc", label: "Due" } },
});

type Invoice = { number: string; customer: string; due: string; overdue: boolean; cents: number };

// real, dense data: a table is shown with the rows a person really has, not with three on an empty page
const invoices: Invoice[] = [
  { number: "IN-2611-0042", customer: "Brandt Timber", due: "12 Nov", overdue: true, cents: 1_280_00 },
  { number: "IN-2611-0044", customer: "Northgate Paints", due: "19 Nov", overdue: true, cents: 349_90 },
  { number: "IN-2611-0046", customer: "Kraus Haulage", due: "24 Nov", overdue: true, cents: 2_115_00 },
  { number: "IN-2611-0047", customer: "Oswald family", due: "28 Nov", overdue: false, cents: 420_50 },
  { number: "IN-2611-0049", customer: "Northdale Depot", due: "1 Dec", overdue: false, cents: 86_40 },
  { number: "IN-2611-0051", customer: "Winter Architects", due: "2 Dec", overdue: false, cents: 140_00 },
  { number: "IN-2611-0052", customer: "Lindqvist Metal", due: "3 Dec", overdue: false, cents: 3_980_00 },
  { number: "IN-2611-0054", customer: "Oswald Packaging", due: "5 Dec", overdue: false, cents: 612_75 },
  { number: "IN-2611-0055", customer: "East Glazing", due: "8 Dec", overdue: false, cents: 1_045_00 },
  { number: "IN-2611-0057", customer: "Falk Printing", due: "9 Dec", overdue: false, cents: 268_30 },
  { number: "IN-2611-0058", customer: "Meadowvale Cold Store", due: "12 Dec", overdue: false, cents: 1_730_00 },
  { number: "IN-2611-0060", customer: "Kessler Metalworks", due: "15 Dec", overdue: false, cents: 455_00 },
  { number: "IN-2611-0061", customer: "Meadow Cartons", due: "16 Dec", overdue: false, cents: 97_20 },
  { number: "IN-2611-0063", customer: "Hagen Ropes", due: "19 Dec", overdue: false, cents: 1_312_60 },
];

const euro = (cents: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR" }).format(cents / 100);
// an amount in a field: its figures, the unit stands at the field end
const figures = (invoice?: Invoice) =>
  invoice ? new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2 }).format(invoice.cents / 100) : "";

type Props = { rows?: Invoice[]; address?: string; loading?: boolean; failed?: boolean; paying?: Invoice };

export default function OpenInvoices(props: Props) {
  const { state, search, change, setSearch, clearFilters } = createLocalSearch(query, props.address);
  const filter = () => state().filters.status;
  const rows = createMemo(() => {
    const term = search().trim().toLowerCase();
    return (props.rows ?? invoices).filter(
      (row) =>
        (!filter() || filter()?.includes(row.overdue ? "late" : "open")) && `${row.number} ${row.customer}`.toLowerCase().includes(term),
    );
  });
  // the invoice a payment is taken for, such as from its row or its page; the dialog closes back to the table
  const [paying, setPaying] = createSignal(props.paying);
  const remind = (row: Invoice) => location.assign(`?remind=${encodeURIComponent(row.number)}`);
  return (
    <Workspace>
      <Pane
        label="Open invoices"
        status={
          <FilterBar
            query={query}
            state={state()}
            onChange={change}
            history="manual"
            statements="below"
            search={
              <Input
                type="search"
                icon="search"
                label="Search invoices"
                placeholder="Search invoices"
                value={search()}
                onInput={setSearch}
              />
            }
          />
        }
      >
        {props.failed ? (
          <Failed
            illustration={<Illustration name="error" />}
            title="Invoices not loaded"
            text="{action} to see which payments are due."
            onRetry={() => location.reload()}
          />
        ) : (
          <Table
            label="Open invoices"
            rows={rows()}
            loading={props.loading && rows().length > 0 && { rows: rows().length }}
            // A row opens its invoice by its address; with `onNavigate` beside `href` it would open in place.
            open={(row) => ({ href: `/invoices/${row.number}` })}
            rowAction={(row) =>
              row.overdue ? { icon: "mail-forward", label: `Send reminder for ${row.number}`, onClick: () => remind(row) } : undefined
            }
            empty={
              search().trim()
                ? {
                    fill: true,
                    illustration: <Illustration name="search" />,
                    title: `No matches for “${search().trim()}”`,
                    text: "You can {action} or enter another term.",
                    inlineAction: { label: "clear the search", onClick: () => setSearch("") },
                  }
                : filter()
                  ? {
                      fill: true,
                      illustration: <Illustration name="filter" />,
                      title: "No invoices match these filters",
                      text: "You can {action} to see more results.",
                      inlineAction: { label: "clear the filters", onClick: clearFilters },
                    }
                  : {
                      fill: true,
                      illustration: <Illustration name="done" />,
                      title: "No open invoices",
                      text: "New invoices appear here until they’re paid.",
                    }
            }
            // On the phone each invoice is a row of two lines that opens the invoice; five column widths never fit 390 px.
            phone={(row) => ({
              lines: [row.customer, `${row.number} · due ${row.due}${row.overdue ? " · overdue" : ""}`],
              time: euro(row.cents),
            })}
            columns={[
              { title: "Number", width: { min: 120, default: 140 }, cell: (row) => row.number, drop: true },
              { title: "Customer", width: { min: 160, default: 240 }, cell: (row) => row.customer },
              { title: "Due", width: { min: 100, default: 120 }, cell: (row) => row.due, drop: true },
              {
                title: "Status",
                width: { min: 120, default: 140 },
                // a column of states is a dot and its word; only what needs a look has colour
                cell: (row) => (
                  <Chip status={row.overdue ? "bad" : "neutral"} quiet>
                    {row.overdue ? "Overdue" : "Open"}
                  </Chip>
                ),
              },
              { title: "Amount", width: { min: 100, default: 120 }, align: "end", cell: (row) => euro(row.cents) },
            ]}
          />
        )}
      </Pane>
      <Dialog
        title="Record payment"
        open={paying() !== undefined}
        onOpenChange={(open) => !open && setPaying(undefined)}
        foot={
          <>
            <Button onClick={() => setPaying(undefined)}>Cancel</Button>
            <Button variant="primary" onClick={() => setPaying(undefined)}>
              Record
            </Button>
          </>
        }
      >
        {/* the one amount the dialog is for stands large; the purpose beside it keeps its size */}
        <Field name="amount" label="Amount">
          <Input amount end="€" inputMode="decimal" value={figures(paying())} />
        </Field>
        <Field name="purpose" label="Reference">
          <Input value={paying()?.number ?? ""} />
        </Field>
      </Dialog>
    </Workspace>
  );
}

// The states Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  search: () => <OpenInvoices address="q=Paper" />,
  empty: () => <OpenInvoices rows={[]} />,
  loading: () => <OpenInvoices loading />,
  failed: () => <OpenInvoices failed />,
  paying: () => <OpenInvoices paying={invoices[0]} />,
};
