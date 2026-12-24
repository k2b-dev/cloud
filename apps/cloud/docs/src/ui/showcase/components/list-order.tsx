import { Bar, List, ListGroup, ListOrder, Row, Text } from "@k2b/ui/v2";
import { defineListQuery, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { createSignal, For } from "solid-js";
import { showcase } from "../showcase";

const files = [
  { name: "Budget 2027.xlsx", owner: "Lea Brandt", type: "Table", size: 184, changed: "2026-12-17" },
  { name: "Floor plan.pdf", owner: "Tom Adler", type: "Document", size: 2140, changed: "2026-12-18" },
  { name: "Guest list.xlsx", owner: "Lea Brandt", type: "Table", size: 32, changed: "2026-12-04" },
  { name: "Offer Northwind.pdf", owner: "Nora Lind", type: "Document", size: 220, changed: "2026-12-11" },
  { name: "Opening speech.pdf", owner: "Tom Adler", type: "Document", size: 96, changed: "2026-12-15" },
];
type File = (typeof files)[number];

const query = defineListQuery({
  key: "files",
  fields: {},
  sort: {
    options: { changed: { label: "Changed" }, name: { label: "Name" }, size: { label: "Size" } },
    default: { field: "changed", direction: "desc" },
  },
  group: { owner: { label: "Owner" }, type: { label: "Type" } },
});
const read = (address: string) => query.parse(address).state;
const ordered = ({ sort }: ListQueryStateOf<typeof query>) =>
  files.toSorted((a, b) => {
    const rising = sort.field === "size" ? a.size - b.size : a[sort.field].localeCompare(b[sort.field]);
    return sort.direction === "asc" ? rising : -rising;
  });
const day = (key: string) => new Date(key).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const row = (file: File) => (
  <Row
    icon="file"
    lines={[file.name, `${file.owner} · ${file.size.toLocaleString("en-GB")} KB`]}
    time={day(file.changed)}
    href={`#${file.name}`}
  />
);

export default showcase(ListOrder<typeof query.fields, "changed" | "name" | "size", "owner" | "type">, {
  lead: "Two small menus for the order and the grouping of a list.",
  start: { address: "", order: true, grouping: true, compact: false },
  options: [
    {
      name: "address",
      label: "Order at the start",
      values: {
        "": "Newest first",
        "sort=name.asc": "By name",
        "group=owner": "Grouped by owner",
        "sort=size.desc&group=type": "Grouped by type",
      },
    },
    { name: "order", label: "Order menu" },
    { name: "grouping", label: "Grouping menu" },
    { name: "compact", label: "Order as a symbol" },
  ],
  variants: {
    "Order and grouping": {},
    Grouped: { address: "group=owner" },
    "Order only": { grouping: false, address: "sort=name.asc" },
    "Grouping only": { order: false, address: "group=type" },
    Symbol: { compact: true, grouping: false },
  },
  place: "pane",
  height: 400,
  example: (p) => {
    const [state, setState] = createSignal(read(p.address));
    const groups = () => {
      const { group } = state();
      return group ? [...Map.groupBy(ordered(state()), (file) => file[group])] : [];
    };
    return (
      <>
        <Bar
          start={<Text type="lead">Files</Text>}
          end={
            <ListOrder
              query={query}
              state={state()}
              onChange={setState}
              history="manual"
              sort={!p.order ? false : p.compact ? "icon" : undefined}
              grouping={p.grouping}
            />
          }
        />
        <List label="Files">
          <For each={groups()}>
            {([name, rows]) => (
              <>
                <ListGroup label={name} count={rows.length} />
                <For each={rows}>{row}</For>
              </>
            )}
          </For>
          <For each={state().group ? [] : ordered(state())}>{row}</For>
        </List>
      </>
    );
  },
  defaults: { grouping: true },
});
