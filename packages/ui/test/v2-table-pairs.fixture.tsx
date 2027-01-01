import { createSignal, For, type JSX, Show } from "solid-js";
import {
  Avatar,
  Button,
  Chip,
  type Column,
  createTableLayout,
  Dot,
  Icon,
  Inline,
  Mark,
  Pane,
  Table,
  type TableColumn,
  type TableProps,
  Text,
  Workspace,
} from "../src/v2";

// Tables whose cells hold two texts (src/v2/table-pairs.browser.test.ts). All names are invented.

export type PairsScene = "forms" | "long" | "texts" | "room" | "inside" | "cut" | "empty";
export type PairsSnapshot = { scene: PairsScene };

type Booking = { id: string; name: string; code: string; person: string; team: string; state: string; note?: string; price: string };
const people = ["Mia Muster", "Jonas Weber", "Alexandra Countess of Hohenstein-Wittelsbach"];
const teams = ["Sales", "Safety", "People and training"];
export const bookings = (count: number): Booking[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `B-${index + 1}`,
    name: `Booking ${index + 1}`,
    code: `B-${1000 + index}`,
    person: people[index % 3] ?? "",
    team: teams[index % 3] ?? "",
    state: index % 2 ? "Confirmed" : "Confirm today",
    note: index % 2 ? undefined : "until 18:00",
    price: `${(index + 1) * 12}.50`,
  }));

const name = { title: "Booking", width: { min: 160, default: 240 }, cell: (row: Booking) => row.name } satisfies Column<Booking>;
const person: Column<Booking> = {
  title: "Person",
  width: { min: 140, default: 200 },
  cell: (row) => ({ lines: [row.person, row.team] }),
};
// only some rows have a second text here
const state: Column<Booking> = {
  title: "State",
  width: { min: 120, default: 160 },
  cell: (row) => (row.note ? { lines: [row.state, row.note] } : row.state),
};
const price: Column<Booking> = {
  title: "Price",
  width: { min: 100, default: 120 },
  align: "end",
  cell: (row) => (row.note ? { lines: [row.price, "net"] } : row.price),
};
const day: Column<Booking> = { title: "Day", cell: () => "Monday" };
// columns of actions hold no text, and their width counts as any other
const answer: TableColumn<Booking> = {
  title: "Answer",
  width: { min: 120, default: 200 },
  actions: { name: (row) => row.name, words: () => [{ label: "Confirm", icon: "check", onClick: () => {} }] },
};
const tools: TableColumn<Booking> = {
  title: "Tools",
  actions: {
    name: (row) => row.name,
    symbols: [() => ({ label: "Print", icon: "printer", onClick: () => {} }), () => ({ label: "Copy", icon: "copy", onClick: () => {} })],
  },
};
const mark = () => ({ icon: "calendar" }) as const;

