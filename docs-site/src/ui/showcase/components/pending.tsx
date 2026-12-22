import { Pending, Table } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const orders = [
  { id: "A-1042", title: "Hallway cupboard", customer: "Haus am Park", due: "19 Dec" },
  { id: "A-1047", title: "Oak kitchen fronts", customer: "Falk & Sons", due: "21 Dec" },
  { id: "A-1051", title: "Archive shelving", customer: "Galerie Spree", due: "22 Dec" },
];

export default showcase(Pending, {
  lead: "Names the work that is waiting, above the list it belongs to.",
  start: { title: "Needs attention", items: "several", due: true, amounts: false },
  options: [
    "title",
    { name: "items", values: { several: "Four", one: "One", none: "None" } },
    { name: "due", label: "Deadlines" },
    { name: "amounts", label: "Amounts" },
  ],
  variants: {
    Standard: {},
    "With amounts": { amounts: true, due: false },
    "Counts only": { due: false },
    "One hint": { items: "one", due: false },
    "Nothing waiting": { items: "none" },
  },
  place: "pane",
  height: 340,
  example: (p) => (
    <>
      <Pending
        title={p.title}
        items={[
          ...(p.items === "several"
            ? [
                {
                  label: "Confirm deliveries",
                  count: 3,
                  due: p.due ? { label: "Today", tone: "warn" as const } : undefined,
                  amount: p.amounts ? "€2,040.00" : undefined,
                  href: "#deliveries",
                },
                {
                  label: "Send reminders",
                  count: 12,
                  due: p.due ? { label: "2 days late", tone: "bad" as const } : undefined,
                  amount: p.amounts ? "€8,315.50" : undefined,
                  href: "#reminders",
                },
                { label: "Review offers", count: 2, amount: p.amounts ? "€960.00" : undefined, href: "#offers" },
              ]
            : []),
          ...(p.items !== "none" ? [{ label: "Reorder tape", detail: "Warehouse", href: "#supplies" }] : []),
        ]}
      />
      <Table
        label="Orders"
        columns={[
          { title: "Order", cell: (order) => order.title, rest: true },
          { title: "Customer", cell: (order) => order.customer },
          { title: "Due", cell: (order) => order.due, align: "end" },
        ]}
        rows={orders}
        rowKey={(order) => order.id}
        phone={(order) => ({ lines: [order.title, order.customer], time: order.due })}
      />
    </>
  ),
});
