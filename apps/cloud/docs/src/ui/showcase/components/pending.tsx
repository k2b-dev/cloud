import { Button, Pending, type PendingItem, Table } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

type Work = { id: string; icon: string; label: string } & Pick<PendingItem, "detail" | "amount" | "due">;
const kinds: Work[] = [
  {
    id: "offers",
    icon: "file-check",
    label: "Review offers",
    detail: "North office",
    amount: "€2,040.00",
    due: { label: "Today", tone: "warn" },
  },
  {
    id: "reminders",
    icon: "bell",
    label: "Send reminders",
    detail: "Two customers",
    amount: "€8,315.50",
    due: { label: "2 days late", tone: "bad" },
  },
  { id: "deliveries", icon: "truck", label: "Confirm deliveries", detail: "Warehouse west", due: { label: "15 Dec" } },
  { id: "materials", icon: "package", label: "Order materials", detail: "Oak and ash" },
  { id: "receipts", icon: "receipt", label: "Check receipts", amount: "€182.30" },
  { id: "dates", icon: "calendar", label: "Agree on dates", due: { label: "Tomorrow" } },
  { id: "returns", icon: "box", label: "Accept returns", detail: "Since yesterday" },
  { id: "labels", icon: "tag", label: "Print labels" },
];

const orders: { id: string; title: string; customer: string; waits: string }[] = [
  { id: "A-1042", title: "Hallway cupboard", customer: "Haus am Park", waits: "offers" },
  { id: "A-1047", title: "Oak kitchen fronts", customer: "Falk & Sons", waits: "reminders" },
  { id: "A-1051", title: "Archive shelving", customer: "Galerie Spree", waits: "deliveries" },
  { id: "A-1055", title: "Ash table top", customer: "Northwind", waits: "materials" },
  { id: "A-1059", title: "Coat rack", customer: "Falk & Sons", waits: "offers" },
  { id: "A-1063", title: "Bathroom cabinet", customer: "Haus am Park", waits: "receipts" },
  { id: "A-1067", title: "Oak wall shelf", customer: "Northwind", waits: "dates" },
  { id: "A-1071", title: "Garden bench", customer: "Galerie Spree", waits: "returns" },
  { id: "A-1075", title: "Drawers", customer: "Haus am Park", waits: "reminders" },
  { id: "A-1079", title: "Book wall", customer: "Falk & Sons", waits: "labels" },
];

const accounts = [
  { value: "daily", label: "Daily account", income: "€12,480.00" },
  { value: "savings", label: "Savings", income: "€310.75" },
  { value: "project", label: "Shared account for the new workshop", income: "€4,200.00" },
];

export default showcase(Pending, {
  lead: "Names the work that is waiting, above the list it belongs to. A tile can also set a filter.",
  start: { items: 5, due: true, amounts: false, end: false, choice: false, loading: false },
  options: [
    { name: "items", label: "Tiles", min: 0, max: 8 },
    { name: "due", label: "Deadlines" },
    { name: "amounts", label: "Amounts" },
    { name: "end", label: "Button at the end" },
    { name: "choice", label: "Choice in a tile" },
    "loading",
  ],
  variants: {
    Standard: {},
    "With amounts": { items: 3, amounts: true },
    "Without deadlines": { items: 4, due: false },
    "With a choice": { items: 1, choice: true },
    "One tile": { items: 1 },
    "Eight tiles": { items: 8, amounts: true, end: true },
    Loading: { items: 0, loading: true },
    "Nothing waiting": { items: 0 },
  },
  place: "pane",
  height: 420,
  example: (p) => {
    const [filter, setFilter] = createSignal<string>();
    const [account, setAccount] = createSignal("daily");
    const income = (): PendingItem => ({
      mark: { icon: "building-bank" },
      label: "Income",
      detail: "December",
      amount: accounts.find((each) => each.value === account())?.income,
      href: "#income",
      choice: { label: "Account", options: accounts, value: account(), onChange: setAccount },
    });
    const waiting = (id: string) => orders.filter((order) => order.waits === id);
    const endOf = (id: string) => (id === "materials" ? <Button icon="dots" label="More" variant="ghost" href="#more" /> : undefined);
    const tile = (kind: Work): PendingItem => ({
      mark: { icon: kind.icon },
      label: kind.label,
      count: waiting(kind.id).length,
      detail: kind.detail,
      amount: p.amounts ? kind.amount : undefined,
      due: p.due ? kind.due : undefined,
      end: p.end ? endOf(kind.id) : undefined,
      // while its filter is set, the tile leads back to the whole list
      current: filter() === kind.id,
      href: filter() === kind.id ? "#all" : `#${kind.id}`,
      onNavigate: () => void setFilter(filter() === kind.id ? undefined : kind.id),
    });
    const tiles = (count: number) => [...(p.choice ? [income()] : []), ...kinds.slice(0, count).map(tile)];
    return (
      <>
        <Pending label="Waiting work" items={tiles(p.items)} loading={p.loading} />
        <Table
          label="Orders"
          columns={[
            { title: "Order", cell: (order) => order.title, rest: true },
            { title: "Customer", cell: (order) => order.customer },
            { title: "Number", cell: (order) => order.id, align: "end" },
          ]}
          rows={filter() ? waiting(filter()!) : orders}
          rowKey={(order) => order.id}
          phone={(order) => ({ lines: [order.title, order.customer], time: order.id })}
        />
      </>
    );
  },
});