type Options = Partial<TableProps<Booking>>;
/** Every way to declare columns, with the width of the table from which on two texts stand beside each other. */
export const forms: Record<string, { from: number; high?: 40 | 44; columns: TableColumn<Booking>[]; table?: Options }> = {
  plain: { from: 240 + 200 + 160 + 120 + 80, columns: [name, person, state, price] },
  "some rows": { from: 240 + 160 + 80, columns: [name, state] },
  "without a width": { from: 240 + 200 + 160 + 80, columns: [name, person, day] },
  fixed: { from: 240 + 200 + 90 + 80, columns: [name, person, { ...day, width: { fixed: 90 } }] },
  marks: { from: 240 + 200 + 80, high: 44, columns: [{ ...name, mark }, person] },
  groups: { from: 240 + 200 + 80, columns: [name, person], table: { group: (row) => ({ key: row.team, head: () => row.team }) } },
  boxes: {
    from: 44 + 240 + 200 + 80,
    columns: [name, person],
    table: { select: { selected: ["B-2"], onChange: () => {}, all: "Select all", row: (row) => `Select ${row.name}` } },
  },
  menu: { from: 240 + 200 + 44 + 80, columns: [name, person], table: { menu: () => [{ label: "Cancel booking", onClick: () => {} }] } },
  actions: {
    from: 240 + 200 + 200 + (2 * 44 + 1) + 44 + 80,
    columns: [name, person, answer, tools],
    table: { menu: () => [{ label: "Cancel booking", onClick: () => {} }] },
  },
  sticky: { from: 240 + 200 + 80, columns: [name, person], table: { sticky: true } },
  window: { from: 240 + 200 + 80, columns: [name, person], table: { virtual: { lines: 2 } } },
  loading: { from: 240 + 200 + 80, columns: [name, person], table: { loading: { rows: 3, lines: 2 } } },
  unfolds: { from: 240 + 200 + 80, columns: [name, person], table: { open: undefined, expand: { content: () => "Details" } } },
};
/** A column that comes with the width: the texts stand beside each other below it, and again where there is room for it too. */
export const steps = { at: 600, below: 240 + 200 + 80, above: 240 + 200 + 160 + 80 };
/** Tables that keep their form at every width. */
export const kept: Record<string, { high: number | undefined; columns: Column<Booking>[]; table?: Options }> = {
  wraps: { high: 52, columns: [name, person, { ...day, width: { min: 80, default: 100 }, wrap: true }] },
  "declares nothing": {
    // its cells wrap, so its rows have no height of their own to compare
    high: undefined,
    columns: [
      { ...name, width: undefined },
      { ...person, width: undefined },
    ],
  },
  "chosen rows": {
    high: 68,
    columns: [name, person],
    table: {
      open: undefined,
      select: { mode: "row", selected: [], onChange: () => {}, all: "Select all", row: (row) => `Select ${row.name}` },
    },
  },
  tree: { high: 52, columns: [name, person], table: { tree: { branch: () => false, children: () => undefined } } },
  "one text": { high: 40, columns: [name, day] },
};

const Bookings = (props: { label: string; rows: Booking[]; columns: TableColumn<Booking>[]; table?: Options }) => (
  <Table
    label={props.label}
    rowKey={(row) => row.id}
    open={(row) => ({ href: `#${row.id}` })}
    {...props.table}
    rows={props.rows}
    columns={props.columns}
  />
);

/** The first text as applications fill it; the second stands on its baseline. */
const firsts: Record<string, () => JSX.Element> = {
  text: () => "Mia Muster",
  link: () => <a href="#person">Mia Muster</a>,
  chip: () => <Chip status="warn">Due</Chip>,
  icon: () => (
    <Inline>
      <Icon name="lock" /> <Text>Mia Muster</Text>
    </Inline>
  ),
  dot: () => (
    <Text tone="warn">
      <Dot status="warn" /> Confirm today
    </Text>
  ),
  person: () => (
    <Inline>
      <Avatar name="Mia Muster" decorative /> <Text>Mia Muster</Text>
    </Inline>
  ),
  mark: () => (
    <Inline>
      <Mark icon="robot" /> <Text>Planner</Text>
    </Inline>
  ),
  "text button": () => (
    <Button variant="text" onClick={() => {}}>
      Try again
    </Button>
  ),
};

const { "one text": _, ...withTexts } = kept;
/** Tables in the details of a row: some keep their form, and the others turn at a limit of their own. */
export const inner: Record<string, { from?: number; high?: number; columns: Column<Booking>[]; table?: Options }> = {
  ...withTexts,
  wide: { from: 240 + 200 + 160 + 120 + 80, columns: [name, person, state, price] },
  small: {
    from: 120 + 100 + 80,
    columns: [
      { ...name, width: { min: 80, default: 120 } },
      { ...person, width: { min: 80, default: 100 } },
    ],
  },
};

