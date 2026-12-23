// Recipe: a workshop edits one field at a time. Table owns the draft. The local save stands in for a service
// that checks access, validates one change against a revision and returns the confirmed order.
import {
  Button,
  ColumnMenu,
  createTableLayout,
  Dot,
  FilterBar,
  Illustration,
  Inline,
  Input,
  ListOrder,
  Pane,
  Table,
  type TableSaveResult,
  Text,
  tableOrder,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { defineListQuery, field, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, Show } from "solid-js";

const choices = [
  { value: "draft", label: "Draft" },
  { value: "review", label: "In review" },
  { value: "approved", label: "Approved" },
] as const;
const stages = [...choices, { value: "closed", label: "Closed" }] as const;
type Order = {
  id: string;
  revision: number;
  title: string;
  customer: string;
  status: (typeof stages)[number]["value"];
  gross: number; // cents
  due: string;
  revoked?: boolean;
  imported?: boolean;
};

function order(id: string, title: string, customer: string, status: Order["status"], wholeEuros: number, due: string): Order {
  return { id, revision: 1, title, customer, status, gross: wholeEuros * 100, due };
}
const orders = [
  order("A-1042", "Hallway cupboard", "Oswald family", "draft", 1280, "2026-11-28"),
  order("A-1047", "Oak kitchen fronts", "Winter Architects", "closed", 3420, "2026-12-02"),
  order("A-1051", "Archive shelving", "Meadowvale Utilities", "draft", 760, "2026-12-05"),
  order("A-1055", "Ash table top", "Anne Bauer", "review", 380, "2026-12-08"),
  order("A-1059", "Coat rack", "Emma Becker", "closed", 1840, "2026-12-09"),
  order("A-1063", "Bathroom cabinet", "Berg family", "draft", 460, "2026-12-10"),
  order("A-1067", "Oak wall shelf", "Elif Aydin", "closed", 348, "2026-12-12"),
  order("A-1071", "Bench", "Florian Hahn", "review", 480, "2026-12-13"),
  order("A-1075", "Drawers", "Oswald family", "closed", 230, "2026-12-14"),
  order("A-1079", "Book wall", "Market School", "closed", 2670, "2026-12-15"),
  order("A-1083", "Kitchen table", "Lena Winter", "closed", 860, "2026-12-16"),
  order("A-1087", "Window sill", "Lake House", "draft", 320, "2026-12-17"),
  order("A-1091", "Desk", "Lang family", "closed", 1140, "2026-12-18"),
  order("A-1095", "Side table", "Peters & Co", "draft", 295, "2026-12-19"),
  order("A-1099", "Replace doors", "Lena Hoffmann", "closed", 1230, "2026-12-20"),
  order("A-1103", "Bed frame", "Lukas Mayer", "closed", 1140, "2026-12-21"),
  order("A-1107", "Lectern", "Central Library", "review", 210, "2026-12-22"),
  order("A-1111", "Picture frame", "Weber Studio", "draft", 140, "2026-12-23"),
  order("A-1115", "Display case", "Lakeside Museum", "closed", 3100, "2026-12-24"),
  order("A-1119", "Coat hooks", "Berg family", "closed", 95, "2026-12-03"),
  order("A-1123", "Kitchen shelf", "Bauer family", "draft", 180, "2026-12-04"),
  order("A-1127", "Standing desk", "Field & Co", "closed", 640, "2026-12-06"),
  order("A-1131", "Refinish stairs", "Winter's practice", "closed", 2170, "2026-12-07"),
  order("A-1135", "Corner bench", "Angel Guest House", "closed", 1190, "2026-12-08"),
  order("A-1139", "Partition", "Market practice", "closed", 1640, "2026-12-09"),
  order("A-1143", "File shelving", "Roth Law", "closed", 570, "2026-12-10"),
  order("A-1147", "Entrance bench", "Harbour Hotel", "closed", 1670, "2026-12-11"),
  order("A-1151", "Meeting table", "West Office", "closed", 1900, "2026-12-12"),
  order("A-1155", "Oak stool", "City Gallery", "draft", 130, "2026-12-13"),
  order("A-1159", "Tool crates", "Simon Gross", "closed", 220, "2026-12-14"),
  order("A-1163", "Shoe rack", "Alex Miller", "review", 270, "2026-12-15"),
  order("A-1167", "Room divider", "Emil Weber", "closed", 875, "2026-12-16"),
  order("A-1171", "Kitchen island", "Friend family", "closed", 5390, "2026-12-17"),
  order("A-1175", "Door frame", "Old Town Hall", "draft", 320, "2026-12-18"),
];

const query = defineListQuery({
  key: "workshop",
  fields: {
    status: field.choice({ label: "Status", options: stages, common: true }),
    gross: field.numberRange({ label: "Gross", unit: "€", common: true, presets: [{ min: 500 }] }),
  },
  search: { label: "Order or customer" },
  sort: {
    options: {
      id: { label: "Order number" },
      title: { label: "Order" },
      customer: { label: "Customer" },
      status: { label: "Status" },
      gross: { label: "Gross", directions: ["desc", "asc"] },
      net: { label: "Net", directions: ["desc", "asc"] },
      due: { label: "Due" },
    },
    default: { field: "id", direction: "asc" },
  },
  group: { status: { label: "Status" }, customer: { label: "Customer" } },
});

const stage = (row: Order) => stages.find((item) => item.value === row.status)!.label;
const badge = (row: Order) => (
  <Text>
    <Dot status={row.status === "draft" ? "app" : row.status === "review" ? "warn" : "neutral"} /> {stage(row)}
  </Text>
);
const net = (row: Order) => Math.round((row.gross * 100) / 119);
const euro = (cents: number) =>
  `€${(cents / 100).toLocaleString("en-GB", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const readOnly = (row: Order) => {
  if (row.revoked) return "You can no longer edit this order. Your change was not saved.";
  if (row.status === "closed") return "This order is closed. The whole row is read-only.";
};
const imported = (row: Order) => (row.imported ? "The gross amount comes from the import." : undefined);
const required = (value: string) => (value.trim() ? undefined : "Enter a value.");
const amountError = (cents: number) =>
  cents > 0 && cents < 10_000_000_000 ? undefined : "Enter a positive amount below 100 million euros.";

type Scene =
  | "amount"
  | "customer"
  | "longText"
  | "scrollText"
  | "choice"
  | "date"
  | "locked"
  | "computed"
  | "conflict"
  | "revoked"
  | "retry"
  | "grouped";
const customerName = "Winter and Partners Architects, planning for the conversion of the historic workshop in the old town";
const description = `${customerName}
The historic workshop stays closed until mid-March. The oak cupboard doors are numbered and taken down for restoration.

The original fittings go back in as well. Please agree the delivery and the date with the site manager.

More built-in cupboards are planned for the second floor. We take the measurements at the next site visit.`;

function samples(scene?: Scene) {
  return orders.map((row) => {
    if (row.id === "A-1042" && (scene === "longText" || scene === "scrollText"))
      return { ...row, customer: scene === "longText" ? customerName : description };
    if (row.id === "A-1051" && scene === "locked") return { ...row, imported: true };
    return row;
  });
}

type Change =
  | { title: string }
  | { customer: string }
  | { gross: number }
  | { status: (typeof choices)[number]["value"] }
  | { due: string };

export default function EditableTable(props: { scene?: Scene }) {
  const [book, setBook] = createSignal(samples(props.scene));
  const [state, setState] = createSignal<ListQueryStateOf<typeof query>>(
    query.parse(props.scene === "grouped" ? "group=status" : "").state,
  );
  const sorting = tableOrder({
    query,
    state,
    href: (next) => `?${query.serialize(next)}`,
    onChange: (next: ListQueryStateOf<typeof query>) => {
      setState(next);
    },
  });
  const rows = createMemo(() => {
    const { filters, search, group, sort } = state();
    const needle = search?.trim().toLowerCase();
    const found = book().filter((row) => {
      if (needle && ![row.id, row.title, row.customer].some((word) => word.toLowerCase().includes(needle))) return false;
      if (filters.status && !filters.status.includes(row.status)) return false;
      const euros = row.gross / 100;
      return euros >= (filters.gross?.min ?? 0) && euros <= (filters.gross?.max ?? Infinity);
    });
    const name = group === "status" ? stage : (row: Order) => row.customer;
    const value = (row: Order) => (sort.field === "net" ? net(row) : sort.field === "status" ? stage(row) : row[sort.field]);
    return found.sort((a, b) => {
      const byGroup = group && name(a).localeCompare(name(b), "en");
      const x = value(a),
        y = value(b);
      const delta = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en");
      return byGroup || (sort.direction === "asc" ? delta : -delta) || a.id.localeCompare(b.id);
    });
  });
  const groups = createMemo(() => {
    const field = state().group;
    if (!field) return;
    const totals = new Map<string, { count: number; cents: number }>();
    for (const row of rows()) {
      const sum = totals.get(row[field]) ?? { count: 0, cents: 0 };
      sum.count++;
      sum.cents += row.gross;
      totals.set(row[field], sum);
    }
    return (row: Order) => {
      const sum = totals.get(row[field])!;
      return {
        key: `${field}:${row[field]}`,
        head: () => (field === "status" ? stage(row) : row.customer),
        count: String(sum.count),
        meta: `${euro(sum.cents)} gross`,
      };
    };
  });

  // Simulate one failed request, concurrent change or revocation per example. Only a
  // confirmed non-write permits retry. A conflict requires reopening the current row.
  const toast = useToast();
  let first = true;
  function replace(next: Order) {
    setBook((before) => before.map((row) => (row.id === next.id ? next : row)));
  }
  async function save(snapshot: Order, change: Change, signal: AbortSignal): Promise<TableSaveResult> {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 320);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
    signal.throwIfAborted();
    let current = book().find((row) => row.id === snapshot.id)!;
    if (first) {
      first = false;
      if (props.scene === "retry") return { kind: "retry", message: "Saving failed. Your draft is still here." };
      if (props.scene === "revoked") current = { ...current, revoked: true };
      if (props.scene === "conflict") current = { ...current, revision: current.revision + 1, gross: 153_000 };
    }
    const reason = readOnly(current) ?? ("gross" in change ? imported(current) : undefined);
    if (reason) {
      replace(current);
      return { kind: "blocked", message: reason };
    }
    if (current.revision !== snapshot.revision) {
      replace(current);
      return {
        kind: "conflict",
        message: "Changed in the meantime. Your draft was not applied.",
      };
    }
    replace({ ...current, ...change, revision: current.revision + 1 });
    const visible = rows().some((row) => row.id === snapshot.id);
    toast(visible ? "Change saved." : "Saved. The order no longer matches the filter.", { status: "ok" });
  }

  const layout = createTableLayout<Order>({
    initial: props.scene === "date" ? { shown: ["due"] } : props.scene === "computed" ? { shown: ["net"] } : undefined,
    columns: [
      {
        id: "title",
        title: "Order",
        cell: (row) => ({ lines: [row.title, row.id] }),
        sort: sorting.by("title"),
        rest: true,
        hideable: false,
        width: { min: 178, default: 286 },
        editor: {
          input: "text",
          value: (row) => row.title,
          validate: required,
          save: (row, value, { signal }) => save(row, { title: value.trim() }, signal),
        },
      },
      {
        id: "customer",
        title: "Customer",
        cell: (row) => row.customer,
        sort: sorting.by("customer"),
        width: { min: 146, default: 200 },
        editor: {
          input: "text",
          value: (row) => row.customer,
          validate: required,
          save: (row, value, { signal }) => save(row, { customer: value.trim() }, signal),
        },
      },
      {
        id: "status",
        title: "Status",
        cell: badge,
        sort: sorting.by("status"),
        width: { min: 162, default: 228 },
        editor: {
          input: "select",
          value: (row) => row.status,
          options: choices,
          save: async (row, value, { signal }) => {
            const option = choices.find((item) => item.value === value);
            if (!option) return { kind: "invalid", message: "Choose a valid status." };
            return save(row, { status: option.value }, signal);
          },
        },
      },
      {
        id: "gross",
        title: "Gross",
        cell: (row) => euro(row.gross),
        align: "end",
        sort: sorting.by("gross"),
        width: { min: 158, default: 178 },
        from: props.scene === "date" ? 850 : undefined,
        editor: {
          input: "number",
          unit: "€",
          scale: 2,
          value: (row) => row.gross,
          validate: amountError,
          readOnlyReason: imported,
          save: (row, gross, { signal }) => save(row, { gross }, signal),
        },
      },
      {
        id: "net",
        title: "Net",
        readOnlyReason: "Net is calculated from the gross amount.",
        cell: (row) => euro(net(row)),
        align: "end",
        sort: sorting.by("net"),
        width: { min: 136, default: 156 },
        from: props.scene === "date" ? 1080 : 840,
      },
      {
        id: "due",
        title: "Due",
        cell: (row) => new Date(row.due).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" }),
        sort: sorting.by("due"),
        width: { min: 128, default: 228 },
        from: 1040,
        editor: {
          input: "date",
          value: (row) => row.due,
          save: (row, due, { signal }) => save(row, { due }, signal),
        },
      },
    ],
  });
  const space = () => layout.space() ?? Infinity;
  const sortWithoutHeader = () =>
    space() >= 768 &&
    layout.columns().some((column) => column.sort?.direction && !layout.visible(column) && !layout.value().hidden?.includes(column.id));
  const count = () => (rows().length === book().length ? `${rows().length} orders` : `${rows().length} of ${book().length}`);
  let input: HTMLInputElement | HTMLTextAreaElement | undefined;
  const search = (text: string) => {
    const next = query.set(state(), "q", text);
    if (next) setState(next);
    else if (input) input.value = state().search ?? "";
  };
  // The words in the empty state leave with it, so the search takes the focus.
  const clearSearch = () => {
    search("");
    input?.focus();
  };
  return (
    <Workspace>
      <Pane
        label="Orders"
        status={
          <FilterBar
            statements="below"
            query={query}
            history="manual"
            state={state()}
            onChange={setState}
            search={
              <Input
                ref={input}
                type="search"
                icon="search"
                label="Order or customer"
                placeholder={space() < 660 ? "Search" : "Order or customer"}
                value={state().search ?? ""}
                onInput={search}
                end={
                  <Show when={state().search}>
                    <Button variant="ghost" label="Clear search" icon="x" onClick={clearSearch} />
                  </Show>
                }
              />
            }
            icons={{ status: "circle-dashed", gross: "currency-euro" }}
            sheetResults={count()}
            quick={
              <Inline>
                <Text type="meta" muted>
                  {count()}
                </Text>
                <ListOrder query={query} state={state()} history="manual" onChange={setState} sort={false} />
                <Show when={sortWithoutHeader()}>
                  <ListOrder query={query} state={state()} history="manual" onChange={setState} sort="icon" grouping={false} />
                </Show>
                <Show when={space() >= 660 && space() < 768}>
                  <ColumnMenu layout={layout} />
                </Show>
              </Inline>
            }
            end={<ColumnMenu layout={layout} />}
          />
        }
      >
        <Table
          label="Orders"
          rows={rows()}
          empty={
            state().search
              ? {
                  fill: true,
                  illustration: <Illustration name="search" />,
                  title: `No matches for “${state().search}”`,
                  text: "You can {action} or enter another term.",
                  inlineAction: { label: "clear the search", onClick: clearSearch },
                }
              : {
                  fill: true,
                  illustration: <Illustration name="filter" />,
                  title: "No orders match these filters",
                  text: "You can {action} to see more results.",
                  inlineAction: { label: "clear the filters", onClick: () => setState({ ...state(), filters: query.reset().filters }) },
                }
          }
          rowKey={(row) => row.id}
          readOnlyReason={readOnly}
          columns={layout}
          group={groups()}
          phone={(row) => ({ lines: [row.title, row.customer], time: euro(row.gross), marks: stage(row) })}
        />
      </Pane>
    </Workspace>
  );
}

export const states = {
  amount: () => <EditableTable scene="amount" />,
  customer: () => <EditableTable scene="customer" />,
  longText: () => <EditableTable scene="longText" />,
  scrollText: () => <EditableTable scene="scrollText" />,
  choice: () => <EditableTable scene="choice" />,
  date: () => <EditableTable scene="date" />,
  locked: () => <EditableTable scene="locked" />,
  computed: () => <EditableTable scene="computed" />,
  conflict: () => <EditableTable scene="conflict" />,
  revoked: () => <EditableTable scene="revoked" />,
  retry: () => <EditableTable scene="retry" />,
  grouped: () => <EditableTable scene="grouped" />,
};
