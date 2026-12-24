import { Button, Chip, List, menuKeys, Pane, Row, StatusRow } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const invoices = [
  { id: "IN-1840", customer: "Falk & Sons", due: "12 Dec", amount: 1240, overdue: true },
  { id: "IN-1839", customer: "Galerie Spree", due: "14 Dec", amount: 390, overdue: false },
  { id: "IN-1838", customer: "Henrik Vogel", due: "16 Dec", amount: 72, overdue: false },
];
const euro = (amount: number) => amount.toLocaleString("en-GB", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });

export default showcase(StatusRow, {
  lead: "Sums up a list in one line above it, with its key figures and filters.",
  start: { status: "", facts: true, marks: false, filters: true, shortcuts: false, loading: false, selection: false },
  options: [
    { name: "status", values: { "": "None", ok: "Ok", warn: "Warning", bad: "Problem" } },
    { name: "facts", label: "Key figures" },
    { name: "marks", label: "Exception" },
    "filters",
    { name: "shortcuts", label: "Keyboard hints" },
    "loading",
    { name: "selection", label: "Rows selected" },
  ],
  variants: {
    "Figures and filter": {},
    "One statement": { facts: false, filters: false },
    Exception: { facts: false, marks: true },
    Problem: { status: "bad", facts: false },
    "Keyboard hints": { shortcuts: true, facts: false, filters: false },
    Loading: { loading: true },
    Selection: { selection: true },
  },
  place: "pane",
  height: 260,
  example: (p) => {
    const [overdue, setOverdue] = createSignal(false);
    const [selected, setSelected] = createSignal<string[]>(p.selection ? ["IN-1840", "IN-1839"] : []);
    const rows = () => invoices.filter((invoice) => !overdue() || invoice.overdue);
    const total = () => rows().reduce((sum, invoice) => sum + invoice.amount, 0);
    const choose = (id: string, on: boolean) => setSelected(on ? [...selected(), id] : selected().filter((other) => other !== id));
    return (
      <Pane
        label="Invoices"
        status={
          <StatusRow
            lead={p.status === "bad" ? "2 invoices not sent" : `${rows().length} open`}
            status={p.status || undefined}
            loading={p.loading}
            facts={p.facts ? [{ value: euro(total()), after: "in total" }] : undefined}
            marks={p.marks && <Chip status="bad">1 overdue</Chip>}
            shortcuts={
              p.shortcuts
                ? [
                    { keys: [menuKeys("arrowup"), menuKeys("arrowdown")], label: "Choose" },
                    { keys: menuKeys("enter"), label: "Open" },
                  ]
                : undefined
            }
            filters={
              p.filters && (
                <Button variant="ghost" icon="alert-circle" pressed={overdue()} onClick={() => setOverdue(!overdue())}>
                  Overdue
                </Button>
              )
            }
            selection={
              selected().length
                ? {
                    count: `${selected().length} selected`,
                    actions: [
                      { label: "Send reminder", icon: "bell", onClick: () => {} },
                      { label: "Mark as paid", icon: "check", onClick: () => setSelected([]) },
                    ],
                    clear: { label: "Clear selection", onClick: () => setSelected([]) },
                  }
                : undefined
            }
          />
        }
      >
        <List label="Invoices">
          {rows().map((invoice) => (
            <Row
              icon="receipt"
              lines={[invoice.customer, `${invoice.id} · due ${invoice.due}`]}
              time={euro(invoice.amount)}
              href={`#${invoice.id}`}
              select={{
                selected: selected().includes(invoice.id),
                onChange: (on) => choose(invoice.id, on),
                active: selected().length > 0,
              }}
            />
          ))}
        </List>
      </Pane>
    );
  },
});