const longName = "Alexandra Countess of Hohenstein-Wittelsbach";
/** First texts that a narrow column cuts, each in a part of its own, and the words that a person reads in them. */
export const cuts: Record<string, { first: () => JSX.Element; second: string; words: string }> = {
  text: { first: () => longName, second: "Sales", words: `${longName} · Sales` },
  person: {
    first: () => (
      <Inline>
        <Avatar name="Mia Muster" decorative /> <Text>{longName}</Text>
      </Inline>
    ),
    second: "Sales",
    words: `${longName} · Sales`,
  },
  people: {
    first: () => (
      <Inline>
        <Avatar.Stack people={[{ name: "Mia Muster" }, { name: "Jonas Weber" }]} total={9} /> <Text>{longName}</Text>
      </Inline>
    ),
    second: "Sales",
    words: `${longName} · Sales`,
  },
  file: {
    first: () => (
      <Inline>
        <Mark icon="file" kind="PDF" /> <Text>{longName}</Text>
      </Inline>
    ),
    second: "Sales",
    words: `${longName} · Sales`,
  },
  label: { first: () => <Chip status="warn">{longName}</Chip>, second: "Sales", words: `${longName} · Sales` },
  "label and name": {
    first: () => (
      <Inline>
        <Chip>Due</Chip>
        <Text>{longName}</Text>
      </Inline>
    ),
    second: "Sales",
    words: `Due ${longName} · Sales`,
  },
  link: { first: () => <a href="#person">{longName}</a>, second: "Sales", words: `${longName} · Sales` },
  button: {
    first: () => (
      <Button variant="text" onClick={() => {}}>
        {longName}
      </Button>
    ),
    second: "Sales",
    words: `${longName} · Sales`,
  },
  // the only text, cut inside a part that is as wide as its line
  alone: {
    first: () => (
      <Inline>
        <Text>{longName}</Text>
      </Inline>
    ),
    second: "",
    words: longName,
  },
  // nothing is cut here
  short: {
    first: () => (
      <Inline>
        <Avatar name="Mia Muster" decorative /> <Text>Mia</Text>
      </Inline>
    ),
    second: "HR",
    words: "",
  },
};

/** Texts that are missing, as an application hands them in. */
const missing: { key: string; lines: readonly [JSX.Element, JSX.Element] }[] = [
  { key: "both", lines: ["Mia Muster", "Sales"] },
  { key: "two empty", lines: ["", ""] },
  { key: "undefined and empty", lines: [undefined, ""] },
  { key: "null and empty", lines: [null, ""] },
  { key: "none", lines: [undefined, undefined] },
  { key: "only the second", lines: ["", "Sales"] },
  { key: "only the first", lines: ["Mia Muster", ""] },
];
const empties = { title: "Texts", width: { fixed: 160 }, cell: (row: (typeof missing)[number]) => ({ lines: row.lines }) } as const;

