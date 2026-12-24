import { Dot, Table, Text } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

type Invoice = { id: string; customer: string; due: string; status: "Open" | "Part paid" | "Paid"; amount: number; note: string };

const invoices: Invoice[] = [
  {
    id: "IN-1840",
    customer: "Falk & Sons",
    due: "12 Dec",
    status: "Open",
    amount: 1240,
    note: "Delivery to the back entrance, please ring twice",
  },
  { id: "IN-1839", customer: "Galerie Spree", due: "14 Dec", status: "Part paid", amount: 389.5, note: "Second half due in January" },
  {
    id: "IN-1838",
    customer: "Henrik Vogel",
    due: "16 Dec",
    status: "Open",
    amount: 72,
    note: "Asked for a copy by post after the holidays",
  },
  { id: "IN-1836", customer: "Lena Weber", due: "20 Dec", status: "Paid", amount: 3740, note: "Paid by transfer" },
  {
    id: "IN-1835",
    customer: "Haus am Park",
    due: "20 Dec",
    status: "Open",
    amount: 907.5,
    note: "Four rooms on the second floor, one bill for all of them",
  },
  { id: "IN-1833", customer: "Jonas Roth", due: "21 Dec", status: "Paid", amount: 89, note: "Paid in cash" },
  { id: "IN-1831", customer: "Clara Brandt", due: "23 Dec", status: "Part paid", amount: 1884, note: "Pays in three parts" },
];
const tones = { Open: "warn", "Part paid": "app", Paid: "new" } as const;
const euro = (amount: number) => amount.toLocaleString("en-GB", { style: "currency", currency: "EUR" });
const person = (invoice: Invoice) => ({ name: invoice.customer });

export default showcase(Table<Invoice>, {
  lead: "Rows of the same kind in columns. On the phone each row becomes two lines.",
  start: {
    content: "rows",
    avatar: true,
    status: true,
    sort: true,
    groups: false,
    groupsFold: true,
    select: false,
    menu: false,
    head: true,
    notes: false,
  },
  options: [
    { name: "content", values: { rows: "Rows", loading: "Loading", empty: "Empty" } },
    { name: "avatar", label: "Avatars" },
    { name: "status", label: "Status column" },
    { name: "sort", label: "Sortable" },
    "groups",
    { name: "groupsFold", label: "Groups fold" },
    { name: "select", label: "Selection" },
    { name: "menu", label: "Row menu" },
    { name: "head", label: "Column heads" },
    { name: "notes", label: "Notes that wrap on the phone" },
  ],
  variants: {
    Standard: {},
    Plain: { avatar: false, status: false, sort: false },
    Groups: { groups: true },
    "Groups as headings": { groups: true, groupsFold: false },
    Selection: { select: true },
    "Notes on the phone": { notes: true },
    Loading: { content: "loading" },
    Empty: { content: "empty" },
  },
  defaults: { head: true, groupsFold: true },
  place: "pane",
  height: 400,
  example: (p) => {
    const [order, setOrder] = createSignal<"ascending" | "descending">("ascending");
    const [selected, setSelected] = createSignal<readonly string[]>(["IN-1839", "IN-1838"]);
    const [current, setCurrent] = createSignal<string>();
    const turn = () => setOrder(order() === "ascending" ? "descending" : "ascending");
    const sorted = () => (order() === "ascending" ? invoices : invoices.toReversed());
    const byStatus = () => invoices.toSorted((a, b) => a.status.localeCompare(b.status));
    return (
      <Table
        label="Invoices"
        columns={[
          { title: "Customer", cell: (invoice) => invoice.customer, avatar: p.avatar ? person : undefined, rest: true },
          { title: "Invoice", cell: (invoice) => invoice.id },
          {
            title: "Due",
            cell: (invoice) => invoice.due,
            sort: p.sort ? { direction: order(), onSort: turn } : undefined,
          },
          ...(p.status
            ? [
                {
                  title: "Status",
                  cell: (invoice: Invoice) => (
                    <Text>
                      <Dot status={tones[invoice.status]} /> {invoice.status}
                    </Text>
                  ),
                },
              ]
            : []),
          { title: "Amount", align: "end", cell: (invoice) => euro(invoice.amount) },
        ]}
        rows={p.content === "rows" ? (p.groups ? byStatus() : p.sort ? sorted() : invoices) : []}
        rowKey={(invoice) => invoice.id}
        head={p.head}
        virtual={p.notes ? { phoneRowHeight: "auto" } : undefined}
        loading={p.content === "loading"}
        empty={{ text: "Your first invoice appears here." }}
        group={p.groups ? (invoice) => ({ key: invoice.status, head: () => invoice.status }) : undefined}
        groupsFold={p.groupsFold}
        select={
          p.select
            ? {
                selected: selected(),
                onChange: setSelected,
                all: "Select all invoices",
                row: (invoice) => `Select ${invoice.id}`,
              }
            : undefined
        }
        menu={
          p.menu
            ? () => [
                { label: "Download PDF", icon: "download", onClick: () => {} },
                { label: "Send reminder", icon: "bell", onClick: () => {} },
              ]
            : undefined
        }
        current={current()}
        open={(invoice) => ({ onOpen: () => setCurrent(invoice.id) })}
        phone={(invoice) => ({
          avatar: p.avatar ? person(invoice) : undefined,
          lines: [invoice.customer, p.notes ? invoice.note : `${invoice.id} · ${invoice.due}`],
          time: euro(invoice.amount),
          marks: p.status ? <Dot status={tones[invoice.status]} /> : undefined,
        })}
      />
    );
  },
});
