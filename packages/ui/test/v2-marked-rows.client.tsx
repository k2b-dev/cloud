import { createSignal, For, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { List, ListGroup, Nav, Pane, Row, Section, Table, type TableGroup, Text, VirtualList, Workspace } from "../src/v2";

// Every place where v2 draws a line between rows, each with rows the test marks as open (`current`) or chosen
// (`select`): a list, the rows of a navigation, a virtual list whose lines start at the words, one with lines across the
// whole row, a small table, a grid, a virtual table, most with group heads, an open row's details, and tables whose whole
// row is the choice. `row-separators.browser.test.ts` measures the lines.

type Entry = { id: string; name: string; place: string; late: boolean };
const entries: Entry[] = [
  { id: "a", name: "Oak shelf", place: "Hall 1", late: false },
  { id: "b", name: "Walnut table", place: "Hall 2", late: false },
  { id: "c", name: "Ash bench", place: "Hall 2", late: false },
  { id: "d", name: "Maple chair", place: "Yard", late: true },
  { id: "e", name: "Pine door", place: "Yard", late: true },
];

export type MarkedScene =
  | "list"
  | "list-groups"
  | "nav"
  | "virtual"
  | "virtual-full"
  | "virtual-groups"
  | "virtual-nav"
  | "table"
  | "table-groups"
  | "grid"
  | "grid-groups"
  | "grid-rows"
  | "virtual-table"
  | "virtual-table-groups"
  | "virtual-table-rows"
  | "details"
  | "virtual-details";

declare global {
  interface Window {
    __markedScene: MarkedScene;
    __mark: (marks: { current?: string; selected?: string[] }) => void;
    __k2Mounted?: boolean;
  }
}

const [current, setCurrent] = createSignal<string>();
const [selected, setSelected] = createSignal<readonly string[]>([]);
window.__mark = (marks) => {
  setCurrent(marks.current);
  setSelected(marks.selected ?? []);
};

const EntryRow = (props: { entry: Entry }) => (
  <Row
    icon="box"
    lines={[props.entry.name, props.entry.place]}
    current={current() === props.entry.id}
    select={{ selected: selected().includes(props.entry.id), onChange: () => undefined }}
    onOpen={() => undefined}
  />
);
const PlainList = () => (
  <List label="Stock">
    <For each={entries}>{(entry) => <EntryRow entry={entry} />}</For>
  </List>
);
const VirtualEntries = (props: { groups?: boolean; full?: boolean }) => (
  <VirtualList
    label="Stock"
    lines={2}
    items={entries}
    rowKey={(entry) => entry.id}
    fullDividers={props.full}
    group={props.groups ? (entry) => ({ key: String(entry.late), label: entry.late ? "Late" : "On time" }) : undefined}
  >
    {(entry) => <EntryRow entry={entry} />}
  </VirtualList>
);
const Entries = (props: { groups?: boolean; grid?: boolean; virtual?: boolean; details?: boolean; wholeRow?: boolean }) => (
  <Table
    label="Stock"
    rows={entries}
    rowKey={(entry) => entry.id}
    columns={[
      { title: "Name", cell: (entry: Entry) => entry.name, width: { min: 140, default: 180 } },
      { title: "Place", cell: (entry: Entry) => entry.place },
    ]}
    current={current()}
    select={
      props.grid || (props.virtual && !props.details)
        ? {
            mode: props.wholeRow ? "row" : undefined,
            selected: selected(),
            onChange: () => undefined,
            all: "All stock",
            row: (entry: Entry) => entry.name,
          }
        : undefined
    }
    group={
      props.groups
        ? (entry: Entry): TableGroup => ({ key: String(entry.late), head: () => <Text>{entry.late ? "Late" : "On time"}</Text> })
        : undefined
    }
    expand={props.details ? { open: "b", content: (entry: Entry) => <Text>{`Two of ${entry.name} are reserved.`}</Text> } : undefined}
    virtual={props.virtual ? {} : undefined}
    phone={(entry) => ({ lines: [entry.name, entry.place] })}
  />
);

const scenes: Record<Exclude<MarkedScene, "nav" | "virtual-nav">, () => JSX.Element> = {
  list: PlainList,
  "list-groups": () => (
    <List label="Stock">
      <ListGroup label="On time" />
      <For each={entries.filter((entry) => !entry.late)}>{(entry) => <EntryRow entry={entry} />}</For>
      <ListGroup label="Late" />
      <For each={entries.filter((entry) => entry.late)}>{(entry) => <EntryRow entry={entry} />}</For>
    </List>
  ),
  virtual: () => <VirtualEntries />,
  "virtual-full": () => <VirtualEntries full />,
  "virtual-groups": () => <VirtualEntries groups />,
  table: () => (
    <>
      <Section title="Stock">
        <Entries />
      </Section>
      <Section title="Notes">
        <Text>Counted on Monday.</Text>
      </Section>
    </>
  ),
  "table-groups": () => <Entries groups />,
  grid: () => <Entries grid />,
  "grid-groups": () => <Entries grid groups />,
  "grid-rows": () => <Entries grid wholeRow />,
  "virtual-table": () => <Entries virtual />,
  "virtual-table-groups": () => <Entries virtual groups />,
  "virtual-table-rows": () => <Entries virtual wholeRow />,
  details: () => <Entries details />,
  "virtual-details": () => <Entries virtual details />,
};

const root = document.getElementById("root");
if (!root) throw new Error("marked rows: #root is missing");
const scene = window.__markedScene;
render(
  () => (
    <Workspace
      sidebar={
        scene === "nav" || scene === "virtual-nav" ? (
          <Nav title="Stock" icon="box" groups={[]} list={scene === "nav" ? <PlainList /> : <VirtualEntries />} phone="page" />
        ) : undefined
      }
    >
      {scene === "nav" || scene === "virtual-nav" ? undefined : <Pane label="Stock">{scenes[scene]()}</Pane>}
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