export function PairsFixture(props: PairsSnapshot) {
  const rows = bookings(props.scene === "long" ? 5000 : 3);
  const [chosen, setChosen] = createSignal<readonly string[]>(["B-2501"]);
  const layout = createTableLayout<Booking>({
    initial: { hidden: ["state"], widths: { person: 300 } },
    columns: [
      { ...name, id: "name", hideable: false },
      { ...person, id: "person" },
      { ...state, id: "state" },
      { ...price, id: "price", width: { min: 100, default: 160 }, from: steps.at },
    ],
  });
  return (
    <Workspace>
      <Pane label="Bookings">
        <Show when={props.scene === "forms"}>
          <For each={Object.entries({ ...forms, ...kept })}>
            {([label, form]) => <Bookings label={label} rows={rows} columns={form.columns} table={form.table} />}
          </For>
          <Bookings label="leaves" rows={rows} columns={[name, person, { ...state, from: steps.at }]} />
          <Table label="personal" rows={rows} rowKey={(row) => row.id} columns={layout} />
        </Show>
        <Show when={props.scene === "long"}>
          <Table
            label="long"
            rows={rows}
            rowKey={(row) => row.id}
            open={(row) => ({ href: `#${row.id}` })}
            select={{ selected: chosen(), onChange: setChosen, all: "Select all", row: (row) => `Select ${row.name}` }}
            virtual={{ lines: 2 }}
            columns={[name, person, price]}
          />
        </Show>
        <Show when={props.scene === "inside"}>
          <Bookings
            label="around"
            rows={rows.slice(0, 1)}
            columns={[name, person]}
            table={{
              open: undefined,
              expand: {
                open: "B-1",
                content: () => (
                  <For each={Object.entries(inner)}>
                    {([label, form]) => <Bookings label={label} rows={rows} columns={form.columns} table={form.table} />}
                  </For>
                ),
              },
            }}
          />
        </Show>
        <Show when={props.scene === "cut"}>
          <Table
            label="cut"
            rows={Object.keys(cuts)}
            rowKey={(key) => key}
            columns={[
              { title: "Kind", width: { min: 80, default: 120 }, cell: (key) => key },
              { title: "Cut", width: { fixed: 150 }, cell: (key) => ({ lines: [cuts[key]?.first(), cuts[key]?.second] }) },
            ]}
          />
        </Show>
        <Show when={props.scene === "empty"}>
          <Table
            label="empty"
            rows={missing}
            rowKey={(row) => row.key}
            columns={[{ title: "Kind", width: { min: 80, default: 120 }, cell: (row) => row.key }, empties, { ...empties, align: "end" }]}
          />
          <Table
            label="empty with a mark"
            rows={missing}
            rowKey={(row) => row.key}
            columns={[
              { title: "Kind", width: { min: 80, default: 120 }, mark, cell: (row) => row.key },
              { ...empties, mark },
            ]}
          />
          <Table
            label="empty with a person"
            rows={missing}
            rowKey={(row) => row.key}
            columns={[
              { title: "Kind", width: { min: 80, default: 120 }, cell: (row) => row.key },
              { ...empties, avatar: () => ({ name: "Mia Muster" }) },
            ]}
          />
        </Show>
        <Show when={props.scene === "texts"}>
          <Table
            label="texts"
            rows={Object.keys(firsts)}
            rowKey={(key) => key}
            columns={[
              { title: "Kind", width: { min: 80, default: 120 }, cell: (key) => key },
              { title: "Plain", width: { fixed: 240 }, cell: (key) => ({ lines: [firsts[key]?.(), "Sales"] }) },
              { title: "Marked", width: { fixed: 240 }, mark, cell: (key) => ({ lines: [firsts[key]?.(), "Sales"] }) },
              {
                title: "Person",
                width: { fixed: 240 },
                avatar: () => ({ name: "Mia Muster" }),
                cell: (key) => ({ lines: [firsts[key]?.(), "Sales"] }),
              },
            ]}
          />
        </Show>
        <Show when={props.scene === "texts"}>
          <Bookings
            label="a mark in the link of the row"
            rows={rows}
            columns={[
              {
                ...name,
                cell: (row) => ({
                  lines: [
                    <Inline>
                      <Mark icon="calendar" /> <Text>{row.name}</Text>
                    </Inline>,
                    row.code,
                  ],
                }),
              },
              person,
            ]}
          />
        </Show>
        <Show when={props.scene === "room"}>
          <Table
            label="room"
            rows={rows}
            rowKey={(row) => row.id}
            open={() => ({ onOpen: () => {} })}
            columns={[
              { title: "Booking", width: { min: 80, default: 130 }, cell: (row) => ({ lines: [row.name, row.code] }) },
              { title: "Person", width: { min: 80, default: 120 }, cell: (row) => ({ lines: [row.person, row.team] }) },
              { title: "Team", width: { min: 80, default: 120 }, cell: (row) => ({ lines: [row.team, "net"] }) },
              { title: "Note", width: { min: 80, default: 100 }, cell: (row) => row.state },
              { title: "Price", width: { min: 80, default: 100 }, align: "end", cell: price.cell },
            ]}
          />
        </Show>
      </Pane>
    </Workspace>
  );
}
