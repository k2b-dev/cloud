import { Button, Dot, Input, Table, Text } from "@k2b/ui/v2";
import { createSelector, createSignal } from "solid-js";
import { showcase } from "../showcase";

type Invoice = {
  id: string;
  customer: string;
  due: string;
  status: "Open" | "Part paid" | "Paid";
  amount: number;
  note: string;
  pay?: true;
};

const invoices: Invoice[] = [
  {
    id: "IN-1840",
    customer: "Falk & Sons",
    due: "12 Dec",
    status: "Open",
    amount: 1240,
    note: "Delivery to the back entrance, please ring twice",
  },
  {
    id: "IN-1839",
    customer: "Galerie Spree",
    due: "14 Dec",
    status: "Part paid",
    amount: 389.5,
    pay: true,
    note: "Second half due in January",
  },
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
  { id: "IN-1833", customer: "Jonas Roth", due: "21 Dec", status: "Paid", amount: 89, note: "Paid in cash", pay: true },
  { id: "IN-1831", customer: "Clara Brandt", due: "23 Dec", status: "Part paid", amount: 1884, note: "Pays in three parts" },
];
const tones = { Open: "warn", "Part paid": "app", Paid: "new" } as const;
const euro = (amount: number) => amount.toLocaleString("en-GB", { style: "currency", currency: "EUR" });
const english = {
  label: "Invoices",
  customer: "Customer",
  id: "Invoice",
  due: "Due",
  amount: "Amount",
  receive: "We receive",
  pay: "We pay",
};
const german: typeof english = {
  label: "Rechnungen",
  customer: "Kunde",
  id: "Rechnung",
  due: "Fällig",
  amount: "Betrag",
  receive: "Wir bekommen",
  pay: "Wir zahlen",
};
const states = { Open: "Offen", "Part paid": "Teilweise bezahlt", Paid: "Bezahlt" } as const;
/** The sums of a group come from the application, as finished text: what we receive, what we pay, and both together. */
const sums = (status: Invoice["status"]) => {
  const total = (pay: boolean) =>
    invoices.reduce((sum, invoice) => (invoice.status === status && !!invoice.pay === pay ? sum + invoice.amount : sum), 0);
  const [receive, pay] = [total(false), total(true)];
  return { amount: euro(receive - pay), receive: receive ? euro(receive) : "", pay: pay ? euro(pay) : "" };
};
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
    edit: false,
    split: false,
    sums: false,
    german: false,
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
    { name: "edit", label: "Amounts to type" },
    { name: "split", label: "Two amounts where there is room" },
    { name: "sums", label: "Sums of the groups" },
    { name: "german", label: "German headings" },
  ],
  variants: {
    Standard: {},
    Plain: { avatar: false, status: false, sort: false },
    Groups: { groups: true },
    "Groups as headings": { groups: true, groupsFold: false },
    Selection: { select: true },
    "Notes on the phone": { notes: true },
    "Amounts to type": { edit: true },
    "Two amounts where there is room": { split: true, avatar: false, status: false },
    "Sums below their columns": { split: true, groups: true, sums: true, avatar: false, status: false },
    "Sums with German headings": { split: true, groups: true, sums: true, german: true, avatar: false, status: false },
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
    const [amounts, setAmounts] = createSignal<ReadonlyMap<string, number>>(new Map(invoices.map(({ id, amount }) => [id, amount])));
    const [editing, setEditing] = createSignal<string>();
    const isEditing = createSelector(editing);
    // Reads the amount itself, once: new data neither replaces the input nor overwrites what the person types.
    const AmountInput = (props: { id: string }) => {
      const [draft, setDraft] = createSignal(String(amounts().get(props.id) ?? ""));
      const save = () => {
        if (draft()) setAmounts(new Map(amounts()).set(props.id, Number(draft())));
        setEditing(undefined);
      };
      return (
        <span onFocusOut={save}>
          <Input ref={(field) => queueMicrotask(() => field.focus())} type="number" label="Amount" value={draft()} onInput={setDraft} />
        </span>
      );
    };
    const words = () => (p.german ? german : english);
    const turn = () => setOrder(order() === "ascending" ? "descending" : "ascending");
    const sorted = () => (order() === "ascending" ? invoices : invoices.toReversed());
    const byStatus = () => invoices.toSorted((a, b) => a.status.localeCompare(b.status));
    return (
      <Table
        label={words().label}
        columns={[
          { title: words().customer, cell: (invoice) => invoice.customer, avatar: p.avatar ? person : undefined, rest: true },
          { title: words().id, cell: (invoice) => invoice.id },
          {
            title: words().due,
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
          // One amount where the pane is narrow, and from 720 px on one column for each direction in its place.
          ...(p.split
            ? [
                {
                  id: "amount",
                  title: words().amount,
                  align: "end" as const,
                  below: 720,
                  cell: (invoice: Invoice) => euro(p.sums && invoice.pay ? -invoice.amount : invoice.amount),
                },
                {
                  id: "receive",
                  title: words().receive,
                  align: "end" as const,
                  from: 720,
                  cell: (invoice: Invoice) => (invoice.pay ? "" : euro(invoice.amount)),
                },
                {
                  id: "pay",
                  title: words().pay,
                  align: "end" as const,
                  from: 720,
                  cell: (invoice: Invoice) => (invoice.pay ? euro(invoice.amount) : ""),
                },
              ]
            : []),
          ...(p.split
            ? []
            : [
                {
                  title: "Amount",
                  align: "end" as const,
                  // The callback reads only whether the input is shown.
                  cell: p.edit
                    ? (invoice: Invoice) =>
                        isEditing(invoice.id) ? (
                          <AmountInput id={invoice.id} />
                        ) : (
                          <Button variant="ghost" onClick={() => setEditing(invoice.id)}>
                            {euro(amounts().get(invoice.id) ?? 0)}
                          </Button>
                        )
                    : (invoice: Invoice) => euro(invoice.amount),
                },
              ]),
        ]}
        rows={p.content === "rows" ? (p.groups ? byStatus() : p.sort ? sorted() : invoices) : []}
        rowKey={(invoice) => invoice.id}
        head={p.head}
        virtual={p.notes ? { phoneRowHeight: "auto" } : undefined}
        loading={p.content === "loading"}
        empty={{ text: "Your first invoice appears here." }}
        group={
          p.groups
            ? ({ status }) => ({
                key: status,
                head: () => (p.german ? states[status] : status),
                count: p.sums ? String(invoices.filter((invoice) => invoice.status === status).length) : undefined,
                sums: p.sums ? sums(status) : undefined,
                meta: p.sums ? sums(status).amount : undefined,
              })
            : undefined
        }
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
          time: euro(p.edit ? (amounts().get(invoice.id) ?? 0) : p.sums && invoice.pay ? -invoice.amount : invoice.amount),
          marks: p.status ? <Dot status={tones[invoice.status]} /> : undefined,
        })}
      />
    );
  },
});
